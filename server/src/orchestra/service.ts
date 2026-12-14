import { runSummary } from './live.js';
import { HostHistory, fileStamp } from './history.js';
import { HostController } from '../harness/controller.js';
import type { HostDecision } from '../harness/types.js';
import type { ModelPort } from '../harness/model.js';
import { ExecutionSlots } from '../harness/slots.js';
import { SessionTickets } from '../harness/tickets.js';
import { stopMessage, turnStop } from '../harness/outcome.js';
import { EventEmitter } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentKind, Goal, PermissionMode } from '../protocol.js';
import { agentSlug, downstreamOf, nodeAgents, parseWinner, renderPrompt, validateWorkflow } from './dag.js';
import type { MergeResult, OrchGit } from './git.js';
import type { CompareCandidate, NodeRun, OrchCleanup, OrchOrphan, OrchCompareNode, OrchNode, OrchRun, OrchRunSummary, OrchTaskNode, OrchWorktree, Workflow, WorkflowTemplate } from './types.js';
import { tr } from '../i18n/index.js';

export type { OrchGit } from './git.js';
export const DEFAULT_MAX_PARALLEL = 3;
const JUDGE_REPLY_LIMIT = 4000;
const JUDGE_DIFF_LIMIT = 12000;
const RESTART_ERROR = tr('服务重启中断');

/** A session the orchestrator opened. Events are watched by id (pool level), never on a runner instance. */
export interface OrchSession { readonly sessionId: string }
export interface SessionHandlers { message?(m: unknown): void; state?(state: string, error?: string): void; /** the runner was hot-swapped (provider / agent) under the same id */ swapped?(): void }

/** The slice of GoalService an `untilDone` task uses. */
export interface OrchGoals extends EventEmitter {
  create(p: { objective: string; cwd: string; agent?: string; permissionMode?: string; model?: string; sessionId?: string }): Promise<Goal>;
  start(id: string, nested?:boolean): Promise<Goal>;
  pause(id: string): Promise<Goal>;
  remove(id: string): Promise<void>;
  get(id: string): Goal | undefined;
}

export interface OrchDeps {
  /** `<dataDir>/orchestra` — one `<runId>.json` per run */
  dir: string;
  /** `<dataDir>/worktrees` — every worktree the orchestrator creates lives here, outside the user's repo */
  worktreeRoot: string;
  /** open a brand-new session (the same path as the hub's `session.open`: provider defaults, features, canonical) */
  open(p: { agent: AgentKind; cwd: string; model?: string; permissionMode?: PermissionMode; title: string }): Promise<OrchSession>;
  /** send once the session is ready; resolves false (nothing sent) when `isCancelled()` turned true while waiting */
  send(sessionId: string, text: string, isCancelled?: () => boolean): Promise<boolean>;
  /** subscribe to a session by id — survives the runner behind it being replaced (provider / agent hot swap) */
  watch(sessionId: string, on: SessionHandlers): () => void;
  /** interrupt a running turn (or close a session that is still starting) */
  stop(sessionId: string): Promise<void>;
  /** stop a session's process (Windows can't delete a worktree some process still has as its cwd) */
  close(sessionId: string): Promise<void>;
  /** runner state of a session (undefined = not open) */
  sessionState(sessionId: string): string | undefined;
  /** group a session opened in a worktree under the run directory in the sidebar */
  tag(sessionId: string, groupCwd: string): Promise<void>;
  /** expand `<session-ref>` markers into briefings (what `send` does implicitly) */
  expand(text: string): Promise<string>;
  git: OrchGit;
  goals?: OrchGoals;
  workflows: { list(): Workflow[]; set(w: Workflow): Promise<void>; remove(id: string): Promise<void> };
  /** installed + enabled agents */
  available(): Promise<AgentKind[]>;
  maxParallel(): number;
  slots?: ExecutionSlots;
  models?: ModelPort;
  /** a node started waiting for a human (approval / compare pick) */
  notify?(run: OrchRun, nodeId: string, what: 'approval' | 'compare'): void;
}

interface Finish { ok: boolean; cancelled?: boolean; output?: string; error?: string; costUsd?: number }

const TERMINAL = new Set(['done', 'failed', 'skipped', 'cancelled']);
const BAD = new Set(['failed', 'skipped', 'cancelled']);

const PLAN_TEMPLATE: WorkflowTemplate = {
  id: 'plan-impl-review', name: tr('计划 → 实现 → 审查'), description: tr('Claude 规划、人工审批、Codex 实现、Claude 审查'),
  nodes: [
    { id: 'plan', kind: 'task', title: tr('规划'), agent: 'claude', workspace: 'shared', permissionMode: 'plan', dependsOn: [], prompt: tr("为下面的需求写一份实现计划：要改哪些文件、每一步做什么、怎么验证。只写计划，不要改代码。\n\n需求：{{input}}") },
    { id: 'approve', kind: 'approval', title: tr('审批计划'), note: tr('看一眼计划；驳回时写下意见，整个编排会停下'), dependsOn: ['plan'] },
    { id: 'impl', kind: 'task', title: tr('实现'), agent: 'codex', workspace: 'shared', permissionMode: 'acceptEdits', dependsOn: ['approve'], prompt: tr("按下面的计划实现，完成后跑相关测试并汇报结果。\n\n需求：{{input}}\n\n计划：\n{{nodes.plan.output}}\n\n审批意见：{{nodes.approve.approval}}") },
    { id: 'review', kind: 'task', title: tr('审查'), agent: 'claude', workspace: 'shared', permissionMode: 'default', dependsOn: ['impl'], prompt: tr("审查工作区里刚完成的改动（git diff）：正确性、边界、测试覆盖、和计划是否一致。列出问题，按严重程度排序。\n\n需求：{{input}}\n\n实现者的汇报：\n{{nodes.impl.output}}") },
  ],
};
const COMPARE_TEMPLATE: WorkflowTemplate = {
  id: 'three-way', name: tr('三方比选'), description: tr('同一个任务交给多个 agent 各自在 worktree 里做，比较后选一个合并'),
  nodes: [{ id: 'compare', kind: 'compare', title: tr('比选实现'), agents: ['claude', 'codex', 'gemini'], dependsOn: [], permissionMode: 'acceptEdits', prompt: tr("{{input}}\n\n完成后简要说明你的做法和改动。") }],
};
const BUGFIX_TEMPLATE: WorkflowTemplate = {
  id: 'bugfix', name: tr('修 bug + 测试'), description: tr('先写复现测试，再一直修到测试通过，最后回归'),
  nodes: [
    { id: 'repro', kind: 'task', title: tr('复现'), agent: 'claude', workspace: 'shared', permissionMode: 'acceptEdits', dependsOn: [], prompt: tr("先写一个能复现下面这个 bug 的失败测试（不要修 bug），跑一下确认它确实失败，汇报测试文件和失败信息。\n\nbug：{{input}}") },
    { id: 'fix', kind: 'task', title: tr('修复'), agent: 'claude', workspace: 'shared', permissionMode: 'acceptEdits', untilDone: true, dependsOn: ['repro'], prompt: tr("修复这个 bug，让复现测试通过，且不破坏其它测试。\n\nbug：{{input}}\n\n复现情况：\n{{nodes.repro.output}}") },
    { id: 'verify', kind: 'task', title: tr('回归'), agent: 'claude', workspace: 'shared', permissionMode: 'acceptEdits', dependsOn: ['fix'], prompt: tr('跑完整测试套件，确认 bug 已修复、没有回归。汇报通过 / 失败的数字和改动摘要。') },
  ],
};
export const ORCH_TEMPLATES: WorkflowTemplate[] = [PLAN_TEMPLATE, COMPARE_TEMPLATE, BUGFIX_TEMPLATE];

/** Templates with their agents resolved against what's installed: tasks fall back to Claude, compare keeps the installed ones. */
export function resolveTemplates(available: AgentKind[]): WorkflowTemplate[] {
  const has = (a: AgentKind) => available.includes(a);
  return ORCH_TEMPLATES.map((t) => ({
    ...t,
    nodes: t.nodes.map((n): OrchNode => {
      if (n.kind === 'task') return { ...n, agent: has(n.agent) ? n.agent : 'claude' };
      if (n.kind === 'compare') {
        const agents = n.agents.filter(has);
        return { ...n, agents: agents.length >= 2 ? agents : [...new Set([...agents, ...available])].slice(0, Math.max(2, agents.length)) };
      }
      return { ...n };
    }),
  }));
}


const stripStatus = (t: string) => t.replace(/\n?\s*GOAL_STATUS:.*$/i, '').trim();

function newNodeRun(prev?: NodeRun): NodeRun {
  // keep the session history of earlier attempts, and every worktree they made: retries never delete anything
  const retained = [...(prev?.retained ?? []), ...(prev?.worktrees ?? [])];
  return { state: 'pending', sessionIds: prev ? [...prev.sessionIds] : [], attempts: prev?.attempts ?? 0, ...(retained.length ? { retained } : {}) };
}

/** `<name>-<hash>` of a repo root: one folder per repository under the worktree root. */
const isBusy = (state?: string) => state === 'running' || state === 'starting' || state === 'waiting';

const mergeFailText = (branch: string, error: string) => tr("合并 {branch} 没有成功：{error}\nworktree 与分支都保留着：处理冲突后点「重新合并」，或手动 git merge {branch2}", { branch, error, branch2: branch });

/** `x` capped at `n` chars, the cut part replaced by a short hash (Windows path length). */
function short(x: string, n: number) {
  return x.length <= n ? x : `${x.slice(0, n - 5)}~${createHash('sha1').update(x).digest('hex').slice(0, 4)}`;
}

function repoKey(root: string) {
  const name = short(path.basename(root).replace(/[^A-Za-z0-9._-]+/g, '-') || 'repo', 24);
  return `${name}-${createHash('sha1').update(path.resolve(root).toLowerCase()).digest('hex').slice(0, 8)}`;
}

/**
 * Multi-agent orchestration engine. A run is a DAG of nodes; every task node is an ordinary session
 * (opened through the same path as the UI), so it shows up in the sidebar, Mission Control, permission
 * prompts and the ledger. State lives in memory and is written to `<dir>/<runId>.json` on every change.
 * Emits `changed(run, removed?)` and `workflows`.
 *
 * Safety rules: worktrees / branches are only ever deleted when they hold nothing the orchestrator didn't
 * put there (clean, and the branch either merged or still at the tip it recorded); retries get fresh
 * names; a failed merge leaves everything in place.
 */
export class OrchestraService extends EventEmitter {
  private runs = new Map<string, OrchRun>();
  private readonly history: HostHistory;
  private writes = new Map<string, Promise<void>>();
  /** Only in-process candidates may include edits made during live review. */
  private recovered = new WeakSet<CompareCandidate>();
  private mergeChain: Promise<unknown> = Promise.resolve();
  private goalWatch = new Map<string, (g: Goal | undefined) => void>();
  /** runs with a user action (resume / retry / pick / cancel / remove) in flight */
  private busy = new Set<string>();
  /** runs with a merge into the base branch in flight (cancel waits for it) */
  private merging = new Map<string, number>();
  readonly slots: ExecutionSlots;
  private tickets: SessionTickets;
  private readonly published = new Map<string, OrchRun>();
  readonly host: HostController;
  /** set by shutdown(): nothing new starts and session closes are not failures (init() marks them on next boot) */
  private stopping = false;

  constructor(private d: OrchDeps) {
    super();
    this.history = new HostHistory(d.dir);
    this.slots = d.slots ?? new ExecutionSlots(() => d.maxParallel() || DEFAULT_MAX_PARALLEL);
    this.tickets = new SessionTickets(this.slots);
    this.host = new HostController({
      slots: this.slots, models: d.models,
      register: run => { this.runs.set(run.id,run); },
      forget: run => { this.runs.delete(run.id); },
      notify: run => { this.published.delete(run.id); this.emit('changed',run); },
      checkpoint: async run => {
        const snapshot = JSON.stringify(run);
        await this.write(run,snapshot);
        if (this.runs.get(run.id) === run) {
          // Do not mix newer in-flight mutations with a committed revision. A
          // window that fetches the detail between two events needs a stable base.
          const visible=JSON.parse(snapshot) as OrchRun;
          if(visible.state==='running') this.published.set(run.id,visible);
          else this.published.delete(run.id);
          if (HostHistory.eligible(visible)) await this.archive(run, visible);
          this.emit('changed',visible);
        }
      },
    });
    d.goals?.on('changed', () => {
      if (this.stopping) return;
      for (const [id, cb] of [...this.goalWatch]) cb(d.goals!.get(id));
    });
  }

  pauseHost(id:string) { return this.locked(id,()=>this.host.pause(this.get(id))); }
  decideHost(p:HostDecision) { return this.locked(p.runId,()=>this.host.decide(this.get(p.runId),p)); }

  private async archive(run: OrchRun, visible = run) {
    const stamp = await fileStamp(path.join(this.d.dir, run.id + '.json')).catch(() => undefined);
    if (stamp && this.runs.get(run.id) === run && this.history.remember(visible, stamp)) this.runs.delete(run.id);
  }

  /** Restore checkpoints without opening a session, calling a model or replaying any action. */
  async init() {
    await fs.mkdir(this.d.dir, { recursive: true });
    const files = (await fs.readdir(this.d.dir).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
    await this.history.restore(files);
    for (const f of files) {
      if (this.history.has(f.slice(0,-5))) continue;
      try {
        const file = path.join(this.d.dir, f);
        if (!(await fs.lstat(file)).isFile()) continue;
        const run = JSON.parse(await fs.readFile(file, 'utf8')) as OrchRun;
        if (!run?.id || !run.nodes || f !== run.id + '.json') continue;
        if (run.host) {
          const changed=this.host.recover(run);
          this.runs.set(run.id,run);
          if(changed) await this.write(run,JSON.stringify(run));
          if (HostHistory.eligible(run)) await this.archive(run);
          continue;
        }
        for (const node of Object.values(run.nodes))
          for (const candidate of node.candidates ?? []) if (candidate.state === 'done') this.recovered.add(candidate);
        if (run.state === 'running' || run.state === 'waiting') {
          let interrupted=false;
          for (const nr of Object.values(run.nodes)) {
            delete nr.queued;
            if (nr.state === 'running') { interrupted=true; nr.state = 'failed'; nr.error = RESTART_ERROR; nr.finishedAt = Date.now(); }
            for (const c of nr.candidates ?? []) if (c.state === 'running') { delete c.queued; c.state = 'failed'; c.error = RESTART_ERROR; }
            if (nr.judge?.state === 'running') { delete nr.judge.queued; nr.judge.state = 'failed'; nr.judge.error = RESTART_ERROR; }
          }
          if (!interrupted && Object.values(run.nodes).some(nr=>nr.state==='waiting')) run.state='waiting';
          else { run.state='failed'; run.error=RESTART_ERROR; run.finishedAt=Date.now(); }
          this.runs.set(run.id, run);
          void this.write(run);
        } else this.runs.set(run.id, run);
      } catch { /* a torn / foreign file: skip it */ }
    }
    await this.history.flush();
  }

  // ---- workflows ----
  templates = async () => resolveTemplates(await this.d.available());
  workflows() { return [...this.d.workflows.list()].sort((a, b) => b.updatedAt - a.updatedAt); }

  async saveWorkflow(w: Omit<Workflow, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): Promise<Workflow> {
    if (!w.name?.trim()) throw new Error(tr('工作流需要一个名字'));
    if (!w.cwd?.trim()) throw new Error(tr('工作流需要一个工作目录'));
    const nodes = (w.nodes ?? []).map((n) => ({ ...n, dependsOn: [...new Set(n.dependsOn ?? [])] })) as OrchNode[];
    const errs = validateWorkflow({ nodes }, { isGitRepo: !!(await this.d.git.root(w.cwd)) });
    if (errs.length) throw new Error(errs.join('\n'));
    const prev = w.id ? this.d.workflows.list().find((x) => x.id === w.id) : undefined;
    const now = Date.now();
    const out: Workflow = { id: prev?.id ?? randomBytes(5).toString('hex'), name: w.name.trim(), description: w.description, cwd: w.cwd, nodes, createdAt: prev?.createdAt ?? now, updatedAt: now };
    await this.d.workflows.set(out);
    this.emit('workflows');
    return out;
  }

  async removeWorkflow(id: string) { await this.d.workflows.remove(id); this.emit('workflows'); }

  // ---- runs ----
  list(): OrchRunSummary[] {
    return [...this.runs.values()].map(r => runSummary(this.published.get(r.id) ?? r))
      .concat(this.history.list()).sort((a,b) => b.startedAt - a.startedAt);
  }

  /** Read-only detail, including cold records. Live runs return synchronously
   * so a watcher can subscribe at the exact revision it has received. */
  snapshot(id:string) { return this.published.get(id) ?? this.runs.get(id) ?? this.history.detail(id); }

  /** Mutable runs and recently completed records. Use snapshot for history. */
  get(id: string): OrchRun {
    const r = this.runs.get(id) ?? this.history.hot(id);
    if (!r) throw new Error(tr('运行记录不存在'));
    return r;
  }

  private async locked<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(runId)) throw new Error(tr('这个运行正在处理上一个操作，稍候再试'));
    this.busy.add(runId);
    try { return await fn(); } finally { this.busy.delete(runId); }
  }

  async start(workflowId: string, input: string): Promise<OrchRun> {
    const w = this.d.workflows.list().find((x) => x.id === workflowId);
    if (!w) throw new Error(tr('工作流不存在'));
    const root = await this.d.git.root(w.cwd);
    const errs = validateWorkflow(w, { isGitRepo: !!root, available: await this.d.available() });
    if (errs.length) throw new Error(errs.join('\n'));
    const needsWorktree = w.nodes.some((n) => n.kind === 'compare' || (n.kind === 'task' && n.workspace === 'worktree'));
    const baseBranch = root ? (await this.d.git.currentBranch(w.cwd)) ?? undefined : undefined;
    if (needsWorktree && !baseBranch) throw new Error(tr('工作目录处于分离 HEAD：worktree / 比选需要一个分支来合并结果，先切到一个分支'));
    const run: OrchRun = {
      id: randomBytes(4).toString('hex'), workflowId: w.id, name: w.name, cwd: w.cwd, input: input ?? '', baseBranch,
      startedAt: Date.now(), state: 'running', workflow: structuredClone(w.nodes),
      nodes: Object.fromEntries(w.nodes.map((n) => [n.id, newNodeRun()])),
    };
    this.runs.set(run.id, run);
    this.tick(run);
    return run;
  }

  async cancel(runId: string): Promise<OrchRun> {
    if (this.merging.get(runId)) throw new Error(tr('正在把结果合并回基线分支，合并完成后再取消'));
    return this.locked(runId, async () => {
      if (this.history.has(runId)) return this.history.detail(runId);
      const run = this.get(runId);
      if (TERMINAL.has(run.state)) return run;
      if (run.host) return this.host.cancel(run);
      run.state = 'cancelled';
      const stops:Promise<void>[] = [];
      run.finishedAt = Date.now();
      for (const [id, nr] of Object.entries(run.nodes)) {
        if (nr.state === 'running' || nr.judge?.state === 'running') {
          const live = nr.candidates ? [...nr.candidates.filter(c => c.state === 'running').map(c => c.sessionId), nr.judge?.state === 'running' ? nr.judge.sessionId : undefined]
            : nr.queued ? [] : [nr.sessionIds.at(-1)];
          for (const sid of new Set(live)) if (sid) stops.push(this.d.stop(sid).catch(() => {}));
          if (nr.goalId) { this.goalWatch.delete(nr.goalId); void this.d.goals?.pause(nr.goalId).catch(() => {}); }
        }
        if (!TERMINAL.has(nr.state)) run.nodes[id] = { ...nr, state: 'cancelled', finishedAt: Date.now() };
      }
      this.tickets.withdraw(run.id, Promise.all(stops));
      this.save(run);
      return run;
    });
  }

  /** Continue a failed / cancelled run: every node that isn't done goes back to pending (done outputs are kept). */
  async resume(runId: string): Promise<OrchRun> {
    return this.locked(runId, async () => {
      const run = this.get(runId);
      if (run.host) return this.host.resume(run);
      if (run.state !== 'failed' && run.state !== 'cancelled') throw new Error(tr('只有失败或已取消的运行可以续跑'));
      for (const n of run.workflow) {
        const prev=run.nodes[n.id];
        if (prev.state==='done' || prev.state==='waiting') continue;
        const next=newNodeRun(prev);
        if (n.kind==='compare' && prev.candidates && prev.state==='failed') {
          next.candidates=prev.candidates;
          next.baseHead=prev.baseHead;
        }
        run.nodes[n.id]=next;
      }
      run.state = 'running';
      run.error = undefined;
      run.finishedAt = undefined;
      this.tick(run);
      return run;
    });
  }

  /** Re-run one node (and its not-yet-done downstream) in fresh sessions / fresh worktrees; old ones are kept. */
  async retry(runId: string, nodeId: string): Promise<OrchRun> {
    return this.locked(runId, async () => {
      const run = this.get(runId);
      if (run.host) throw new Error(tr('自主任务由任务图决定下一步'));
      const nr = run.nodes[nodeId];
      if (!nr) throw new Error(tr('节点不存在'));
      if (nr.state === 'done') throw new Error(tr('已经完成的节点不能重试'));
      if (nr.state === 'running' || nr.state === 'pending') throw new Error(tr('节点还没结束'));
      if (nr.state === 'waiting' && this.nodeOf(run, nodeId).kind === 'approval') throw new Error(tr('审批节点直接通过 / 驳回即可'));
      this.stopJudge(nr);
      run.nodes[nodeId] = newNodeRun(nr);
      for (const id of downstreamOf(run.workflow, nodeId)) if (run.nodes[id].state !== 'done') run.nodes[id] = newNodeRun(run.nodes[id]);
      if (run.state !== 'running' && run.state !== 'waiting') { run.state = 'running'; run.error = undefined; run.finishedAt = undefined; }
      this.tick(run);
      return run;
    });
  }

  async approve(runId: string, nodeId: string, decision: 'approve' | 'reject', comment?: string): Promise<OrchRun> {
    if (decision !== 'approve' && decision !== 'reject') throw new Error(tr('不认识的审批结果：{decision}', { decision: String(decision) }));
    const run = this.get(runId);
    const node = this.nodeOf(run, nodeId);
    const nr = run.nodes[nodeId];
    if (!this.alive(run) || node.kind !== 'approval' || nr.state !== 'waiting') throw new Error(tr('这个节点不在等待审批'));
    nr.approval = { decision, comment: comment?.trim() || undefined, at: Date.now() };
    nr.finishedAt = Date.now();
    if (decision === 'approve') { nr.state = 'done'; nr.output = nr.approval.comment ?? ''; }
    else { nr.state = 'failed'; nr.error = tr('被驳回{v}', { v: nr.approval.comment ? `：${nr.approval.comment}` : '' }); }
    this.tick(run);
    return run;
  }

  /**
   * Compare: commit anything new in the winner's worktree, merge its branch into the base branch, then drop
   * the worktrees / losing branches that hold nothing but what the run put there. A failed merge sends the
   * node back to `waiting` with everything kept, so the user can fix things and pick again.
   */
  async pick(runId: string, nodeId: string, winner: AgentKind): Promise<OrchRun> {
    return this.locked(runId, async () => {
      const run = this.get(runId);
      const node = this.nodeOf(run, nodeId);
      const nr = run.nodes[nodeId];
      if (!this.alive(run) || node.kind !== 'compare' || nr.state !== 'waiting') throw new Error(tr('这个节点不在等待选择'));
      const cand = nr.candidates?.find((c) => c.agent === winner);
      if (!cand || cand.state !== 'done' || !cand.worktree) throw new Error(tr('只能选一个成功完成的候选'));
      if (cand.sessionId && isBusy(this.d.sessionState(cand.sessionId))) throw new Error(tr('胜者的对话还在运行，先停止或等它结束再选'));
      this.stopJudge(nr);
      const wt = cand.worktree;
      const root = (await this.d.git.root(run.cwd)) ?? run.cwd;
      nr.state = 'running';
      nr.error = undefined;
      nr.note = tr('合并中…');
      this.save(run);
      // held until the node has settled (merged + cleaned up, or back to waiting): no cancel in between
      this.merging.set(run.id, (this.merging.get(run.id) ?? 0) + 1);
      try {
        let res: MergeResult;
        try {
          const message = `orchestra(${run.name}): ${node.title} ← ${winner}`;
          if (this.recovered.has(cand)) {
            // Check inside the serialized merge, not before another run changes
            // the base. Never stage post-restart edits and merge the exact SHA.
            res = await this.mergeBack(run, wt, message, async () =>
              await this.reusable(run, nr, cand, root, await this.d.git.head(root)) ? cand.head : undefined);
          } else {
            // Live review explicitly includes manual edits to that checkout.
            if (await this.d.git.currentBranch(wt.path) !== wt.branch) throw new Error(tr('候选目录已切换分支'));
            await this.d.git.commitAll(wt.path, `orchestra(${run.name}): ${node.title} by ${winner}`);
            cand.head = await this.d.git.head(wt.path);
            const st = await this.d.git.diffStat(root, run.baseBranch!, wt.branch);
            cand.diffStat = st.stat;
            cand.files = st.files;
            res = await this.mergeBack(run, wt, message);
          }
        } catch (e: any) {
          res = { ok: false, kind: 'failed', error: tr('提交胜者 worktree 失败：{message}', { message: e?.message ?? e }) };
        }
        nr.note = undefined;
        if (run.nodes[nodeId] !== nr) return run;
        if (!res.ok) {
          nr.state = 'waiting';
          nr.error = tr('合并 {branch} 没有成功（worktree 与分支都保留着，处理后可以再选一次）：{error}', { branch: wt.branch, error: res.error });
          this.save(run);
          return run;
        }
        nr.winner = winner;
        nr.output = cand.output ?? '';
        const kept: OrchCleanup['kept'] = [];
        for (const sid of [...(nr.candidates ?? []).map((c) => c.sessionId), nr.judge?.sessionId]) if (sid) await this.d.close(sid).catch(() => {});
        for (const c of nr.candidates ?? []) {
          if (!c.worktree) continue;
          const r = await this.drop(root, run.baseBranch!, c.worktree, { keepBranch: c.agent === winner, expectTip: c.agent === winner ? undefined : c.head });
          kept.push(...r.kept);
        }
        if (kept.length) nr.note = tr('保留了：{map}', { map: kept.map((k) => `${k.path ?? k.branch}（${k.branch}，${k.reason}）`).join('；') });
        nr.state = 'done';
        nr.finishedAt = Date.now();
      } finally {
        this.merging.set(run.id, (this.merging.get(run.id) ?? 1) - 1);
      }
      this.tick(run);
      return run;
    });
  }

  /**
   * A worktree task whose merge back failed (conflict, the user's own merge in progress…): once the user
   * has sorted it out, merge the kept branch again with every check, then continue the run.
   */
  async remerge(runId: string, nodeId: string): Promise<OrchRun> {
    if (this.merging.get(runId)) throw new Error(tr('正在合并，稍候'));
    return this.locked(runId, async () => {
      const run = this.get(runId);
      const node = this.nodeOf(run, nodeId);
      const nr = run.nodes[nodeId];
      const wt = nr?.worktrees?.[nr.worktrees.length - 1];
      if (node.kind !== 'task' || !nr.mergePending || nr.state !== 'failed' || !wt) throw new Error(tr('这个节点没有待重新合并的分支'));
      this.merging.set(run.id, (this.merging.get(run.id) ?? 0) + 1);
      try {
        let res: MergeResult;
        try {
          await this.d.git.commitAll(wt.path, `orchestra(${run.name}): ${node.title} by ${node.agent}`);
          res = await this.mergeBack(run, wt, `orchestra(${run.name}): ${node.title}`);
        } catch (e: any) {
          res = { ok: false, kind: 'failed', error: tr('提交 worktree 失败：{message}', { message: e?.message ?? e }) };
        }
        if (!res.ok) {
          nr.error = mergeFailText(wt.branch, res.error);
          this.save(run);
          return run;
        }
        const sid = nr.sessionIds[nr.sessionIds.length - 1];
        if (sid) await this.d.close(sid).catch(() => {});
        const root = (await this.d.git.root(run.cwd)) ?? run.cwd;
        const r = await this.drop(root, run.baseBranch!, wt, {});
        nr.note = r.kept.length ? tr('保留了：{map}', { map: r.kept.map((k) => `${k.path ?? k.branch}（${k.reason}）`).join('；') }) : undefined;
        nr.mergePending = undefined;
        nr.error = undefined;
        nr.state = 'done';
        nr.finishedAt = Date.now();
        for (const id of downstreamOf(run.workflow, nodeId)) if (run.nodes[id].state !== 'done') run.nodes[id] = newNodeRun(run.nodes[id]);
        if (run.state !== 'running' && run.state !== 'waiting') { run.state = 'running'; run.error = undefined; run.finishedAt = undefined; }
      } finally {
        this.merging.set(run.id, (this.merging.get(run.id) ?? 1) - 1);
      }
      this.tick(run);
      return run;
    });
  }

  // ---- orphan worktrees (a deleted run record leaves its directories behind) ----
  private known(): Set<string> {
    return new Set([...this.runs.values()].flatMap((r) => this.worktreesOf(r).map((w) => path.resolve(w.path).toLowerCase())));
  }

  /** Directories under the worktree root that no run references any more. */
  async orphans(): Promise<OrchOrphan[]> {
    const known = this.known();
    const out: OrchOrphan[] = [];
    const repos = await fs.readdir(this.d.worktreeRoot, { withFileTypes: true }).catch(() => []);
    for (const r of repos) {
      if (!r.isDirectory()) continue;
      const repoDir = path.join(this.d.worktreeRoot, r.name);
      for (const e of await fs.readdir(repoDir, { withFileTypes: true }).catch(() => [])) {
        const p = path.join(repoDir, e.name);
        if (!e.isDirectory() || known.has(path.resolve(p).toLowerCase())) continue;
        out.push({ path: p, ...(await this.d.git.orphan(p)) });
      }
    }
    return out;
  }

  /** Remove one orphan worktree — only when git can vouch it holds no uncommitted work. Its branch stays. */
  async removeOrphan(p: string): Promise<{ removed: string; branch?: string }> {
    const abs = path.resolve(p);
    const rel = path.relative(path.resolve(this.d.worktreeRoot), abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(/[\\/]/).length !== 2) throw new Error(tr('只能删除编排 worktree 目录下的孤儿目录'));
    if (this.known().has(abs.toLowerCase())) throw new Error(tr('这个 worktree 还属于某条运行记录'));
    const info = await this.d.git.orphan(abs);
    if (info.broken || !info.root) throw new Error(tr('git 链接已断，无法确认里面没有未提交的改动，请手动检查后删除：{abs}', { abs }));
    if (info.dirty) throw new Error(tr('worktree 里有未提交的改动，不删除：{abs}', { abs }));
    await this.d.git.worktreeRemove(info.root, abs);
    return { removed: abs, branch: info.branch };
  }

  async diff(runId: string, nodeId: string, agent: AgentKind): Promise<string> {
    const run = this.get(runId);
    const nr = run.nodes[nodeId];
    const wt = nr?.candidates?.find((c) => c.agent === agent)?.worktree ?? nr?.worktrees?.find((w) => w.agent === agent);
    if (!wt || !run.baseBranch) throw new Error(tr('没有这个候选的 worktree'));
    const root = (await this.d.git.root(run.cwd)) ?? run.cwd;
    return this.d.git.diff(root, run.baseBranch, wt.branch);
  }

  /** Every worktree a run ever created (current attempts, candidates, earlier attempts). */
  private worktreesOf(run: OrchRun): OrchWorktree[] {
    const all = Object.values(run.nodes).flatMap((nr) => [...(nr.worktrees ?? []), ...(nr.candidates ?? []).flatMap((c) => (c.worktree ? [c.worktree] : [])), ...(nr.retained ?? [])]);
    return [...new Map(all.map((w) => [path.resolve(w.path), w])).values()];
  }

  /** Delete the run record; with `cleanup`, also its worktrees / branches that hold nothing unmerged. */
  async remove(runId: string, cleanup = false): Promise<OrchCleanup> {
    return this.locked(runId, async () => {
      const run = this.history.has(runId) ? await this.history.detail(runId) : this.get(runId);
      if (run.state === 'running' || run.state === 'waiting') throw new Error(tr('运行中的编排先取消再删除'));
      const out: OrchCleanup = { removed: [], kept: [] };
      if (cleanup && run.baseBranch) {
        const root = (await this.d.git.root(run.cwd)) ?? run.cwd;
        for (const wt of this.worktreesOf(run)) {
          const r = await this.drop(root, run.baseBranch, wt, {});
          out.removed.push(...r.removed);
          out.kept.push(...r.kept);
        }
      }
      await this.writes.get(runId);
      await fs.rm(path.join(this.d.dir, `${runId}.json`), { force: true });
      this.runs.delete(runId);
      this.history.remove(runId);
      this.emit('changed', run, true);
      await this.history.flush();
      return out;
    });
  }

  /**
   * Remove a worktree and its branch — but only what holds nothing of anyone else's: a dirty worktree is
   * kept; the branch goes only when merged into the base, or (`expectTip`) when it still points at the
   * commit the orchestrator recorded.
   */
  private async drop(root: string, base: string, wt: OrchWorktree, o: { keepBranch?: boolean; expectTip?: string }): Promise<OrchCleanup> {
    const out: OrchCleanup = { removed: [], kept: [] };
    const info = await this.d.git.inspect(root, wt.path, wt.branch, base);
    if (info.exists && !info.linked) { out.kept.push({ path: wt.path, branch: wt.branch, reason: tr('git 链接已断（仓库或目录被移动 / 删除过，repair 也没接上），无法确认里面没有未提交的改动') }); return out; }
    if (info.exists) {
      if (info.dirty) { out.kept.push({ path: wt.path, branch: wt.branch, reason: tr('worktree 里有未提交的改动') }); return out; }
      if (await this.d.git.currentBranch(wt.path).catch(() => null) !== wt.branch) {
        out.kept.push({ path: wt.path, branch: wt.branch, reason: tr('候选目录已切换分支') });
        return out;
      }
      try { await this.d.git.worktreeRemove(root, wt.path); out.removed.push(wt.path); } catch (e: any) { out.kept.push({ path: wt.path, branch: wt.branch, reason: tr('删除 worktree 失败：{v}', { v: String(e?.message ?? e).split('\n')[0] }) }); return out; }
    }
    if (o.keepBranch || !info.branchExists) return out;
    const pinned = o.expectTip !== undefined;
    if (pinned ? info.tip !== o.expectTip : info.unmerged > 0) { out.kept.push({ branch: wt.branch, reason: pinned ? tr('分支上有新的提交') : tr('分支上有 {unmerged} 个未合并的提交', { unmerged: info.unmerged }) }); return out; }
    try { await this.d.git.deleteBranch(root, wt.branch, pinned); out.removed.push(wt.branch); } catch (e: any) { out.kept.push({ branch: wt.branch, reason: tr('删除分支失败：{v}', { v: String(e?.message ?? e).split('\n')[0] }) }); }
    return out;
  }

  /** `<worktreeRoot>/<repo>-<hash>/<run>-<node>-<agent>[-attemptN]` on `cw/<run>/<node>-<agent>[-attemptN]`; taken names are skipped. */
  private async makeWorktree(run: OrchRun, nodeId: string, agent: AgentKind, attempt: number): Promise<OrchWorktree> {
    const root = await this.d.git.root(run.cwd);
    if (!root || !run.baseBranch) throw new Error(tr('工作目录不是 git 仓库（或处于分离 HEAD），不能用 worktree'));
    const slug = agentSlug(agent);
    for (let k = Math.max(1, attempt); k < attempt + 50; k++) {
      const suffix = k > 1 ? `-attempt${k}` : '';
      const dir = path.join(this.d.worktreeRoot, repoKey(root), `${run.id}-${short(nodeId, 14)}-${short(slug, 14)}${suffix}`);
      const branch = `cw/${run.id}/${nodeId}-${slug}${suffix}`;
      if (!(await this.d.git.free(root, dir, branch))) continue;
      await this.d.git.worktreeAdd(root, dir, branch, run.baseBranch);
      return { agent, path: dir, branch };
    }
    throw new Error(tr('找不到可用的 worktree 名字'));
  }

  /** Merges are serialized: parallel nodes finishing together must not race on the same working tree. */
  private mergeBack(run: OrchRun, wt: OrchWorktree, message: string, pin?: () => Promise<string | undefined>): Promise<MergeResult> {
    const job = this.mergeChain.then(async (): Promise<MergeResult> => {
      const cur = await this.d.git.currentBranch(run.cwd);
      if (cur !== run.baseBranch) return { ok: false, kind: 'failed', error: tr('工作目录当前在 {cur}，不是编排开始时的 {baseBranch}；切回去后再来', { cur: cur ?? tr('分离 HEAD'), baseBranch: run.baseBranch }) };
      const ref = pin ? await pin() : wt.branch;
      if (!ref) return { ok: false, kind: 'failed', error: tr('恢复时发现基线或候选目录已变化。已保留原文件，请核对后重试节点。') };
      return this.d.git.merge(run.cwd, ref, message);
    });
    this.mergeChain = job.catch(() => {});
    return job.catch((e: any): MergeResult => ({ ok: false, kind: 'failed', error: e?.message ?? String(e) }));
  }

  // ---- scheduling ----
  private nodeOf(run: OrchRun, id: string): OrchNode {
    const n = run.workflow.find((x) => x.id === id);
    if (!n || n.kind === 'host' || run.host) throw new Error(tr('节点不存在'));
    return n;
  }

  private alive(run: OrchRun) { return !this.stopping && this.runs.get(run.id) === run && (run.state === 'running' || run.state === 'waiting'); }

  /** Advance a run: skip what can't run, start what's ready (≤ maxParallel), then derive the run state. */
  private tick(run: OrchRun) {
    if (run.host) return;
    if (!this.alive(run)) { this.save(run); return; }
    for (let changed = true; changed;) {
      changed = false;
      for (const n of run.workflow) {
        const nr = run.nodes[n.id];
        if (nr.state !== 'pending') continue;
        const bad = n.dependsOn.find((d) => BAD.has(run.nodes[d]?.state));
        if (bad) { run.nodes[n.id] = { ...nr, state: 'skipped', error: tr('上游「{title}」没有完成', { title: this.nodeOf(run, bad).title || bad }), finishedAt: Date.now() }; changed = true; }
      }
    }
    const limit = Math.max(1, this.d.maxParallel() || DEFAULT_MAX_PARALLEL);
    let running = Object.values(run.nodes).filter((x) => x.state === 'running').length;
    for (const n of run.workflow) {
      const nr = run.nodes[n.id];
      if (nr.state !== 'pending' || !n.dependsOn.every((d) => run.nodes[d]?.state === 'done')) continue;
      if (n.kind === 'approval') {
        nr.state = 'waiting';
        nr.startedAt = Date.now();
        this.d.notify?.(run, n.id, 'approval');
        continue;
      }
      if (running >= limit) continue;
      running++;
      nr.state = 'running';
      nr.startedAt = Date.now();
      nr.attempts = (nr.attempts ?? 0) + 1;
      if (n.kind === 'task') this.tickets.submit(run.id, nr, () => this.startTask(run, n, nr));
      else if (n.kind === 'compare') void this.startCompare(run, n, nr);
    }
    const states = Object.values(run.nodes).map((x) => x.state);
    if (states.includes('running')) run.state = 'running';
    else if (states.includes('waiting')) run.state = 'waiting';
    else if (states.every((s) => TERMINAL.has(s))) {
      const failed = run.workflow.find((n) => run.nodes[n.id].state === 'failed');
      const bad = states.some((s) => BAD.has(s));
      run.state = bad ? 'failed' : 'done';
      if (bad) run.error = failed ? `「${failed.title || failed.id}」${run.nodes[failed.id].error ? `：${run.nodes[failed.id].error}` : tr('失败')}` : tr('有节点没有完成');
      run.finishedAt = Date.now();
    }
    this.save(run);
  }

  private ctx(run: OrchRun) { return { input: run.input, nodes: run.nodes }; }
  private header(run: OrchRun, n: OrchNode) { return tr("[编排 {name} · {title}]\n\n", { name: run.name, title: n.title || n.id }); }

  private async startTask(run: OrchRun, n: OrchTaskNode, nr: NodeRun) {
    // every await below can outlive a cancel / retry: re-check, and undo what was just created
    const current = () => this.alive(run) && run.nodes[n.id] === nr && nr.state === 'running';
    try {
      let cwd = run.cwd;
      let wt: OrchWorktree | undefined;
      if (n.workspace === 'worktree') {
        wt = await this.makeWorktree(run, n.id, n.agent, nr.attempts ?? 1);
        (nr.worktrees ??= []).push(wt);
        this.save(run);
        cwd = wt.path;
        if (!current()) return;
      }
      const prompt = this.header(run, n) + renderPrompt(n.prompt, this.ctx(run), n.compactInputs === true ? receipt => { nr.brief=receipt; } : undefined);
      const s = await this.d.open({ agent: n.agent, cwd, model: n.model, permissionMode: n.permissionMode ?? (n.untilDone ? 'acceptEdits' : undefined), title: `${run.name} · ${n.title}` });
      nr.sessionIds.push(s.sessionId);
      this.save(run);
      if (wt) await this.d.tag(s.sessionId, run.cwd).catch(() => {});
      const abandon = async () => { await this.d.close(s.sessionId).catch(() => {}); };
      if (!current()) return abandon();
      const finish = (f: Finish) => void this.finishTask(run, n, nr, f, wt);
      if (n.untilDone && this.d.goals) {
        const goals = this.d.goals;
        const objective = await this.d.expand(prompt);
        if (!current()) return abandon();
        const g = await goals.create({ objective, cwd, agent: n.agent === 'claude' ? undefined : n.agent, permissionMode: n.permissionMode ?? 'acceptEdits', model: n.model, sessionId: s.sessionId });
        if (!current()) { await goals.remove(g.id).catch(() => {}); return abandon(); }
        nr.goalId = g.id;
        const unwatch = this.watchSession(s.sessionId, (f) => end(f), false);
        const end = (f: Finish) => { this.goalWatch.delete(g.id); unwatch(); finish(f); };
        this.tickets.watch(nr, unwatch);
        this.goalWatch.set(g.id, (cur) => {
          if (!cur) end({ ok: false, error: tr('目标被删除了') });
          else if (cur.status === 'complete') end({ ok: true, output: stripStatus(cur.lastResult ?? ''), costUsd: cur.costUsd });
          else if (cur.status === 'paused') end({ ok: false, output: stripStatus(cur.lastResult ?? ''), costUsd: cur.costUsd, error: tr('目标被暂停了') });
          else if (cur.status === 'blocked' || cur.status === 'max_turns') end({ ok: false, output: stripStatus(cur.lastResult ?? ''), costUsd: cur.costUsd, error: cur.status === 'blocked' ? tr('目标卡住：{summary}', { summary: cur.evidence.filter((e) => e.kind === 'blocked' || e.kind === 'error').pop()?.summary ?? tr('需要人工介入') }) : tr('目标达到轮数 / token 上限') });
        });
        await goals.start(g.id,true);
        return;
      }
      this.tickets.watch(nr, this.watchSession(s.sessionId, finish, true, () => {
        // a provider / agent hot swap restarts the process: a turn that was in flight is gone
        if (!current()) return;
        nr.note = tr('对话被热切换（供应商 / Agent），这一轮可能中断了：需要在对话里继续，回复结束后节点才会完成');
        this.save(run);
      }));
      const sent = await this.d.send(s.sessionId, prompt, () => !current());
      if (!sent && !current()) await abandon();
    } catch (e: any) {
      if (current()) void this.finishTask(run, n, nr, { ok: false, error: e?.message ?? String(e) }, nr.worktrees?.[nr.worktrees.length - 1]);
    }
  }

  private async finishTask(run: OrchRun, n: OrchTaskNode, nr: NodeRun, f: Finish, wt?: OrchWorktree) {
    if (!this.alive(run) || run.nodes[n.id] !== nr || nr.state !== 'running') return;
    this.tickets.finish(nr);
    nr.output = f.output;
    nr.costUsd = (nr.costUsd ?? 0) + (f.costUsd ?? 0);
    nr.note = undefined; // e.g. a hot-swap hint: the turn finished after all
    if (!(f.ok && wt)) return this.settleTask(run, n, nr, f);
    // a worktree task's changes flow back into the base branch so downstream nodes see them; the merge
    // guard is held until the node has settled, so a cancel can't land between merge and cleanup
    this.merging.set(run.id, (this.merging.get(run.id) ?? 0) + 1);
    try {
      try {
        await this.d.git.commitAll(wt.path, `orchestra(${run.name}): ${n.title} by ${n.agent}`);
        const res = await this.mergeBack(run, wt, `orchestra(${run.name}): ${n.title}`);
        if (!res.ok) { nr.mergePending = true; f = { ...f, ok: false, error: mergeFailText(wt.branch, res.error) }; }
      } catch (e: any) {
        f = { ...f, ok: false, error: tr('提交 worktree 失败（worktree 已保留）：{message}', { message: e?.message ?? e }) };
      }
      if (f.ok) {
        const sid = nr.sessionIds[nr.sessionIds.length - 1];
        if (sid) await this.d.close(sid).catch(() => {});
        const root = (await this.d.git.root(run.cwd)) ?? run.cwd;
        const r = await this.drop(root, run.baseBranch!, wt, {});
        if (r.kept.length) nr.note = tr('保留了：{map}', { map: r.kept.map((k) => `${k.path ?? k.branch}（${k.reason}）`).join('；') });
      }
      if (run.nodes[n.id] === nr && nr.state === 'running') { nr.state = f.ok ? 'done' : 'failed'; if (!f.ok) nr.error = f.error ?? tr('失败'); nr.finishedAt = Date.now(); }
    } finally {
      this.merging.set(run.id, (this.merging.get(run.id) ?? 1) - 1);
    }
    this.tick(run);
  }

  private settleTask(run: OrchRun, n: OrchTaskNode, nr: NodeRun, f: Finish) {
    if (run.nodes[n.id] !== nr || nr.state !== 'running') return;
    nr.state = f.ok ? 'done' : f.cancelled ? 'cancelled' : 'failed';
    if (!f.ok) nr.error = f.error ?? tr('失败');
    nr.finishedAt = Date.now();
    this.tick(run);
  }

  /** Reuse is conservative. The branch, the worktree and its exact tree must
   * still be the candidate that produced the recorded answer on this base. */
  private async reusable(run: OrchRun, nr: NodeRun, c: CompareCandidate, root:string, baseHead:string) {
    const wt=c.worktree;
    if (c.state !== 'done' || !wt || !c.head || !run.baseBranch || !nr.baseHead || nr.baseHead !== baseHead) return false;
    if (c.sessionId && isBusy(this.d.sessionState(c.sessionId))) return false;
    try {
      const info=await this.d.git.inspect(root,wt.path,wt.branch,run.baseBranch);
      return info.exists && info.linked && !info.dirty && info.branchExists && info.tip===c.head &&
        await this.d.git.currentBranch(wt.path)===wt.branch && await this.d.git.head(wt.path)===c.head;
    } catch { return false; }
  }

  private async startCompare(run: OrchRun, n: OrchCompareNode, nr: NodeRun) {
    const current = () => this.alive(run) && run.nodes[n.id] === nr && nr.state === 'running';
    try {
      const root=await this.d.git.root(run.cwd);
      if (!root || !run.baseBranch || await this.d.git.currentBranch(run.cwd)!==run.baseBranch)
        throw new Error(tr('工作目录已切换分支，切回原分支再继续'));
      const head=await this.d.git.head(root);
      const candidates=await Promise.all(n.agents.map(async (agent):Promise<CompareCandidate>=>{
        const c=nr.candidates?.find(x=>x.agent===agent);
        if (c && await this.reusable(run,nr,c,root,head)) return c;
        return {agent,state:'running'};
      }));
      if (!current()) return;
      nr.candidates=candidates;
      nr.baseHead=head;
      nr.worktrees=candidates.flatMap(c=>c.worktree?[c.worktree]:[]);
      const activePaths=new Set(nr.worktrees.map(w=>w.path));
      nr.retained=nr.retained?.filter(w=>!activePaths.has(w.path));
      const prompt=this.header(run,n)+renderPrompt(n.prompt,this.ctx(run));
      const pending=candidates.filter(c=>c.state==='running');
      if (!pending.length) return this.candidateDone(run,n,nr,root);
      for (const c of pending) this.tickets.submit(run.id,c,async()=>{
        const valid=()=>current() && c.state==='running';
        const finish=async (f:Finish)=>{
          if (!valid()) return;
          this.tickets.finish(c);
          c.output=f.output;
          c.costUsd=f.costUsd;
          try {
            if (f.ok && c.worktree) {
              await this.d.git.commitAll(c.worktree.path,`orchestra(${run.name}): ${n.title} by ${c.agent}`);
              if (!valid()) return;
              c.head=await this.d.git.head(c.worktree.path);
              const st=await this.d.git.diffStat(root,run.baseBranch!,c.worktree.branch);
              if (!valid()) return;
              c.diffStat=st.stat;
              c.files=st.files;
              c.state='done';
            } else {
              c.state='failed';
              c.error=f.error ?? tr('失败');
            }
          } catch(e:any) {
            if (!valid()) return;
            c.state='failed';
            c.error=tr('提交 / 对比 worktree 失败：{message}',{message:e?.message ?? e});
          }
          this.candidateDone(run,n,nr,root);
        };
        try {
          if (!valid()) return this.tickets.finish(c);
          c.worktree=await this.makeWorktree(run,n.id,c.agent,nr.attempts??1);
          nr.worktrees!.push(c.worktree);
          this.save(run);
          if (!valid()) return;
          const s=await this.d.open({agent:c.agent,cwd:c.worktree.path,permissionMode:n.permissionMode??'acceptEdits',title:`${run.name} · ${n.title} · ${c.agent}`});
          c.sessionId=s.sessionId;
          nr.sessionIds.push(s.sessionId);
          this.save(run);
          await this.d.tag(s.sessionId,run.cwd).catch(()=>{});
          if (!valid()) return this.d.close(s.sessionId).catch(()=>{});
          this.tickets.watch(c,this.watchSession(s.sessionId,f=>void finish(f)));
          const sent=await this.d.send(s.sessionId,prompt,()=>!valid());
          if (!sent && !valid()) await this.d.close(s.sessionId).catch(()=>{});
        } catch(e:any) { await finish({ok:false,error:e?.message??String(e)}); }
      });
      this.save(run);
    } catch (e:any) {
      if (!current()) return;
      nr.state='failed';
      nr.finishedAt=Date.now();
      nr.error=e?.message??String(e);
      this.tick(run);
    }
  }

  private candidateDone(run:OrchRun,n:OrchCompareNode,nr:NodeRun,root:string) {
    const cands=nr.candidates??[];
    if (run.nodes[n.id]!==nr || !this.alive(run) || nr.state!=='running') return;
    nr.costUsd=cands.reduce((a,c)=>a+(c.costUsd??0),0);
    if (cands.some(c=>c.state==='running')) { this.save(run); return; }
    if (!cands.some(c=>c.state==='done')) {
      nr.state='failed';
      nr.error=tr('所有候选都失败了');
      nr.finishedAt=Date.now();
    } else {
      nr.state='waiting';
      this.d.notify?.(run,n.id,'compare');
      if (n.judge) {
        const j=nr.judge={agent:n.judge,state:'running'} as NonNullable<NodeRun['judge']>;
        this.tickets.submit(run.id,j,()=>this.startJudge(run,n,nr,root));
      }
    }
    this.tick(run);
  }

  private stopJudge(nr:NodeRun) {
    const j=nr.judge;
    if(j?.state!=='running')return;
    j.state='failed';
    j.error=tr('本轮已中断，未完成验收');
    this.tickets.withdraw(undefined,j.sessionId ? this.d.stop(j.sessionId).catch(()=>{}) : undefined,j);
  }

  private async startJudge(run: OrchRun, n: OrchCompareNode, nr: NodeRun, root: string) {
    const cands = (nr.candidates ?? []).filter((c) => c.state === 'done');
    const j = nr.judge!;
    const current = () => this.alive(run) && run.nodes[n.id] === nr && nr.judge === j && nr.state === 'waiting' && j.state === 'running';
    this.save(run);
    const parts: string[] = [];
    for (const c of cands) {
      const diff = await this.d.git.diff(root, run.baseBranch!, c.worktree!.branch).catch(() => '');
      parts.push(tr("## 候选 {agent}\n\n### 回复\n{output}\n\n### diff --stat\n{diffStat}\n\n### diff\n```diff\n{diff}{v}\n```", { agent: c.agent, output: (c.output ?? '').slice(0, JUDGE_REPLY_LIMIT), diffStat: c.diffStat ?? '', diff: diff.slice(0, JUDGE_DIFF_LIMIT), v: diff.length > JUDGE_DIFF_LIMIT ? tr("\n…（已截断）") : '' }));
    }
    const prompt = tr("{header}你是裁判。下面是 {candsCount} 个 agent 对同一个任务的实现（各自在独立的 worktree 里做的）。比较正确性、完整度、改动范围和代码质量，给出推荐理由。不要修改任何文件。\n最后一行只写：WINNER: <agent>（从 {map} 里选一个）\n\n# 任务\n{renderPrompt}\n\n{parts}", { header: this.header(run, n), candsCount: cands.length, map: cands.map((c) => c.agent).join(' / '), renderPrompt: renderPrompt(n.prompt, this.ctx(run)), parts: parts.join('\n\n') });
    const settle = (f: Finish) => {
      this.tickets.finish(j);
      if (!current()) return;
      j.state = f.ok ? 'done' : 'failed';
      j.output = f.output;
      j.error = f.ok ? undefined : f.error;
      j.recommended = f.output ? parseWinner(f.output, cands.map((c) => c.agent)) : undefined;
      nr.costUsd = (nr.costUsd ?? 0) + (f.costUsd ?? 0);
      this.save(run);
    };
    try {
      if (!current()) return;
      const s = await this.d.open({ agent: j.agent, cwd: run.cwd, permissionMode: 'default', title: tr('{name} · {title} · 裁判', { name: run.name, title: n.title }) });
      j.sessionId = s.sessionId;
      nr.sessionIds.push(s.sessionId);
      this.save(run);
      if (!current()) { await this.d.close(s.sessionId).catch(() => {}); return; }
      this.tickets.watch(j,this.watchSession(s.sessionId, settle));
      const sent = await this.d.send(s.sessionId, prompt, () => !current());
      if (!sent && !current()) await this.d.close(s.sessionId).catch(() => {});
    } catch (e: any) {
      settle({ ok: false, error: e?.message ?? String(e) });
    }
  }

  /**
   * Watch a session by id. `resultEnds`: the first `result` ends it (plain tasks); either way a session
   * error or close fails it. Returns the unsubscribe.
   */
  private watchSession(sessionId: string, cb: (f: Finish) => void, resultEnds = true, onSwapped?: () => void): () => void {
    let lastText = '';
    let settled = false;
    let off = () => {};
    const end = (f: Finish) => { if (settled || this.stopping) return; settled = true; off(); cb(f); };
    off = this.d.watch(sessionId, {
      message: (m: any) => {
        if (m?.type === 'assistant') {
          const t = (m.message?.content ?? []).filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('');
          if (t.trim()) lastText = t;
        } else if (m?.type === 'result' && resultEnds) {
          const out = typeof m.result === 'string' && m.result.trim() ? m.result : lastText;
          const outcome = turnStop(m);
          end({ ok:outcome === 'done', cancelled:outcome === 'cancelled', output:out, costUsd:m.total_cost_usd,
            error:outcome === 'done' ? undefined : outcome === 'failed' && out ? out.slice(0,300) : stopMessage(outcome) });
        }
      },
      state: (st, err) => {
        if (st === 'error') end({ ok: false, output: lastText, error: (err ?? tr('对话出错')).split('\n')[0] });
        else if (st === 'closed') end({ ok: false, output: lastText, error: tr('对话已关闭') });
      },
      swapped: () => { if (!settled) onSwapped?.(); },
    });
    if (settled) off();
    return () => { settled = true; off(); };
  }

  /** Broadcast + write `<runId>.json` (writes of one run are chained; last state wins). */
  private save(run: OrchRun) {
    if (this.runs.get(run.id) !== run) return;
    this.emit('changed', run);
    void this.write(run);
  }

  private write(run: OrchRun, checkpoint?: string): Promise<void> {
    const prev = this.writes.get(run.id) ?? Promise.resolve();
    const next = prev.then(async () => {
      if (this.runs.get(run.id) !== run) return;
      const file = path.join(this.d.dir, `${run.id}.json`);
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.mkdir(this.d.dir, { recursive: true });
      try {
        await fs.writeFile(tmp, checkpoint ?? JSON.stringify(run, null, 1), { mode: 0o600, flush: !!checkpoint });
        await fs.rename(tmp, file);
      } catch (error) {
        await fs.rm(tmp,{force:true}).catch(()=>{});
        throw error;
      }
    });
    // The queue itself must recover from a transient error. A required barrier
    // rejects its caller so the host cannot start an unrecorded side effect.
    const settled=next.catch((e) => { if(!checkpoint) console.error('orchestra: write failed', e); });
    this.writes.set(run.id, settled);
    void settled.then(()=>{if(this.writes.get(run.id)===settled)this.writes.delete(run.id);});
    return checkpoint ? next : settled;
  }

  /** For tests / shutdown: wait until every queued write is on disk. */
  async flush() { await Promise.all(this.writes.values()); await this.history.flush(); }

  /**
   * Server shutdown: call before the pool closes its sessions. Otherwise every `closed` would fail its
   * node, tick() would start the next ready ones (new processes, `git worktree add`) mid-exit, and the
   * run would read 会话已关闭 instead of the resumable restart error init() writes on the next boot.
   */
  async shutdown() {
    this.stopping = true;
    this.tickets.withdraw();
    await this.host.shutdown();
    await this.flush();
  }

  /** Which agents the node set needs (for the UI's availability hint). */
  static agentsOf(nodes: OrchNode[]) { return [...new Set(nodes.flatMap(nodeAgents))]; }
}
