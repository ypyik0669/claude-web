import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { tr } from '../i18n/index.js';
import type {
  OrchRun,
  HostDecision,
  HostInput,
  HostProfile,
  HostStep,
  HostOptions,
  HostUsage,
  HostCall,
} from '../orchestra/types.js';
import { blankUsage, HostFault, OutputLimit, ReasoningOnly, tokenCount } from './common.js';
import { ModelUnavailable } from './availability.js';
import { type ModelPort } from './model.js';
import { admit } from './kernel.js';
import { checks, verify } from './check.js';
import { ExecutionSlots, type Release } from './slots.js';
import { advance, append, assertDeliverable, dispatch, log } from './graph.js';
import { LOCAL_LOOKUP, type LocalLookup } from './types.js';
import { type HostRun, toolKey, work } from './loop.js';
import { Workspace, sensitiveText, type ToolReply, type ReadTool } from './workspace.js';
import { apply, version, versions, UncertainWrite } from './patch.js';

const pin = z.string().min(1).max(100);
const branches = z
  .array(
    z.strictObject({
      title: z.string().trim().min(1).max(64),
      task: z.string().trim().min(1).max(640),
      after: z.array(z.int().positive()).max(5),
      profile: pin.optional(),
      quotation: z
        .string()
        .trim()
        .min(1)
        .max(8000)
        .refine((s) => !sensitiveText(s))
        .optional(),
    }),
  )
  .min(1)
  .max(6)
  .refine(
    (rows) =>
      new Set(rows.map((r) => r.title.toLowerCase())).size === rows.length &&
      rows.every(
        (r, i) =>
          !sensitiveText(r.title + '\n' + r.task) &&
          new Set(r.after).size === r.after.length &&
          r.after.every((index) => index <= i),
      ),
  );
const inputSchema = z
  .strictObject({
    exactReview: z.boolean().optional(),
    localAnswer: z.boolean().optional(),
    reference: z
      .string()
      .trim()
      .min(1)
      .max(8000)
      .refine((s) => !sensitiveText(s))
      .optional(),
    branches: branches.optional(),
    objective: z.string().trim().min(1).max(8000),
    cwd: z.string().min(1).max(4096),
    mode: z.enum(['inspect', 'edit']),
    profile: pin,
    reviewer: pin.optional(),
    check: z.enum(['node', 'npm', 'typecheck', 'go', 'cargo', 'pytest']).optional(),
    maxCalls: z.int().min(4).max(80),
    tokenLimit: z.int().min(0).max(10_000_000),
    maxRepairs: z.int().min(0).max(3),
    minutes: z.int().min(1).max(120),
  })
  .refine(
    (v) =>
      (v.mode === 'edit') === !!v.check &&
      (!v.localAnswer || !!v.exactReview) &&
      (!v.exactReview || (v.mode === 'inspect' && !v.reviewer && !v.branches && !v.reference)),
  );

type Stop = 'cancel' | 'pause' | 'error';
interface Live {
  run: HostRun;
  ctrl: AbortController;
  space: Workspace;
  reads: Map<string, Promise<ToolReply>>;
  readCount: number;
  unlock?: Release;
  done: Promise<void>;
  stop?: Stop;
  error?: string;
  who?: string;
}
export interface HostDeps {
  models?: ModelPort;
  slots: ExecutionSlots;
  checkpoint(run: OrchRun): Promise<void>;
  notify(run: OrchRun): void;
  register(run: OrchRun): void;
  forget(run: OrchRun): void;
  verify?: typeof verify;
}
const invalid = () => new HostFault(tr('自主任务设置无效，请检查目标、模型和预算'));
const expired = () => new HostFault(tr('确认请求已过期，请打开最新的修改预览'));
const storage = () => new HostFault(tr('无法保存任务进度，已停止后续操作'));
const timeout = () => tr('已达到任务时间上限');
const interrupted = () => tr('操作中断，请先核对本地文件和验证结果，系统不会自动重放');
const message = (e: unknown) => (e instanceof HostFault ? e.message : tr('任务发生异常，已停止后续操作'));
const getHost = (r: OrchRun): HostRun => {
  if (
    !r.host ||
    r.host.version !== 1 ||
    !r.workflow.length ||
    !r.workflow.every((n) => n.kind === 'host' && Object.hasOwn(r.nodes, n.id))
  )
    throw invalid();
  return r as HostRun;
};
function elapsed(run: HostRun) {
  const h = run.host;
  return h.elapsedMs + (h.activeAt === undefined ? 0 : Math.max(0, Date.now() - h.activeAt));
}
function suspend(run: HostRun) {
  run.host.elapsedMs = elapsed(run);
  delete run.host.activeAt;
}
function begin(run: HostRun) {
  run.state = 'running';
  delete run.error;
  delete run.host.paused;
  run.host.activeAt = Date.now();
}
function bill(run: HostRun, call: HostCall, status: HostCall['status'], u: HostUsage) {
  if (call.status !== 'started') return;
  call.durationMs = Math.max(0, Date.now() - call.at);
  call.status = status;
  call.usage = u;
  const usage = run.host.usage;
  for (const k of ['input', 'output', 'cacheRead', 'cacheWrite', 'costUsd'] as const) usage[k] += u[k];
  usage.unknown ||= u.unknown;
  if (u.cacheUnknown) usage.cacheUnknown = true;
  usage.costUnknown ||= u.costUnknown;
}
function admitCall(run: HostRun) {
  const h = run.host,
    l = h.limits;
  switch (
    admit(
      h.calls.length,
      l.maxCalls,
      tokenCount(h.usage),
      l.tokenLimit,
      h.usage.unknown,
      elapsed(run),
      l.minutes * 60_000,
    )
  ) {
    case 'allow':
      return;
    case 'calls':
      throw new HostFault(tr('已达到模型调用次数上限'));
    case 'unknown':
      throw new HostFault(tr('供应商未报告完整用量，无法继续核对 Token 预算'));
    case 'tokens':
      throw new HostFault(tr('已达到 Token 预算，未发起下一次请求'));
    case 'timeout':
      throw new HostFault(timeout());
  }
}
function end(run: HostRun, stop: Stop, reason: string, who?: string) {
  const paused = stop === 'pause' && !run.host.uncertain;
  suspend(run);
  for (const [id, n] of Object.entries(run.nodes)) {
    delete n.queued;
    if (n.state === 'done' || n.state === 'failed' || n.state === 'skipped') continue;
    if (paused) {
      n.state = 'pending';
      continue;
    }
    n.state = stop === 'cancel' ? 'cancelled' : id === who ? 'failed' : 'skipped';
    n.finishedAt = Date.now();
    if (id === who) n.error = reason;
  }
  run.host.paused = paused;
  delete run.host.gate;
  run.state = paused ? 'waiting' : stop === 'cancel' ? 'cancelled' : 'failed';
  if (!paused) run.finishedAt = Date.now();
  run.error = reason;
  log(run, paused ? 'pause' : 'stop', reason, who);
}

/** Exactly one driver per run. Queued work and calls share the host's cancellation
 * signal. Human waits own neither a clock nor a slot. No driver resumes on boot. */
export class HostController {
  // Per-process salt prevents a durable, externally linkable project id.
  // Across active tasks only the anonymous routing hint is reused. Content
  // and authorization are reconstructed and verified independently.
  private readonly affinitySalt = randomUUID();
  private live = new Map<string, Live>();
  private writes = new Map<string, ExecutionSlots>();
  private stopped = false;
  constructor(private d: HostDeps) {}
  options(): HostOptions {
    return { models: this.d.models?.options() ?? [], checks, parallel: this.d.slots.stats().limit };
  }
  private async save(run: HostRun) {
    run.host.revision++;
    try {
      await this.d.checkpoint(run);
    } catch {
      throw storage();
    }
  }
  async start(raw: HostInput) {
    const parsed = inputSchema.safeParse(raw);
    if (this.stopped || !parsed.success || sensitiveText(parsed.data.objective)) throw invalid();
    const {
      objective,
      cwd,
      mode,
      profile: pin,
      reviewer: other,
      check,
      maxCalls,
      tokenLimit,
      maxRepairs,
      minutes,
    } = parsed.data;
    // Do not even enumerate providers for a local-only request. Its profile
    // has no credentials, endpoint or fallback model on resume.
    const offline = pin === LOCAL_LOOKUP;
    if (offline && !parsed.data.localAnswer) throw invalid();
    const models = offline ? [] : this.options().models;
    const profile: HostProfile | LocalLookup | undefined = offline
      ? { protocol: 'proof', pin: LOCAL_LOOKUP, name: '', model: '' }
      : models.find((p) => p.pin === pin);
    const reviewer = models.find((p) => p.pin === other);
    if (!profile || (other && !reviewer)) throw invalid();
    const assignments = parsed.data.branches?.map(({ profile: ref, ...branch }) => {
      const selected = ref && models.find((p) => p.pin === ref);
      if (ref && !selected) throw invalid();
      return { ...branch, profile: selected || undefined };
    });
    if (assignments && maxCalls < assignments.length + 2) throw invalid();
    const space = await Workspace.bind(cwd);
    if (this.stopped) throw invalid();
    const run: HostRun = {
      id: randomBytes(12).toString('hex'),
      workflowId: 'host',
      name: objective.split(/\r?\n/)[0].slice(0, 64),
      cwd: space.root,
      input: objective,
      startedAt: Date.now(),
      state: 'running',
      workflow: [],
      nodes: {},
      host: {
        version: 1,
        revision: 0,
        mode,
        rootId: space.id,
        profile,
        reviewer,
        check,
        branches: assignments,
        reference: parsed.data.reference,
        exactReview: parsed.data.exactReview,
        localAnswer: parsed.data.localAnswer,
        limits: { maxCalls, tokenLimit, maxRepairs, minutes },
        repairs: 0,
        elapsedMs: 0,
        usage: blankUsage(),
        events: [],
        tools: [],
        calls: [],
        patches: [],
        checks: [],
      },
    };
    append(run, 'plan', []);
    log(run, 'start', mode === 'inspect' ? tr('开始只读调查') : tr('开始规划修改'));
    begin(run);
    this.d.register(run);
    try {
      await this.save(run);
    } catch (e) {
      this.d.forget(run);
      throw e;
    }
    this.launch(run);
    return run;
  }
  recover(record: OrchRun) {
    const run = getHost(record),
      h = run.host;
    if (run.state !== 'running') return false;
    for (const call of h.calls) if (call.status === 'started') bill(run, call, 'interrupted', blankUsage(true));
    const active = run.workflow.find(
      (n) => run.nodes[n.id].state === 'running' && !run.nodes[n.id].queued && ['apply', 'check'].includes(n.role),
    );
    const p = h.patches.at(-1);
    // If a check or mutation was started but completion wasn't durably recorded,
    // we cannot know whether it produced side effects. Never silently replay it.
    h.uncertain = !!active || !!(p?.applyingAt && !p.appliedAt);
    // Downtime is not active time. Charge up to the last durable timestamp.
    if (h.activeAt) {
      h.elapsedMs += Math.max(0, Math.max(h.events.at(-1)?.at ?? 0, h.calls.at(-1)?.at ?? 0) - h.activeAt);
      delete h.activeAt;
    }
    end(
      run,
      h.uncertain ? 'error' : 'pause',
      h.uncertain ? interrupted() : tr('服务重启后暂停，检查上次结果再继续'),
      active?.id,
    );
    return true;
  }
  private launch(run: HostRun) {
    if (this.stopped || this.live.has(run.id) || run.state !== 'running') return;
    const live: Live = {
      run,
      ctrl: new AbortController(),
      reads: new Map(),
      readCount: run.host.tools.length,
      space: new Workspace(run.cwd, run.host.rootId),
      done: Promise.resolve(),
    };
    this.live.set(run.id, live);
    live.done = this.drive(live).finally(() => {
      if (this.live.get(run.id) === live) this.live.delete(run.id);
    });
  }
  private stop(live: Live, stop: Stop, reason: string, who?: string) {
    if (live.stop) return;
    live.stop = stop;
    live.error = reason;
    live.who = who;
    live.ctrl.abort();
  }
  async pause(record: OrchRun) {
    const run = getHost(record);
    const l = this.live.get(run.id);
    if (!l || run.state !== 'running') throw invalid();
    if (
      run.workflow.some(
        (n) => ['gate', 'apply', 'check'].includes(n.role) && ['running', 'pending'].includes(run.nodes[n.id].state),
      )
    )
      throw new HostFault(tr('正在执行已确认的操作，结束后可暂停'));
    this.stop(l, 'pause', tr('已手动暂停'));
    await l.done;
    return run;
  }
  async cancel(record: OrchRun) {
    const run = getHost(record);
    const l = this.live.get(run.id);
    if (l && run.state === 'running') {
      this.stop(l, 'cancel', tr('已取消'));
      await l.done;
    } else {
      await l?.done;
      if (run.state === 'running' || run.state === 'waiting') {
        end(run, 'cancel', tr('已取消'));
        await this.save(run);
      }
    }
    return run;
  }
  async resume(record: OrchRun) {
    const run = getHost(record),
      h = run.host;
    if (run.state !== 'waiting') throw invalid();
    await this.live.get(run.id)?.done;
    if (this.stopped || run.state !== 'waiting' || !h.paused || h.gate || h.uncertain) throw invalid();
    const space = new Workspace(run.cwd, h.rootId);
    await version(space, h);
    // Cancellation or a second resume can win during the filesystem check.
    if (this.stopped || run.state !== 'waiting' || !h.paused || h.gate || h.uncertain) throw invalid();
    dispatch(run, 1);
    log(run, 'resume', tr('继续未完成的步骤'));
    begin(run);
    await this.saveAndLaunch(run);
    return run;
  }
  private async saveAndLaunch(run: HostRun) {
    try {
      await this.save(run);
    } catch (e) {
      end(run, 'error', storage().message);
      this.d.notify(run);
      throw e;
    }
    this.launch(run);
  }
  async decide(record: OrchRun, decision: HostDecision) {
    const run = getHost(record),
      h = run.host;
    if (run.state !== 'waiting') throw expired();
    await this.live.get(run.id)?.done;
    const p = h.patches.at(-1),
      step = run.workflow.at(-1);
    if (
      this.stopped ||
      run.state !== 'waiting' ||
      !step ||
      step.role !== 'gate' ||
      run.nodes[step.id]?.state !== 'waiting' ||
      !p ||
      p.choice ||
      p.id !== decision.gate ||
      h.gate !== decision.gate ||
      h.mode !== 'edit' ||
      !['approve', 'reject', 'revise'].includes(decision.decision)
    )
      throw expired();
    const feedback = typeof decision.feedback === 'string' ? decision.feedback.trim() : '';
    if (
      feedback.length > 2000 ||
      sensitiveText(feedback) ||
      (decision.decision === 'revise' && (!feedback || h.repairs >= h.limits.maxRepairs))
    )
      throw invalid();
    p.choice = decision.decision;
    p.decidedAt = Date.now();
    p.feedback = feedback || undefined;
    delete h.gate;
    const n = run.nodes[step.id];
    n.finishedAt = p.decidedAt;
    n.state = 'done';
    n.output =
      p.choice === 'approve' ? tr('已确认修改与验证') : p.choice === 'revise' ? tr('已要求重新修改') : tr('已拒绝修改');
    log(run, 'decision', n.output, step.id);
    if (p.choice === 'reject') {
      end(run, 'cancel', n.output);
      await this.save(run);
      return run;
    }
    if (p.choice === 'approve') append(run, 'apply', [step.id]);
    else advance(run, step, { event: 'revise', text: feedback });
    begin(run);
    await this.saveAndLaunch(run);
    return run;
  }
  async shutdown() {
    this.stopped = true;
    await Promise.all(
      [...this.live.values()].map((l) => {
        this.stop(l, 'pause', tr('服务重启后暂停，检查上次结果再继续'));
        return l.done;
      }),
    );
  }
  private async drive(live: Live) {
    const { run } = live;
    const { host: h } = run;
    const jobs = new Set<Promise<void>>();
    const timer = setTimeout(
      () => this.stop(live, 'error', timeout()),
      Math.max(1, h.limits.minutes * 60_000 - elapsed(run)),
    );
    timer.unref();
    try {
      while (!live.stop) {
        // A token-limited run has only one in-flight model call. A response can
        // cross the cap; a second simultaneous call must not bypass metering.
        const limit = h.limits.tokenLimit ? 1 : this.d.slots.stats().limit;
        const batch = dispatch(run, limit);
        for (const { id, action } of batch.rows) {
          if (action === 'hold') continue;
          const n = run.nodes[id],
            step = run.workflow.find((s) => s.id === id)!;
          if (action === 'skip') {
            n.state = 'skipped';
            continue;
          }
          if (action === 'ask') {
            const p = h.patches.at(-1);
            if (!p || p.choice || step.role !== 'gate' || h.mode !== 'edit' || !h.check) throw invalid();
            n.state = 'waiting';
            n.startedAt = Date.now();
            h.gate = p.id;
            log(run, 'waiting', tr('等待确认本次修改和验证命令'), id);
            continue;
          }
          n.state = 'running';
          n.queued = true;
          const job = this.schedule(live, step)
            .catch((e) => {
              if (e instanceof UncertainWrite) {
                h.uncertain = true;
                live.error = e.message;
              }
              if (
                e instanceof ModelUnavailable &&
                !h.limits.tokenLimit &&
                h.calls.length < h.limits.maxCalls &&
                elapsed(run) < h.limits.minutes * 60_000 &&
                !h.uncertain
              ) {
                this.stop(
                  live,
                  'pause',
                  tr('已保留完成的步骤，稍后可从中断处继续。{error}', { error: message(e) }),
                  id,
                );
              } else this.stop(live, 'error', message(e), id);
            })
            .finally(() => jobs.delete(job));
          jobs.add(job);
        }
        if (jobs.size) {
          await Promise.race(jobs);
          continue;
        }
        if (batch.state === 'waiting' && h.gate) {
          suspend(run);
          run.state = 'waiting';
          break;
        }
        if (batch.state === 'done' && h.answer) {
          suspend(run);
          run.state = 'done';
          run.finishedAt = Date.now();
          log(run, 'done', tr('验收通过，已交付'));
          break;
        }
        throw invalid();
      }
    } catch (e) {
      this.stop(live, 'error', message(e));
    } finally {
      clearTimeout(timer);
      await Promise.allSettled(jobs);
      this.releaseRoot(live);
      if (live.stop) {
        for (const call of h.calls) if (call.status === 'started') bill(run, call, 'interrupted', blankUsage(true));
        const checkInFlight = run.workflow.some(
          (n) => n.role === 'check' && run.nodes[n.id].state === 'running' && !run.nodes[n.id].queued,
        );
        if (checkInFlight && live.stop === 'pause') h.uncertain = true;
        end(run, live.stop, h.uncertain ? interrupted() : (live.error ?? tr('已取消')), live.who);
      }
      try {
        await this.save(run);
      } catch {
        end(run, 'error', storage().message);
        this.d.notify(run);
      }
    }
  }

  private releaseRoot(live: Live) {
    const key = live.run.host.rootId;
    live.unlock?.();
    delete live.unlock;
    const lock = this.writes.get(key);
    if (lock && !lock.stats().active && !lock.stats().queued) this.writes.delete(key);
  }

  private async schedule(live: Live, step: HostStep) {
    const { ctrl, run } = live;
    const signal = ctrl.signal;
    const launch = () => this.d.slots.run(run.id, signal, () => this.execute(live, step));
    if (step.role !== 'apply' && step.role !== 'check') return launch();
    // Keep ownership across the applied checkpoint. A second approval cannot
    // write another file in this project between a patch and its test. Acquire
    // this *before* the general permit so a waiter cannot starve the checker.
    if (!live.unlock) {
      const key = run.host.rootId;
      const lock = this.writes.get(key) ?? new ExecutionSlots(() => 1);
      this.writes.set(key, lock);
      live.unlock = await lock.acquire(run.id, signal);
    }
    try {
      await launch();
    } finally {
      if (step.role === 'check') this.releaseRoot(live);
    }
  }

  /** Reuse only an identical operation while it is in flight, never a result
   * from a previous turn. Every consumer still gets its own provenance. */
  private async read(live: Live, step: HostStep, req: ReadTool, query = live.run.input) {
    if (live.readCount >= 100) throw new HostFault(tr('任务已达到文件查询上限'));
    live.readCount++;
    const key = toolKey(req) + (req.kind === 'read' && req.line === undefined ? query : ''),
      pending = live.reads.get(key);
    const same = pending ?? live.space.tool(step.id, req, live.ctrl.signal, query);
    if (!pending) live.reads.set(key, same);
    try {
      const reply = await same;
      const receipt = pending ? { ...reply.receipt, nodeId: step.id, shared: true } : reply.receipt;
      if (receipt.kind === 'read' && receipt.ok) {
        const known = versions(live.run.host).get(receipt.target);
        if (known && known !== receipt.digest) throw new HostFault(tr('读取过的文件已改变，请重新检查项目'));
      }
      live.run.host.tools.push(receipt);
      return pending ? { ...reply, receipt } : reply;
    } finally {
      if (!pending) live.reads.delete(key);
    }
  }

  private async execute(live: Live, step: HostStep) {
    const { ctrl, run, space } = live;
    const signal = ctrl.signal,
      h = run.host,
      n = run.nodes[step.id];
    signal.throwIfAborted();
    delete n.queued;
    n.startedAt = Date.now();
    n.attempts = (n.attempts ?? 0) + 1;
    log(run, 'run', step.title, step.id);
    if (step.role === 'apply') {
      const p = h.patches.at(-1);
      if (h.mode !== 'edit' || !h.check || !p || p.choice !== 'approve' || p.applyingAt) throw expired();
      await version(space, h);
      signal.throwIfAborted();
      p.applyingAt = Date.now();
      await this.save(run);
      try {
        await apply(space, p, signal);
      } catch (e) {
        if (!(e instanceof UncertainWrite)) delete p.applyingAt;
        throw e;
      }
      p.appliedAt = Date.now();
      n.output = tr('已写入 {count} 个文件', { count: new Set(p.changes.map((c) => c.path)).size });
      advance(run, step, { event: 'applied', text: n.output });
    } else if (step.role === 'check') {
      if (h.mode !== 'edit' || !h.check || !h.patches.at(-1)?.appliedAt) throw invalid();
      const before = await version(space, h);
      await this.save(run);
      signal.throwIfAborted();
      const result = await (this.d.verify ?? verify)(space.root, h.check, before, signal);
      result.readThrough = h.tools.length;
      h.checks.push(result);
      n.output = result.timeout
        ? tr('验证超时')
        : result.empty
          ? tr('没有发现可执行的测试')
          : tr('验证退出码 {code}', { code: result.exitCode ?? result.signal ?? '?' });
      log(run, 'check', n.output, step.id);
      if ((await version(space, h)) !== before || result.version !== before || result.id !== h.check) throw invalid();
      if (result.timeout || result.empty || result.signal || result.exitCode === null) throw new HostFault(n.output);
      advance(run, step, { event: result.ok && !result.exitCode ? 'passed' : 'failed', text: n.output });
    } else if (step.role === 'deliver') {
      const readThrough = h.checks.at(-1)?.readThrough;
      const verified = await version(space, { patches: h.patches, tools: h.tools.slice(0, readThrough) });
      if (readThrough !== undefined && readThrough < h.tools.length) await version(space, h);
      signal.throwIfAborted();
      h.answer = assertDeliverable(run, verified);
      n.output = h.answer;
    } else if (step.role === 'gate') {
      throw invalid();
    } else {
      const result = await work(run, step, space, signal, {
        ask: (...args) => this.ask(live, step, ...args),
        tool: (req, query) => this.read(live, step, req, query),
        observe: (msg) => log(run, 'retry', msg, step.id),
      });
      signal.throwIfAborted();
      n.output = result.text;
      advance(run, step, result);
    }
    n.state = 'done';
    n.finishedAt = Date.now();
    log(run, 'result', step.title, step.id);
    await this.save(run);
  }

  private async ask(
    live: Live,
    step: HostStep,
    profile: HostProfile,
    system: string,
    user: string,
    maxTokens: number,
    schema?: object,
    cacheAnchor?: number,
  ) {
    const {
      run,
      ctrl: { signal },
    } = live;
    const h = run.host;
    const port = this.d.models;
    if (!port || h.profile.protocol === 'proof') throw invalid();
    let recoverOutput = false;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      admitCall(run);
      let call: HostCall | undefined;
      // Recheck limits after the provider queue, then reserve synchronously
      // before the checkpoint. A cancelled queue entry never incurs a call.
      const reserve = async () => {
        signal.throwIfAborted();
        if (call) throw invalid();
        admitCall(run);
        call = { id: randomUUID(), at: Date.now(), pin: profile.pin, nodeId: step.id, status: 'started' };
        h.calls.push(call);
        await this.save(run);
        signal.throwIfAborted();
      };
      try {
        const request = {
          runId: run.id,
          profile,
          system,
          user,
          maxTokens,
          ...(recoverOutput ? { recoverOutput: true } : {}),
          signal,
          schema,
          cacheAnchor,
          cacheScope: JSON.stringify([this.affinitySalt, h.rootId]),
        };
        if (!port.submit) await reserve();
        const reply = await (port.submit ? port.submit(request, reserve) : port.ask(request));
        if (!call) throw invalid();
        bill(run, call, 'ok', reply.usage);
        signal.throwIfAborted();
        return reply.text;
      } catch (e) {
        if (call)
          bill(
            run,
            call,
            signal.aborted ? 'interrupted' : 'failed',
            e instanceof HostFault && e.usage ? e.usage : blankUsage(true),
          );
        signal.throwIfAborted();
        if (!(e instanceof HostFault) || attempt || h.limits.tokenLimit) throw e;
        // A reasoning model can reach the output cap before producing any
        // answer. The receipt is already booked. Only the model request can
        // be re-issued, once, and both attempts consume a call slot.
        // When a delegated lookup spends the entire response on reasoning,
        // repeating the same task unchanged often consumes the larger cap
        // too. Keep the evidence and required format, narrow only the remit.
        if (step.role === 'probe' && (e instanceof ReasoningOnly || e instanceof OutputLimit)) {
          system +=
            ' Retry this read-only assignment only. Use the shortest direct check and report the essential values in one compact finding. Leave other tasks to their owners. If uncertain, identify what is missing. Keep the required JSON format.';
        }
        recoverOutput = e instanceof ReasoningOnly || e instanceof OutputLimit;
        // Step 5 Preview always reasons. Allow more space on the one metered
        // recovery attempt when it consumed the entire smaller output cap.
        const retryCap = /(?:^|\/)step-5-preview$/i.test(profile.model) ? 8192 : 4096;
        if (e instanceof ReasoningOnly) {
          log(run, 'retry', tr('模型已结束推理，但没有返回正文，本步骤重试一次'), step.id);
          maxTokens = Math.max(maxTokens, retryCap);
          continue;
        }
        if (e instanceof OutputLimit && maxTokens < retryCap) {
          maxTokens = retryCap;
          log(run, 'retry', tr('回复被截断，增加输出上限后重试一次'), step.id);
          continue;
        }
        if (!e.transient) throw e;
        log(run, 'retry', tr('模型暂不可用，稍后重试一次'), step.id);
        await delay(800, undefined, { signal });
      }
    }
  }

  async settled(id: string) {
    await this.live.get(id)?.done;
  }
}
