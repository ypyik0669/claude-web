import { z } from 'zod';
import { turnStop, stopMessage, finalStatus } from '../harness/outcome.js';
import { ExecutionSlots, type Release } from '../harness/slots.js';
import { missingEvidence } from './evidence.js';
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import type { MetaStore } from '../meta/store.js';
import type { RunnerPool } from '../runtime/pool.js';
import type { Goal, GoalEvidence, GoalStep } from '../protocol.js';
import { tr } from '../i18n/index.js';

type GoalLease = { controller: AbortController; release?: Release; sent: boolean; objective?: string; spec?: string };
const goalOptions = z.strictObject({
  objective: z.string().trim().min(1), spec: z.string().optional(), cwd: z.string().min(1),
  maxTurns: z.int().positive().optional(), tokenBudget: z.int().positive().nullable().optional(),
  agent: z.string().optional(), permissionMode: z.string().optional(), model: z.string().optional(),
});
const badOptions = () => new Error(tr('请填写目标和项目。轮数和 Token 预算须为正整数，预算可留空。'));
const usedUp = (g: Goal) => g.tokenBudget != null && g.tokensUsed >= g.tokenBudget;
function limit(g: Goal): string | undefined {
  if (usedUp(g)) return tr('达到 token 预算 {tokenBudget}', { tokenBudget: g.tokenBudget! });
  if (g.turnsExecuted >= g.maxTurns) return tr('达到最大轮数 {maxTurns}', { maxTurns: g.maxTurns });
}
const CONTINUE_DELAY_MS = 1500;
const TEST_CMD = /\b(vitest|jest|pytest|mocha|go test|cargo test|npm test|pnpm test|yarn test|dotnet test|mvn test|gradle test|phpunit|rspec|ctest|make test)\b/i;
const NO_PROGRESS_LIMIT = 3;

export const GOAL_PROTOCOL = tr("你在执行一个「目标」。规则：\n- 持续推进，直到目标完整达成。每轮结束时我会让你继续。\n- 目标**完全达成并验证**后，最后一行写：GOAL_STATUS: complete\n- 如果没有人类输入就无法继续（缺权限、缺信息、需要决策），最后一行写：GOAL_STATUS: blocked — <原因>\n- 其它情况最后一行写：GOAL_STATUS: continue，并简述下一步。\n- 每次改动都要留下证据：跑测试 / 构建 / 命令验证，把结果说清楚。");

/**
 * Web-level goals: an objective + living spec bound to a session, auto-continued until the model reports
 * `GOAL_STATUS: complete` (or blocks / runs out of budget). Evidence (files, commands, tests, commits) and
 * steps (TodoWrite) are harvested from the session stream. Works with any agent driver.
 */
export class GoalService extends EventEmitter {
  readonly slots = new ExecutionSlots(() => Number(this.meta.settings?.()['orchestra.maxParallel']) || 3);
  private leases = new Map<string, GoalLease>();
  private timers = new Map<string, NodeJS.Timeout>();
  private lastTexts = new Map<string, string[]>();
  private turnTools = new Map<string, number>();
  constructor(private meta: MetaStore, private pool: RunnerPool) {
    super();
    pool.on('message', (sid: string, m: any) => this.onMessage(sid, m));
    pool.on('state', (sid: string, state: string, err?: string) => this.onState(sid, state, err));
  }

  list(): Goal[] { return this.meta.goals(); }
  get(id: string) { return this.meta.goals().find((g) => g.id === id); }
  private goalOfSession(sid: string) { return this.meta.goals().find((g) => g.sessionId === sid && g.status === 'active'); }

  private release(id:string) {
    this.clearTimer(id);
    const l=this.leases.get(id);
    this.leases.delete(id);
    l?.controller.abort();
    l?.release?.();
    this.lastTexts.delete(id);
    this.turnTools.delete(id);
  }

  async recover() {
    for(const g of this.list()) if(g.status==='active') {
      g.status='paused';
      this.addEvidence(g,{kind:'note',summary:tr('服务重启后暂停，检查上次结果再继续')});
      await this.save(g);
    }
  }

  private async save(g: Goal) { if(g.status!=='active')this.release(g.id); g.updatedAt = Date.now(); await this.meta.setGoal(g); this.emit('changed'); }

  async create(p: { objective: string; spec?: string; cwd: string; maxTurns?: number; tokenBudget?: number | null; agent?: string; permissionMode?: string; model?: string; sessionId?: string }): Promise<Goal> {
    if (!goalOptions.extend({ sessionId: z.string().optional() }).safeParse(p).success) throw badOptions();
    const g: Goal = { id: randomBytes(5).toString('hex'), objective: p.objective.trim(), spec: p.spec ?? '', cwd: p.cwd, status: 'draft', turnsExecuted: 0, maxTurns: p.maxTurns ?? 50, tokensUsed: 0, tokenBudget: p.tokenBudget ?? null, createdAt: Date.now(), updatedAt: Date.now(), steps: [], evidence: [], agent: p.agent || undefined, permissionMode: p.permissionMode, model: p.model, sessionId: p.sessionId };
    await this.save(g);
    return g;
  }

  async update(id: string, patch: Partial<Pick<Goal, 'objective' | 'spec' | 'maxTurns' | 'tokenBudget' | 'cwd' | 'agent' | 'permissionMode' | 'model'>>) {
    const g = this.get(id);
    if (!g) throw new Error(tr('目标不存在'));
    // The wire format is untyped. Never let an update rewrite the run's
    // identity, session binding, evidence, usage or lifecycle.
    const parsed = goalOptions.partial().safeParse(patch);
    if (!parsed.success) throw badOptions();
    Object.assign(g, parsed.data);
    await this.save(g);
    return g;
  }

  async remove(id: string) {
    this.release(id);
    await this.meta.removeGoal(id);
    this.emit('changed');
  }

  async note(id: string, text: string) { const g = this.get(id); if (!g) throw new Error(tr('目标不存在')); this.addEvidence(g, { kind: 'note', summary: text }); await this.save(g); }

  /** Start (or resume) the goal: open its session if needed and send the objective. */
  async start(id: string, nested=false): Promise<Goal> {
    const g = this.get(id);
    if (!g) throw new Error(tr('目标不存在'));
    if(this.leases.has(id))return g;
    const reason = limit(g);
    if (reason) throw new Error(reason);
    if (g.sessionId && this.list().some(other => other.id !== id && other.status === 'active' && other.sessionId === g.sessionId))
      throw new Error(tr('这个对话已有目标在运行'));
    const l: GoalLease = { controller: new AbortController(), sent: false };
    this.leases.set(id,l);
    if(!nested){
      // An untilDone node already owns the only permit at a limit of one.
      // A queued goal remains cancellable and never starts a CLI while it waits.
      let queued=false;
      this.slots.enqueue('goal:'+id,l.controller.signal,release=>{
        l.release=release;
        if(queued) void this.launch(g).catch(()=>{});
      });
      if(!l.release) {
        queued=true;
        g.status='active';
        this.addEvidence(g,{kind:'note',summary:tr('正在等待执行名额')});
        await this.save(g);
        return g;
      }
    }
    return this.launch(g);
  }

  private async launch(g:Goal) {
    const id=g.id;
    const lease=this.leases.get(id);
    if(!lease)return g;
    try {
    let r = g.sessionId ? this.pool.get(g.sessionId) : undefined;
    if (!r) {
      r = this.pool.open({ sessionId: g.sessionId, cwd: g.cwd, agent: (g.agent as any) || undefined, permissionMode: (g.permissionMode as any) ?? 'default', model: g.model || undefined });
      g.sessionId = r.sessionId;
    }
    const fresh = g.status === 'draft' || g.turnsExecuted === 0;
    g.status = 'active';
    g.startedAt = g.startedAt ?? Date.now();
    // Assignment of slots may have taken time. Read the spec at send time.
    this.lastTexts.set(g.id, []);
    this.addEvidence(g, { kind: 'note', summary: fresh ? tr('目标已启动') : tr('继续推进') });
    await this.save(g);
    if(this.leases.get(id)===lease)this.sendWhenReady(r, g.id);
    return g;
    } catch(e) {
      if(this.leases.get(id)===lease) {
        g.status='blocked';
        this.addEvidence(g,{kind:'error',summary:tr('对话没能启动')});
        await this.save(g);
      }
      throw e;
    }
  }

  async pause(id: string) { const g = this.get(id); if (!g) throw new Error(tr('目标不存在')); this.clearTimer(id); if (g.status === 'active') { g.status = 'paused'; this.addEvidence(g, { kind: 'note', summary: tr('已暂停') }); await this.save(g); } return g; }
  async resume(id: string) { const g = this.get(id); if (!g) throw new Error(tr('目标不存在')); if (g.status === 'max_turns' && !usedUp(g) && g.turnsExecuted >= g.maxTurns) g.turnsExecuted = 0; return this.start(id); }
  async complete(id: string) { const g = this.get(id); if (!g) throw new Error(tr('目标不存在')); this.clearTimer(id); g.status = 'complete'; g.completedAt = Date.now(); this.addEvidence(g, { kind: 'note', summary: tr('手动标记完成') }); await this.save(g); return g; }

  private continuePrompt(g: Goal) {
    return tr('目标继续（第 {turnsExecuted}/{maxTurns} 轮）：继续推进「{objective}」。检查还缺什么、验证已做的部分，然后干活。完成时最后一行写 GOAL_STATUS: complete；卡住写 GOAL_STATUS: blocked — 原因；否则 GOAL_STATUS: continue。', { turnsExecuted: g.turnsExecuted + 1, maxTurns: g.maxTurns, objective: g.objective.slice(0, 200) });
  }

  private sendWhenReady(r: any, goalId: string) {
    const lease=this.leases.get(goalId);
    if(!lease)return;
    const tryOnce = (n: number) => {
      const g=this.get(goalId);
      if (this.leases.get(goalId)!==lease || g?.status!=='active') return;
      if((r.state==='starting'||r.state==='running'||r.state==='waiting') && n<200) {
        this.timers.set(goalId,setTimeout(()=>tryOnce(n+1),250));return;
      }
      if (r.state!=='idle') {
        g.status='blocked';this.addEvidence(g,{kind:'blocked',summary:tr('对话没能启动')});void this.save(g);return;
      }
      const reason = limit(g);
      if (reason) {
        g.status = 'max_turns';
        this.addEvidence(g, { kind: 'note', summary: reason });
        void this.save(g);
        return;
      }
      // A new lease or updated acceptance criteria must be sent in full once.
      // Subsequent rounds use the short continuation.
      const text = lease.objective === g.objective && lease.spec === g.spec ? this.continuePrompt(g)
        : tr("{GOAL_PROTOCOL}\n\n# 目标\n{objective}{v}", { GOAL_PROTOCOL, objective: g.objective, v: g.spec ? tr("\n\n# 规格 / 验收标准\n{spec}", { spec: g.spec }) : '' });
      lease.objective = g.objective;
      lease.spec = g.spec;
      this.turnTools.set(goalId, 0);
      lease.sent=true;
      try { r.send(text); } catch { this.onState(g.sessionId!, 'error'); }
    };
    tryOnce(0);
  }

  private clearTimer(id: string) { const t = this.timers.get(id); if (t) clearTimeout(t); this.timers.delete(id); }

  private addEvidence(g: Goal, e: Omit<GoalEvidence, 'at'>) {
    g.evidence.push({ at: Date.now(), ...e });
    if (g.evidence.length > 400) g.evidence.splice(0, g.evidence.length - 400);
  }

  // ---- harvest the session stream ----
  private onMessage(sid: string, m: any) {
    const g = this.goalOfSession(sid);
    const lease=g && this.leases.get(g.id);
    if (!g || !lease?.sent) return;
    let dirty = false;
    if (m.type === 'assistant') {
      for (const c of m.message?.content ?? []) {
        if (c.type !== 'tool_use') continue;
        this.turnTools.set(g.id, (this.turnTools.get(g.id) ?? 0) + 1);
        const inp: any = c.input ?? {};
        if (c.name === 'TodoWrite' && Array.isArray(inp.todos)) { g.steps = inp.todos.map((t: any, i: number): GoalStep => ({ id: `s${i}`, text: t.content, status: t.status })); dirty = true; }
        else if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(c.name) && inp.file_path) { this.addEvidence(g, { kind: 'file', summary: `${c.name} ${inp.file_path}`, ref: inp.file_path }); dirty = true; }
        else if (c.name === 'Bash' && inp.command) {
          const cmd = String(inp.command);
          const kind = /git\s+commit/.test(cmd) ? 'commit' : TEST_CMD.test(cmd) ? 'test' : 'command';
          this.addEvidence(g, { kind, summary: cmd.slice(0, 200), ref: c.id });
          dirty = true;
        }
      }
    } else if (m.type === 'user') {
      for (const c of m.message?.content ?? []) {
        if (c.type !== 'tool_result') continue;
        const ev = g.evidence.find((e) => e.ref === c.tool_use_id && (e.kind === 'test' || e.kind === 'command' || e.kind === 'commit'));
        if (ev) { ev.ok = !c.is_error; dirty = true; }
      }
    } else if (m.type === 'result') {
      lease.sent=false;
      g.turnsExecuted++;
      const u = m.usage;
      const counts = [u?.input_tokens, u?.output_tokens, u?.cache_read_input_tokens ?? 0, u?.cache_creation_input_tokens ?? 0];
      const counted = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
      g.tokensUsed += counts.filter(counted).reduce((sum, n) => sum + n, 0);
      g.costUsd = (g.costUsd ?? 0) + (m.total_cost_usd ?? 0);
      const text = String(m.result ?? '');
      g.lastResult = text.slice(-2000);
      const status = lease.objective === g.objective && lease.spec === g.spec ? finalStatus(text) : undefined;
      const reason = limit(g);
      const stop=turnStop(m);
      const missing=status?.state==='complete' ? missingEvidence(g) : undefined;
      if (stop!=='done') { g.status = 'blocked'; this.addEvidence(g, { kind: 'error', summary: stop==='failed' && text ? text.slice(0,300) : stopMessage(stop) }); }
      else if(missing) {
        g.status='blocked';
        this.addEvidence(g,{kind:'blocked',summary:tr('缺少最近改动后通过的验证记录，需核对「{cmd}」',{cmd:missing})});
      }
      else if (status?.state === 'complete') { g.status = 'complete'; g.completedAt = Date.now(); this.addEvidence(g, { kind: 'note', summary: tr('模型报告：目标完成'), ok: true }); }
      else if (status?.state === 'blocked') { g.status = 'blocked'; this.addEvidence(g, { kind: 'blocked', summary: status.note || tr('模型报告：需要人工介入') }); }
      else {
        // progress guard: identical replies with no tool use → stuck
        const arr = this.lastTexts.get(g.id) ?? [];
        const tools = this.turnTools.get(g.id) ?? 0;
        arr.push(tools === 0 ? text.trim().slice(0, 400) : '');
        if (arr.length > NO_PROGRESS_LIMIT) arr.shift();
        this.lastTexts.set(g.id, arr);
        const stuck = arr.length >= NO_PROGRESS_LIMIT && arr.every((t) => t && t === arr[0]);
        if (stuck) { g.status = 'blocked'; this.addEvidence(g, { kind: 'blocked', summary: tr('连续几轮没有工具调用且回复相同，判定卡住') }); }
        else if (reason) { g.status = 'max_turns'; this.addEvidence(g, { kind: 'note', summary: reason }); }
        else if (g.tokenBudget && !counts.every(counted)) {
          g.status = 'blocked';
          this.addEvidence(g, { kind: 'blocked', summary: tr('未收到完整用量，已暂停自动继续。请核对 Token 预算。') });
        }
        else {
          this.clearTimer(g.id);
          this.timers.set(g.id, setTimeout(() => { const cur = this.get(g.id); const r = cur?.sessionId ? this.pool.get(cur.sessionId) : undefined; if (cur?.status === 'active' && this.leases.get(g.id)===lease && r) { this.sendWhenReady(r, cur.id); } }, CONTINUE_DELAY_MS));
        }
      }
      dirty = true;
    }
    if (dirty) void this.save(g);
  }

  private onState(sid: string, state: string, err?: string) {
    const g = this.goalOfSession(sid);
    if (!g) return;
    if (state === 'error' || state === 'closed') { g.status = 'blocked'; this.addEvidence(g, { kind: 'error', summary: (err ?? tr('对话出错')).split('\n')[0] }); void this.save(g); }
  }
}
