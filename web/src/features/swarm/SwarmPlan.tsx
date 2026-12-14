import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { AgentKind } from '@shared';
import { tr } from '@/i18n';
import { useStore } from '@/store';
import { Icon } from '@/ui/icons';
import { Select } from '@/ui/Select';
import { SwitchChip } from '@/ui/Switch';
import { trapTab } from '@/ui/focus-trap';
import { imeComposing } from '@/ui/ime';
import { anchoredMenuOpen } from '@/ui/menus';
import { dlg, useDialogStore } from '@/ui/dialog';
import { agentLabel } from '../orchestra/labels';
import type { WorkflowDraft } from '../orchestra/WorkflowEditor';
import { nativePlan, planDraft, type Assignment } from './plan';
import './plan.css';

const starter = () => [tr('梳理现状和约束'), tr('比较可行方案'), tr('找出风险和验证方法')];

function Wires({ count, join }: { count: number; join?: boolean }) {
  return <svg className="sp-wires" width="100%" height="100%" viewBox={`0 0 100 ${count * 100}`} preserveAspectRatio="none" aria-hidden>
    {Array.from({ length:count }, (_, i) => {
      const y = i * 100 + 50;
      const center = count * 50;
      const from = join ? y : center, to = join ? center : y;
      return <path key={i} stroke={`var(--agent-${i + 1})`} strokeWidth="1.5" fill="none"
        d={`M0 ${from} C55 ${from} 45 ${to} 100 ${to}`} vectorEffect="non-scaling-stroke" />;
    })}
  </svg>;
}

/** A local sketch. Review hands off a draft, without saving anything or dispatching an agent. */
export default function SwarmPlan({ cwd, seed, review, native, close }: {
  native: (draft: NonNullable<ReturnType<typeof nativePlan>>) => void;
  cwd: string; seed: string; review: (draft: WorkflowDraft) => void; close: () => void;
}) {
  const agents = useStore(s => s.agents);
  const installed = agents.filter(a => a.installed && a.enabled).map(a => a.kind);
  const initial = installed.find(k => k === 'claude') ?? installed[0] ?? 'claude';
  const [goal, setGoal] = useState(seed);
  const [jobs, setJobs] = useState<Assignment[]>(() => starter().map((text, key) => ({ key, text, agent:initial })));
  const [direct, setDirect] = useState(false);
  const [compare, setCompare] = useState(false);
  const [gate, setGate] = useState(true);
  const [compact, setCompact] = useState(true);
  const [lead, setLead] = useState<AgentKind>(initial);
  const next = useRef(jobs.length);
  const dirty = useRef(false);
  const dialog = useRef<HTMLElement>(null);
  const covered = useDialogStore(s => !!s.queue.length);
  const choices = [...new Set([...installed, lead, ...jobs.map(t => t.agent)])].map(a => ({ value:a, label:agentLabel(a) }));
  const draft = direct ? null : planDraft(cwd, goal, jobs, gate, lead, compact);
  const host = direct ? nativePlan(goal,jobs,compare) : null;
  const limit = direct && compare ? 5 : 6;
  const oversized = direct && (goal.trim().length>8000 || jobs.some(t=>t.text.trim().length>640));
  const setJob = (key: number, patch: Partial<Assignment>) => {
    dirty.current = true;
    setJobs(old => old.map(t => t.key === key ? { ...t, ...patch } : t));
  };
  useEffect(() => {
    const trigger = document.activeElement;
    const box = dialog.current!;
    if (matchMedia('(pointer: fine)').matches) box.querySelector('textarea')?.focus({ preventScroll:true });
    else box.focus();
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected && document.activeElement === document.body) trigger.focus({ preventScroll:true }); };
  }, []);
  const discard = async () => {
    if (!dirty.current || await dlg.confirm(tr('放弃这张分工图？'), { danger:true, focusCancel:true, okLabel:tr('放弃') })) close();
  };
  const focusJob = (key: number) => requestAnimationFrame(() => dialog.current?.querySelector<HTMLInputElement>('[data-job="' + key + '"]')?.focus());
  const title = tr('绘制分工图');
  return createPortal(<div className="modal-bg sp-backdrop"
    onMouseDown={e => { if (e.target === e.currentTarget && !covered && !anchoredMenuOpen()) void discard(); }}
    onKeyDown={e => {
      if (e.defaultPrevented || imeComposing(e.nativeEvent) || covered || anchoredMenuOpen()) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void discard(); }
      else trapTab(e, dialog.current);
    }}>
    <section className="sp-plan" ref={dialog} inert={covered} role="dialog" tabIndex={-1} aria-label={title} aria-modal="true">
      <header>
        <Icon name="orchestra" size={18} />
        <strong>{title}</strong>
        <small>{tr('{n} 个分支', { n:jobs.length })}</small>
        <div className="sp-target" role="group" aria-label={tr('运行方式')}>
          <button type="button" aria-pressed={!direct} onClick={()=>setDirect(false)}>{tr('工作流')}</button>
          <button type="button" aria-pressed={direct} onClick={()=>setDirect(true)}><Icon name="sparkle" size={13}/>{tr('自主任务')}</button>
        </div>
        <button type="button" className="icon-btn" aria-label={tr('关闭')} onClick={() => void discard()}><Icon name="close" size={15}/></button>
      </header>
      <div className="sp-board">
        <div className="sp-flow">
          <label className="sp-node sp-seed">
            <b><Icon name="sparkle" size={15}/>{tr('共同目标')}</b>
            <textarea rows={3} value={goal} placeholder={tr('要一起完成什么？')} aria-label={tr('共同目标')}
              onChange={e => { dirty.current = true; setGoal(e.target.value); }}/>
          </label>
          <Wires count={jobs.length}/>
          <div className="sp-jobs">
            {jobs.map(({ key, text, agent }, i) => <div className="sp-node sp-job" key={key} style={{ '--tint':`var(--agent-${i + 1})` } as CSSProperties}>
              <i aria-hidden>{String(i + 1).padStart(2, '0')}</i>
              <input data-job={key} value={text} aria-label={tr('分支 {n}', { n:i + 1 })} placeholder={tr('写下这个分支的任务')}
                onChange={e => setJob(key, { text:e.target.value })}/>
              {direct?<small className="sp-probe"><Icon name="search" size={12}/>{tr('独立只读调查')}</small>:
              <Select className="field" value={agent} options={choices} aria-label={tr('分支 {n} 的代理', { n:i + 1 })}
                onValueChange={a => setJob(key, { agent:a as AgentKind })}/>}
              <button type="button" className="icon-btn" disabled={jobs.length <= 2}
                onClick={() => {
                  dirty.current = true;
                  setJobs(jobs.filter(t => t.key !== key));
                  focusJob((jobs[i + 1] ?? jobs[i - 1]).key);
                }} aria-label={tr('移除分支 {n}', { n:i + 1 })}><Icon name="minus" size={13}/></button>
            </div>)}
          </div>
          <Wires count={jobs.length} join/>
          <div className="sp-node sp-join">
            <b><Icon name="checkCircle" size={16}/>{tr('汇总结果')}</b>
            {direct?<div className="sp-verify">
              <SwitchChip on={compare} disabled={!compare&&jobs.length>=6} onChange={v=>{dirty.current=true;setCompare(v);}}>{tr('交叉核对')}</SwitchChip>
              <small>{compare?tr('加一位角色找分歧和反例，最多保留 5 个调查分支。'):tr('执行模型汇总后，再由单独的一轮复核验收。')}</small>
            </div>:<>
            <Select className="field" aria-label={tr('汇总代理')} value={lead} options={choices}
              onValueChange={a => { dirty.current = true; setLead(a as AgentKind); }}/>
            <SwitchChip on={gate} onChange={v => { dirty.current = true; setGate(v); }}>{tr('汇总前等我确认')}</SwitchChip>
            <SwitchChip on={compact} onChange={v => { dirty.current = true; setCompact(v); }}>{tr('提取分支要点')}</SwitchChip>
            {compact && <small>{tr('长回复只传要点，完整记录留在各分支。')}</small>}
            </>}
          </div>
        </div>
      </div>
      <footer>
        <button type="button" className="btn sm ghost sp-add" disabled={jobs.length >= limit} onClick={() => {
          dirty.current = true;
          const key = next.current++;
          setJobs([...jobs, { key, text:'', agent:lead }]);
          focusJob(key);
        }}><Icon name="plus" size={14}/>{tr('添加分支')}</button>
        <span>{direct&&jobs.length>limit?tr('交叉核对需要留一个位置。请移除一个分支或关闭交叉核对。'):oversized?tr('请将目标缩短到 8,000 字以内，每个分支不超过 640 字。'):
          direct?tr('只带入目标和分工。下一步选择模型与目录，确认后再开始。'):tr('只带入草稿文字。下一步可核对权限和目录，保存后再运行。')}</span>
        <button type="button" className="btn sm primary sp-review" disabled={!host&&!draft} onClick={() => { if(host)native(host);else if(draft)review(draft); }}>
          {direct?tr('核对自主任务'):tr('核对工作流')}<Icon name="arrowRight" size={13}/>
        </button>
      </footer>
    </section>
  </div>, document.body);
}
