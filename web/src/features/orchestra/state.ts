// Client-side orchestration state, kept out of the main store: workflows, run summaries, full runs
// (from `orchestra.changed`), and what's waiting for a human (Mission Control reads that).
import { useMemo } from 'react';
import { mergeHostUpdate, runSummary } from '@shared';
import { create } from 'zustand';
import { ws } from '@/ws/client';
import { desktop } from '@/desktop';
import { useStore } from '@/store';
import { showPanel } from '@/features/workbench/right-panel';
import { openAutomation } from '@/features/automation/state';
import type { ClientRequest, HostBranch, OrchRun, OrchRunSummary, ServerEvent, Workflow, WorkflowTemplate } from '@shared';
import { tr } from '@/i18n';
import { dlg } from '@/ui/dialog';
import type { WorkflowDraft } from './WorkflowEditor';

export interface OrchWaiting { runId: string; runName: string; nodeId: string; title: string; kind: 'approval' | 'compare'; preview?: boolean; since?: number }
/** What the command palette asked the panel to show. */
export type OrchIntent = { page:boolean; at:number } & ({ mode:'new' | 'run'; draft?:WorkflowDraft } | { mode:'open'; runId:string } | { mode:'host'; cwd:string; seed:string; reference?:string; team?:HostBranch[] });

// The automation page and the dock stay mounted simultaneously. A plan belongs only
// to the editor it opens. Check before dismissing the sketch so Cancel preserves both.
const dirty = new Set<boolean>();
export function trackEditor(page:boolean, changed:boolean) {
  if (changed) dirty.add(page);
  else dirty.delete(page);
  return () => { dirty.delete(page); };
}
export async function canReplaceEditor(page:boolean) {
  return !dirty.has(page) || await dlg.confirm(tr('放弃没保存的改动？'), {
    message:tr('当前工作流尚未保存。继续会替换编辑器里的内容。'),
    danger:true, focusCancel:true, okLabel:tr('放弃'),
  });
}

export async function reviewPlan(draft:WorkflowDraft):Promise<boolean> {
  const page = useStore.getState().mobile;
  if (!await canReplaceEditor(page) || page !== useStore.getState().mobile) return false;
  return useOrch.getState().ask('new', undefined, draft);
}

export async function startHostTask(cwd:string,seed:string,reference?:string,team?:HostBranch[]) {
  const page=reference!==undefined || useStore.getState().mobile;
  if (!await canReplaceEditor(page) || page!==(reference!==undefined||useStore.getState().mobile)) return false;
  if (!(page?openAutomation('orchestra'):showPanel('orchestra'))) return false;
  useOrch.setState({intent:{mode:'host',page,cwd,seed,reference,team,at:Date.now()}});
  return true;
}

interface OrchState {
  workflows: Workflow[];
  templates: WorkflowTemplate[];
  runs: OrchRunSummary[];
  full: Record<string, OrchRun>;
  intent: OrchIntent | null;
  loadAll(templates?: boolean): Promise<void>;
  loadRun(id: string): Promise<OrchRun | null>;
  ask(i: Exclude<OrchIntent['mode'], 'host'>, runId?: string, draft?: WorkflowDraft): boolean;
}

export const summarize = runSummary;
const views = new Map<string, number>();
const recovering = new Map<string, symbol>();
// Track only active requests. A late response must neither resurrect a removed
// task nor hide a task first observed after this list request left the browser.
let listVersion=0, appliedVersion=0;
const listing=new Set<Set<string>>();
const fetching=new Set<{id:string;stale:boolean}>();
// A late reply must not override a fresh subscription after close or reconnect.
// A gap can race an in-flight snapshot. Coalesce and allow one follow-up fetch,
// never poll a disconnected or permanently stale peer.
function refill(id:string, retry=true) {
  if (recovering.has(id) || !views.has(id)) return;
  const generation=Symbol();
  recovering.set(id,generation);
  void useOrch.getState().loadRun(id).then(response => {
    if(recovering.get(id)!==generation)return;
    recovering.delete(id);
    const {runs,full}=useOrch.getState();
    const received=full[id]?.host?.revision;
    if(retry && response && received != null && (runs.find(s=>s.id===id)?.revision ?? 0)>received) refill(id,false);
  });
}

/** A phone page and a workbench tab can show the same run at the same time. */
export function watchRun(id:string) {
  const n=views.get(id)??0;
  views.set(id,n+1);
  const run=useOrch.getState().full[id];
  if(!n && (!run || run.host))refill(id);
  let closed=false;
  return ()=>{
    if(closed)return;
    closed=true;
    const left=(views.get(id)??1)-1;
    if (left) { views.set(id,left);return; }
    views.delete(id);
    recovering.delete(id);
    const current=useOrch.getState().full[id];
    if (!current || current.host) {
      void ws.request({kind:'orchestra.run.get',runId:id,watch:false}).catch(()=>{});
      if(current?.host)useOrch.setState(s=>{const full={...s.full};delete full[id];return {full};});
    }
  };
}
function updated(list:OrchRunSummary[],item:OrchRunSummary) {
  const index=list.findIndex(s=>s.id===item.id);
  if(index<0)return [item,...list];
  if((list[index].revision??-1)>(item.revision??-1))return list;
  const next=list.slice();
  next[index]=item;
  return next;
}

/** Nodes waiting for a human across every known run (approval / compare pick). */
export function waitingOf(full: Record<string, OrchRun>,list:OrchRunSummary[]=[]): OrchWaiting[] {
  const out: OrchWaiting[] = [];
  const indexed = new Set<string>();
  for (const item of list) if (item.revision!=null) {
    indexed.add(item.id);
    const g=item.attention;
    if(g)out.push({runId:item.id,runName:item.name,nodeId:g.id,title:g.title,kind:'approval',preview:true,since:g.at});
  }
  for (const r of Object.values(full)) {
    if(indexed.has(r.id))continue;
    if (r.state !== 'waiting' && r.state !== 'running') continue;
    for (const n of r.workflow) {
      const nr = r.nodes[n.id];
      if (nr?.state !== 'waiting' || n.kind === 'task') continue;
      if (n.kind === 'host' && (n.role !== 'gate' || !r.host?.gate)) continue;
      out.push({ runId: r.id, runName: r.name, nodeId: n.id, title: n.title || n.id, kind: n.kind==='host'?'approval':n.kind, ...(n.kind==='host'?{preview:true}:{}), since: nr.startedAt });
    }
  }
  return out.sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
}

export function useWaiting() {
  const full=useOrch(s=>s.full);
  const list=useOrch(s=>s.runs);
  return useMemo(()=>waitingOf(full,list),[full,list]);
}

export const useOrch = create<OrchState>((set, get) => ({
  workflows: [],
  templates: [],
  runs: [],
  full: {},
  intent: null,
  async loadAll(templates=false) {
    // templates resolve agents against `agents.list`, whose version probes can take seconds on a cold
    // start — don't hold the workflow / run lists back for them
    if (templates) void ws.request<WorkflowTemplate[]>({ kind: 'orchestra.templates' }).then((templates) => set({ templates })).catch(() => {});
    const sequence=++listVersion;
    const changed=new Set<string>();
    listing.add(changed);
    let workflows: Workflow[], runs: OrchRunSummary[];
    try {
      [workflows, runs] = await Promise.all([
      ws.request<Workflow[]>({ kind: 'orchestra.workflows.list' }),
      ws.request<OrchRunSummary[]>({ kind: 'orchestra.runs.list' }),
      ]);
    } finally {listing.delete(changed);}
    if(sequence<appliedVersion)return;
    appliedVersion=sequence;
    set(s=>{
      const byId=new Map(s.runs.map(r=>[r.id,r]));
      const offered=new Set(runs.map(r=>r.id));
      const added=s.runs.filter(r=>changed.has(r.id)&&!offered.has(r.id));
      const kept=runs.flatMap(r=>{
        const local=byId.get(r.id);
        if(changed.has(r.id)&&!local)return [];
        return [local && ((local.revision??-1)>(r.revision??-1) || changed.has(r.id)&&r.revision==null)?local:r];
      });
      return {workflows,runs:[...added,...kept]};
    });
    // Only legacy workflows need full replies to populate the approvals lane.
    await Promise.all(get().runs.filter(r => r.revision==null && (r.state==='running' || r.state==='waiting')).map(r=>get().loadRun(r.id)));
  },
  async loadRun(id) {
    const watch=views.has(id), generation=recovering.get(id);
    const ticket={id,stale:false};
    fetching.add(ticket);
    let run:OrchRun|null;
    try {
      run = await ws.request<OrchRun>({ kind: 'orchestra.run.get', runId: id, watch:watch||undefined }).catch(() => null);
    } finally {fetching.delete(ticket);}
    if(ticket.stale)return null;
    if (run && (!watch || generation===recovering.get(id))) set((s) => {
      if (run.host && (s.full[id]?.host?.revision ?? -1) > run.host.revision) return s;
      if (run.host && watch && !views.has(id))return s;
      return { full: { ...s.full, [id]: run }, ...(run.host?{runs:updated(s.runs,summarize(run))}:{}) };
    });
    return run;
  },
  ask(mode, runId, draft) {
    // a desktop: the right panel's 编排, to the front whatever state it is in (not a tab yet, hidden by Ctrl+J,
    // minimized, behind another tab) — a toggle would close it when it is already open. A phone: the automation
    // page's 编排 tab — a whole screen, where the right panel is only a bottom drawer (redesign phase 7)
    const page = useStore.getState().mobile;
    const shown = page ? openAutomation('orchestra') : showPanel('orchestra');
    if (!shown) return false;
    set({ intent: mode === 'open' ? { page, mode, runId: runId!, at:Date.now() } : { page, mode, at:Date.now(), draft } });
    return true;
  },
}));

/** Requests in flight, by key (`<runId>` for run-wide actions): buttons are disabled while theirs runs. */
export const useOrchBusy = create<{ keys: Record<string, true> }>(() => ({ keys: {} }));

/** Send an orchestra request under `key` (ignored if one is already in flight); toast errors / `ok`. */
export async function orchAct<T = unknown>(key: string, req: ClientRequest, ok?: string): Promise<T | null> {
  if (useOrchBusy.getState().keys[key]) return null;
  useOrchBusy.setState((s) => ({ keys: { ...s.keys, [key]: true } }));
  try {
    const v = await ws.request<T>(req);
    if (ok) useStore.getState().toast(ok, true);
    return v;
  } catch (e: any) {
    useStore.getState().toast(e.message);
    return null;
  } finally {
    useOrchBusy.setState((s) => { const keys = { ...s.keys }; delete keys[key]; return { keys }; });
  }
}

let installed = false;
/** Subscribe once (App mount): keep runs fresh and notify when a node starts waiting for a human. */
export function installOrchestra() {
  if (installed) return;
  installed = true;
  const refresh = () => void useOrch.getState().loadAll().catch(() => {});
  // ui-smoke (spec D3): put a run into the store and open it — no engine needed. Same idea as window.__cwBackground.
  (window as unknown as { __cwOrch?: unknown }).__cwOrch = {
    inject: (run: OrchRun) => useOrch.setState((s) => ({ full: { ...s.full, [run.id]: run } })),
    open: (runId: string) => useOrch.getState().ask('open', runId),
  };
  ws.on((e: ServerEvent) => {
    if (e.kind==='hello') { appliedVersion=++listVersion;for(const t of fetching)t.stale=true;recovering.clear(); for(const id of views.keys())refill(id);refresh();return; }
    if (e.kind==='orchestra.workflows.changed') { refresh();return; }
    if (e.kind!=='orchestra.changed' && e.kind!=='orchestra.host.update')return;
    const sum=e.kind==='orchestra.changed'?summarize(e.run):e.summary;
    const id=sum.id;
    for(const seen of listing)seen.add(id);
    if(e.removed){
      for(const query of fetching)if(query.id===id)query.stale=true;
      recovering.delete(id);
      useOrch.setState(s=>{const full={...s.full};delete full[id];return {full,runs:s.runs.filter(r=>r.id!==id)};});
      return;
    }
    const store=useOrch.getState();
    const prev=store.full[id],row=store.runs.find(r=>r.id===id);
    if (sum.revision!=null && Math.max(prev?.host?.revision??-1,row?.revision??-1)>sum.revision)return;
    const run=e.kind==='orchestra.changed'?e.run:mergeHostUpdate(prev,e);
    const retain=run && (!run.host || views.has(id));
    useOrch.setState(s=>({
      full:retain?{...s.full,[id]:run}:s.full,
      runs:updated(s.runs,sum),
    }));
    if(!run && views.has(id) && (prev?.host?.revision??-1)!==sum.revision)refill(id);
    for(const w of waitingOf(run?{[id]:run}:{},[sum])){
      if (prev?.nodes[w.nodeId]?.state === 'waiting' || row?.attention?.id===w.nodeId)continue;
      const body = w.kind === 'approval' ? tr('等你审批：{title}', { title: w.title }) : tr('候选都跑完了，选一个合并：{title}', { title: w.title });
      useStore.getState().toast(tr('编排「{runName}」{body}', { runName: w.runName, body }), true);
      if (desktop && !document.hasFocus()) desktop.notify(tr('编排「{runName}」', { runName: w.runName }), body);
    }
  });
  refresh();
}
