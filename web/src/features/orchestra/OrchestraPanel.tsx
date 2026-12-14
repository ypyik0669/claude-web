import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ws } from '@/ws/client';
import { useStore } from '@/store';
import { ago, basename, clsx } from '@/util';
import { Icon } from '@/ui/icons';
import { dlg } from '@/ui/dialog';
import type { HostBranch, HostInput, OrchRun, Workflow, WorkflowTemplate } from '@shared';
import { WorkflowEditor, type WorkflowDraft } from './WorkflowEditor';
import { RunView, RUN_L } from './RunView';
import { canReplaceEditor, useOrch } from './state';
import { Orphans } from './Orphans';
import { EMPTY } from '@/ui/terms';
import { EmptyState } from '@/ui/EmptyState';
import './orchestra.css';
import { tr } from '@/i18n';
import { Select } from '@/ui/Select';

const HostForm = lazy(() => import('./HostForm'));
const SwarmPlan = lazy(() => import('../swarm/SwarmPlan'));

type View = { kind: 'none' } | {kind:'host';cwd:string;seed:string;reference?:string;team?:HostBranch[];draft?:HostInput;key:number} | { kind: 'edit'; draft: WorkflowDraft; key: number } | { kind: 'run'; runId: string };

/** Ask for the run input, start it, return the run (or null when cancelled / failed). */
export async function startWorkflow(w: Workflow): Promise<OrchRun | null> {
  const usesInput = w.nodes.some((n) => n.kind !== 'approval' && n.prompt.includes('{{input}}'));
  const input = usesInput ? await dlg.prompt(tr('运行「{name}」', { name: w.name }), '', { message: tr('这段文字会填进提示词里的 {{input}}。'), multiline: true, placeholder: tr('要做的事 / bug 描述 / 需求…'), okLabel: tr('开始') }) : ((await dlg.confirm(tr('运行「{name}」？', { name: w.name }), { okLabel: tr('开始') })) ? '' : null);
  if (input === null) return null;
  try { return await ws.request<OrchRun>({ kind: 'orchestra.run.start', workflowId: w.id, input }); } catch (e: any) { await dlg.alert(tr('没能启动'), { message: e.message }); return null; }
}

/**
 * Orchestration panel: workflows + run history on the left; the form editor (with a live graph preview)
 * or a run view (execution graph, approvals, compare) on the right. Stacks vertically when narrow. `page`: on the
 * automation page, whose header 新建 (`newSignal`, its last click) is the one way to start a workflow there; in the
 * right panel it is the list's +. Templates are the list's 模板… (review 7 M13: one 新建 entry, not three).
 */
export function OrchestraPanel({ newSignal = 0, page = false }: { newSignal?: number; page?: boolean }) {
  const workflows = useOrch((s) => s.workflows);
  const runs = useOrch((s) => s.runs);
  const templates = useOrch((s) => s.templates);
  const intent = useOrch((s) => s.intent);
  const workspaces = useStore((s) => s.workspaces);
  const activeCwd = useStore((s) => (s.activeId ? s.open[s.activeId]?.cwd : undefined));
  const [view, setView] = useState<View>({ kind: 'none' });
  const [sketch, setSketch] = useState(false);
  const [browsing, browse] = useState(false);
  useEffect(() => browse(false), [view]);
  const [hint, setHint] = useState(false);
  const defaultCwd = activeCwd ?? workspaces[0]?.path ?? '';

  const newDraft = (t?: WorkflowTemplate): WorkflowDraft => ({ name: t?.name ?? tr('新编排'), description: t?.description, cwd: defaultCwd, nodes: t ? structuredClone(t.nodes) : [] });
  const replace = async (next: View) => {
    if (await canReplaceEditor(page)) setView(next);
  };
  const edit = (draft: WorkflowDraft) => replace({ kind:'edit', draft, key:Date.now() });
  const run = async (w: Workflow, justSaved = false) => {
    if (!justSaved && !await canReplaceEditor(page)) return;
    const r = await startWorkflow(w);
    if (!r) return;
    useOrch.setState(s => ({ full:{ ...s.full, [r.id]:r } }));
    setView({ kind:'run', runId:r.id });
  };

  useEffect(() => { void useOrch.getState().loadAll(true).catch(() => {}); }, []);
  const appliedNew = useRef(newSignal);
  useEffect(() => { if (newSignal && newSignal !== appliedNew.current) { appliedNew.current = newSignal; edit(newDraft()); } }, [newSignal]);
  useEffect(() => {
    if (!intent || page !== intent.page || useOrch.getState().intent !== intent) return;
    useOrch.setState({ intent:null });
    if (intent.mode === 'new') {
      // reviewPlan asked before dismissing the sketch, so this transition is already confirmed.
      if (intent.draft) setView({ kind:'edit', draft:intent.draft, key:intent.at });
      else void edit(newDraft());
    } else if (intent.mode === 'host') setView({kind:'host',cwd:intent.cwd,seed:intent.seed,reference:intent.reference,team:intent.team,key:intent.at});
    else if (intent.mode === 'open') void replace({ kind:'run', runId:intent.runId });
    else { browse(true); setHint(true); }
  }, [intent, page]);

  return (
    <div className="orch-frame">
    <div className="orch" data-view={view.kind} data-browsing={browsing || undefined}>
      {sketch && <Suspense fallback={null}><SwarmPlan seed="" cwd={defaultCwd} close={() => setSketch(false)}
        native={async ({objective,team})=>{
          if (!await canReplaceEditor(page)) return;
          setSketch(false);
          setView({kind:'host',cwd:defaultCwd,seed:objective,team,key:Date.now()});
        }}
        review={async draft => {
          if (!await canReplaceEditor(page)) return;
          setSketch(false);
          setView({ kind:'edit', draft, key:Date.now() });
        }}/></Suspense>}
      {view.kind !== 'none' && <button type="button" className="orch-browse" aria-expanded={browsing} onClick={() => browse(!browsing)}>
        <Icon name="orchestra" size={15}/>{tr('工作流')}<span>{workflows.length}</span>
        {tr('运行记录')}<span>{runs.length}</span>
        <Icon name="chevronDown" size={14}/>
      </button>}
      <div className="orch-side">
        <button type="button" className="orch-launch" aria-current={view.kind==='host'||undefined} onClick={() => void replace({kind:'host',cwd:defaultCwd,seed:'',key:Date.now()})}>
          <Icon name="sparkle" size={16}/><span>{tr('自主任务')}</span><Icon name="plus" size={14}/>
        </button>
        <div className="orch-side-h">
          <b>{tr('工作流')}</b>
          <span className="grow" />
          <button type="button" className="icon-btn xs" aria-label={tr('绘制分工图')} title={tr('绘制分工图')} onClick={() => setSketch(true)}>
            <Icon name="orchestra" size={14}/>
          </button>
          <Select className="field tpl" value="" onValueChange={(value) => { const t = templates.find((x) => x.id === String(value)); if (t) edit(newDraft(t)); }} title={tr('从内置模板新建')} aria-label={tr('模板')} options={[{ value: '', label: tr('模板…') }, ...templates.map((t) => ({ value: t.id, label: t.name }))]} />
          {!page && <button className="icon-btn xs" title={tr('新建工作流')} aria-label={tr('新建工作流')} onClick={() => edit(newDraft())}><Icon name="plus" size={13} /></button>}
        </div>
        {hint && <div className="orch-hint">{tr('选一个工作流，点')} <Icon name="play" size={11} /> {tr('运行')}</div>}
        <div className="orch-list">
          {workflows.map((w) => (
            <div key={w.id} className={clsx('orch-row', view.kind === 'edit' && view.draft.id === w.id && 'sel')} onClick={() => edit(structuredClone(w))}>
              <div className="grow">
                <div className="t">{w.name}</div>
                <div className="s">{tr('{nodesCount} 个节点 · {basename}', { nodesCount: w.nodes.length, basename: basename(w.cwd) })}</div>
              </div>
              <button className="icon-btn xs" title={tr('运行')} aria-label={tr('运行 {name}', { name: w.name })} onClick={(e) => { e.stopPropagation(); setHint(false); void run(w); }}><Icon name="play" size={12} /></button>
              <button className="icon-btn xs" title={tr('删除')} aria-label={tr('删除 {name}', { name: w.name })} onClick={async (e) => { e.stopPropagation(); if (await dlg.confirm(tr('删除工作流「{name}」？', { name: w.name }), { message: tr('运行记录保留。'), danger: true, okLabel: tr('删除') })) { await ws.request({ kind: 'orchestra.workflows.remove', id: w.id }).catch(() => {}); if (view.kind === 'edit' && view.draft.id === w.id) setView({ kind: 'none' }); } }}><Icon name="trash" size={12} /></button>
            </div>
          ))}
          {!workflows.length && <EmptyState e={EMPTY.workflows} className="orch-empty sm" />}
        </div>
        <div className="orch-side-h"><b>{tr('运行记录')}</b><span className="grow" /><span className="muted">{runs.length}</span></div>
        <div className="orch-list runs">
          {runs.map((r) => (
            <div key={r.id} className={clsx('orch-row', view.kind === 'run' && view.runId === r.id && 'sel')} onClick={() => void replace({ kind:'run', runId:r.id })}>
              <span className={clsx('dot', r.state === 'running' ? 'running' : r.state === 'waiting' ? 'waiting' : r.state === 'failed' ? 'error' : r.state === 'done' ? 'idle' : '')} />
              <div className="grow">
                <div className="t">{r.name}</div>
                <div className="s">{r.paused?tr('已暂停'):RUN_L[r.state]} · {r.done}/{r.total} · {ago(r.startedAt)}</div>
              </div>
              {r.waiting > 0 && <span className="badge run">{tr('{waiting} 等你', { waiting: r.waiting })}</span>}
            </div>
          ))}
          {!runs.length && <EmptyState e={EMPTY.orchestraRuns} className="orch-empty sm" />}
        </div>
        <Orphans />
      </div>
      <div className="orch-main">
        {view.kind === 'none' && <EmptyState e={EMPTY.workflowOpen} className="orch-empty" />}
        {view.kind === 'host' && <Suspense fallback={<div className="orch-idle">{tr('加载中…')}</div>}>
          <HostForm key={view.key} draft={view.draft} cwd={view.cwd} seed={view.seed} reference={view.reference} team={view.team} page={page} close={() => void replace({kind:'none'})}
            started={runId=>setView(old=>old===view?{kind:'run',runId}:old)}/>
        </Suspense>}
        {view.kind === 'edit' && <WorkflowEditor page={page} key={view.key} initial={view.draft} onSaved={w => {
          useOrch.setState(s => ({ workflows:[w, ...s.workflows.filter(x => x.id !== w.id)] }));
          setView(v => v.kind === 'edit' && v.key === view.key ? { ...v, draft:w } : v);
        }} onRun={w => void run(w, true)} onCancel={() => void replace({ kind:'none' })}/>}
        {view.kind === 'run' && <RunView key={view.runId} runId={view.runId}
          onReuse={draft=>void replace({kind:'host',draft,seed:draft.objective,cwd:draft.cwd,key:Date.now()})} onClose={() => setView({ kind: 'none' })} />}
      </div>
    </div>
    </div>
  );
}
