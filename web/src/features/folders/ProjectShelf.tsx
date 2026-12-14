// Project shelf. Reuse project membership, session opening and the project's own 20 MB material store.
// File contents and working directory listings are never fetched to decorate a closed folder.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Workspace } from '@shared';
import { useStore } from '@/store';
import { tr, trAs } from '@/i18n';
import { useDialogStore } from '@/ui/dialog';
import { Icon, type IconName } from '@/ui/icons';
import { trapTab } from '@/ui/focus-trap';
import { imeComposing } from '@/ui/ime';
import { anchoredMenuOpen } from '@/ui/menus';
import { pickFolder } from '@/ui/pick-folder';
import { projectSessions } from '@/features/cloud/logic';
import { openNewConversation } from '@/features/composer/new-conversation';
import { Popover } from '@/features/composer/Popover';
import { openProjectDialog, type ProjectTab } from '@/features/sidebar/project-dialog-open';
import { joinPath, samePath } from '@/features/paths';
import { GlassFolder, hasAddButton, type Sheet } from './GlassFolder';
import { fanPages, sizeLabel, SHELF_PAGE, shelfOrder } from './folder-utils';
import { Directory } from './Directory';
import { COVER_KEY, coverIndex, coverSlots } from './covers';
import './shelf.css';

import { addMaterials, listMaterials as list, sharingNote as note, type Materials } from './materials';
type View = 'chats' | 'directory' | 'files';
type Recent = Sheet & { time: number; icon: IconName };

const warn = (e: unknown) => useStore.getState().toast((e as Error).message);

export default function ProjectShelf({ project, close, leave }: { project?: string; close: () => void; leave: () => void }) {
  const covers = useStore(s => s.settings[COVER_KEY]);
  const workspaces = useStore(s => s.workspaces);
  const sessions = useStore(s => s.sessions);
  const meta = useStore(s => s.sessionMeta);
  const covered = useDialogStore(s => !!s.queue.length);
  const [materials, setMaterials] = useState<Record<string, Materials>>({});
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState(project);
  const [direct, setDirect] = useState(project);
  const [view, setView] = useState<View>(project ? 'directory' : 'chats');
  const [busy, setBusy] = useState<string>();
  const [dropped, setDropped] = useState<{ project: string; id: string }>();
  const [query, search] = useState('');
  const [menu, setMenu] = useState<Workspace>();
  const [limit, show] = useState(SHELF_PAGE);
  const navigation = useRef(0);
  const anchor = useRef<HTMLButtonElement>(null);
  const modal = useRef<HTMLElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const fileProject = useRef<Workspace | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const start = useRef<HTMLInputElement>(null);
  const q = query.toLowerCase().trim();
  const slots = useMemo(() => coverSlots(workspaces), [workspaces]);
  const matches = useMemo(() => q ? workspaces.filter(w =>
    [w.name, w.path, ...(w.folders ?? [])].some(field => field.toLowerCase().includes(q))) :
    shelfOrder(workspaces, direct), [workspaces, q, direct]);
  const shown = matches.slice(0, limit).map(w => ({ w, index: coverIndex(covers, w.id, slots.get(w.id) ?? 0) }));
  const selected = shown.find(({ w }) => w.id === target)?.w;
  const keys = JSON.stringify(shown.map(({ w }) => w.id));
  const loaded = useRef(new Set<string>());

  useEffect(() => {
    const trigger = document.activeElement;
    if (project) modal.current?.querySelector<HTMLElement>('.gf-root[data-open] .gf-hit')?.focus({ preventScroll: true });
    else if (matchMedia('(pointer: fine)').matches) start.current?.focus();
    else modal.current?.focus();
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected && document.activeElement === document.body) trigger.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    if (!covered && document.activeElement === document.body) {
      const box = modal.current;
      (box?.querySelector<HTMLElement>('.gf-root[data-open] .gf-hit') ?? box)?.focus({ preventScroll: true });
    }
  }, [covered]);
  useEffect(() => {
    // Two metadata requests at most, even for a very long sidebar. Ignore late replies after a drop.
    let active = true;
    const ids: string[] = JSON.parse(keys);
    async function worker() {
      while (active && ids.length) {
        const id = ids.shift()!;
        if (loaded.current.has(id)) continue;
        try {
          const r = await list(id);
          if (active && !loaded.current.has(id)) {
            loaded.current.add(id);
            setMaterials(prev => ({ ...prev, [id]: r }));
          }
        } catch { if (active) setFailed(prev => new Set(prev).add(id)); }
      }
    }
    void worker();
    void worker();
    return () => { active = false; };
  }, [keys]);
  useEffect(() => {
    if (!dropped) return;
    const t = setTimeout(() => setDropped(undefined), 1100);
    return () => clearTimeout(t);
  }, [dropped]);
  useEffect(() => {
    if (!target) return;
    board.current?.querySelector('.gf-root[data-open]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [target, keys]);

  const groups = useMemo(() => {
    const ids: string[] = JSON.parse(keys);
    const visible = sessions.filter(s => !meta[s.sessionId]?.botId);
    return new Map(workspaces.filter(w => ids.includes(w.id)).map(w => [w.id, projectSessions(visible, w, meta)]));
  }, [sessions, meta, workspaces, keys]);

  const choose = (id?: string) => { navigation.current++; setTarget(id); };
  const filter = (text: string) => {
    search(text);
    choose();
    setDirect(undefined);
    setMenu(undefined);
    show(SHELF_PAGE);
    board.current?.scrollTo(0, 0);
  };
  const clear = () => { filter(''); start.current?.focus(); };
  const select = (w: Workspace, next?: View) => {
    choose(w.id);
    setView(next ?? (groups.get(w.id)?.length ? 'chats' : materials[w.id]?.files.length ? 'files' : 'directory'));
  };
  const edit = (w: Workspace, tab: ProjectTab = 'settings') => { close(); openProjectDialog(w, tab); };
  const newChat = (w: Workspace) => { leave(); void openNewConversation({ cwd: w.path }).catch(warn); };
  const openFile = (path: string) => { leave(); useStore.getState().openTile({ id: `d${Date.now()}`, kind: 'doc', path }, 'tab'); };
  const addProject = async () => {
    try {
      const path = await pickFolder();
      if (!path || !modal.current) return;
      await useStore.getState().addWorkspace(path);
      const ws = useStore.getState().workspaces;
      const added = ws.find(w => samePath(w.path, path));
      if (added) {
        search('');
        setDirect(added.id);
        select(added, 'directory');
      }
    } catch (e) { warn(e); }
  };
  const pick = (w: Workspace) => {
    fileProject.current = w;
    picker.current?.click();
  };
  const add = async (w: Workspace, incoming: File[], dragged: boolean) => {
    if (busy || !incoming.length) return;
    const id = w.id;
    const startedAt = navigation.current;
    setBusy(id);
    try {
      const result = await addMaterials(w, incoming, dragged, () => !!modal.current);
      if (!result) return;
      loaded.current.add(id);
      setMaterials(prev => ({ ...prev, [id]: result.materials }));
      // Finishing a slow upload must not switch back after the user navigated elsewhere.
      if (navigation.current !== startedAt) return;
      setDropped({ project: id, id: 'f:' + result.newest });
      select(w, 'files');
    } catch (e) { warn(e); }
    finally { setBusy(undefined); }
  };
  const chats = (w: Workspace, n?: number): Recent[] => (groups.get(w.id) ?? []).slice(0, n).map(s => ({
    id: 's:' + s.sessionId, time: s.lastModified, icon: 'chat', name: s.title || tr('新对话'), meta: tr('对话'),
    select: () => { leave(); void useStore.getState().openSession({ sessionId: s.sessionId, cwd: s.cwd }).catch(warn); },
  }));
  const files = (w: Workspace): Recent[] => (materials[w.id]?.files ?? []).map(f => ({
    id: 'f:' + f.name, time: f.mtime, icon: 'read' as const, name: f.name, meta: sizeLabel(f.size),
    select: () => openFile(joinPath(materials[w.id].dir, f.name)),
  })).sort((a, b) => b.time - a.time);
  const actions = (w: Workspace): [IconName, string, () => void][] => [
    ['chat', tr('新对话'), () => newChat(w)],
    ['folder', tr('浏览工作目录'), () => select(w, 'directory')],
    ['attach', tr('添加到项目资料'), () => pick(w)],
    ['config', tr('编辑项目…'), () => edit(w)],
  ];
  const title = trAs('项目文件夹', 'Project folders');
  return createPortal(
    <div className="modal-bg shelf-bg" data-id="project-shelf"
      onMouseDown={e => { if (e.currentTarget === e.target && !menu) close(); }}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); }}
      onKeyDown={e => {
        if (imeComposing(e.nativeEvent) || anchoredMenuOpen() || e.defaultPrevented) return;
        if (e.key !== 'Escape') return trapTab(e, modal.current);
        e.stopPropagation();
        e.preventDefault();
        if (selected) { choose(undefined); board.current?.querySelector<HTMLButtonElement>('.gf-root[data-open] .gf-hit')?.focus(); }
        else if (query) clear();
        else close();
      }}>
      <section className="shelf" role="dialog" inert={covered} tabIndex={-1} aria-modal="true" aria-label={title} ref={modal}>
        <header className="shelf-head">
          <strong>{title}</strong><small>{workspaces.length}</small>
          <label><Icon name="search" size={14} />
            <input ref={start} placeholder={tr('搜索项目或路径')} aria-label={tr('搜索项目或路径')} value={query} onChange={e => filter(e.target.value)} />
            {query && <button className="icon-btn" aria-label={tr('清除')} onClick={clear}><Icon name="close" size={12} /></button>}
          </label>
          <button className="btn sm" onClick={() => void addProject()}><Icon name="plus" size={14} />{tr('添加项目')}</button>
          <button className="icon-btn" onClick={close} aria-label={tr('关闭')}><Icon name="close" size={16} /></button>
          <input ref={picker} type="file" hidden multiple onChange={e => {
            if (fileProject.current && e.target.files?.length) void add(fileProject.current, Array.from(e.target.files), false);
            e.target.value = '';
          }}/>
        </header>
        <div className="shelf-board" ref={board} data-expanded={!!selected || undefined}>
          {shown.map(({ w, index }) => {
            const recent = fanPages(chats(w, 3), files(w).slice(0, 3));
            const count = groups.get(w.id)?.length ?? 0;
            const countLabel = materials[w.id] ?
              tr('{n} 对话 · {m} 资料', { n: count, m: materials[w.id].files.length }) : tr('{n} 个对话', { n: count });
            const more = menu?.id === w.id;
            return <GlassFolder key={w.id} label={w.name} meta={countLabel} index={index}
              open={selected?.id === w.id} onToggle={() => selected?.id === w.id ? choose(undefined) : select(w)}
              sheets={recent} dropped={dropped?.project === w.id ? dropped.id : undefined} busy={!!busy && busy === w.id}
              actionLabel={hasAddButton(index) ? tr('为「{name}」添加项目资料', { name: w.name }) : tr('「{name}」的更多选项', { name: w.name })}
              onDrop={items => void add(w, items, true)}
              menuOpen={more} onAction={button => {
                if (hasAddButton(index)) pick(w);
                else { anchor.current = button; setMenu(more ? undefined : w); }
              }} />;
          })}
          {!matches.length && <div className="shelf-blank">
            <Icon name="folder" size={32} />
            {q ? tr('没有匹配的项目') : tr('添加一个文件夹作为项目')}
            {!q && <button className="btn" onClick={() => void addProject()}>{tr('打开文件夹')}</button>}
          </div>}
          {matches.length > limit && <button className="btn ghost" onClick={() => show(limit + SHELF_PAGE)}>{tr('加载更多')}</button>}
        </div>
        {selected ? <div key={selected.id} className="shelf-detail">
          <div className="shelf-bar">
            <strong title={selected.path}>{selected.name}</strong>
            <nav aria-label={selected.name}>
              {([['chats', tr('对话')], ['directory', tr('工作目录')], ['files', tr('资料')]] as const).map(([id, label]) =>
                <button key={id} aria-pressed={view === id} onClick={() => select(selected, id)}>{label}</button>)}
            </nav>
            <button className="icon-btn" title={tr('编辑项目…')} aria-label={tr('编辑项目…')} onClick={() => edit(selected)}><Icon name="config" size={16} /></button>
            <button className="icon-btn" aria-label={tr('收起')} onClick={() => { choose(undefined); board.current?.querySelector<HTMLButtonElement>('.gf-root[data-open] .gf-hit')?.focus(); }}><Icon name="chevronDown" size={16} /></button>
          </div>
          {view === 'directory' ? <Directory project={selected} openFile={openFile} /> : <>
            <div className="shelf-tools">
              {view === 'chats' ? <>
                <span className="shelf-path" title={selected.path}>{selected.path}</span>
                <button className="btn sm" onClick={() => newChat(selected)}><Icon name="plus" size={13} />{tr('新对话')}</button>
              </> : <>
                <span className="shelf-note">{note()}</span>
                <button className="btn sm ghost" onClick={() => edit(selected, 'files')}>{tr('管理资料')}</button>
                <button className="btn sm" onClick={() => pick(selected)} disabled={!!busy}><Icon name="attach" size={13}/>{tr('添加资料')}</button>
              </>}
            </div>
            {view === 'chats'
              ? <Rows key="chats" items={chats(selected)} empty={tr('这个项目里还没有对话')} />
              : <Rows key="files" items={files(selected)} empty={materials[selected.id] ? tr('还没有资料') : failed.has(selected.id) ? tr('无法读取资料，请重新打开') : tr('加载中…')} />}
          </>}
        </div> : workspaces.length > 0 && <div className="shelf-hint"><Icon name="attach" size={13} />{tr('点封面展开，拖入文件可添加到项目资料')}</div>}
        {menu && <Popover anchor={anchor} label={menu.name} align="right" prefer="down" className="shelf-menu"
          onClose={focus => { setMenu(undefined); if (focus) anchor.current?.focus(); }}>
          {actions(menu).map(([icon, label, fn]) => <button key={icon} type="button" role="menuitem" data-mi
            className="cm-it one" onClick={() => { setMenu(undefined); anchor.current?.focus(); fn(); }}>
            <Icon name={icon} size={15}/><span className="cm-l">{label}</span>
          </button>)}
        </Popover>}
      </section>
    </div>, document.body);
}

function Rows({ items, empty }: { items: Recent[]; empty: string }) {
  const [limit, show] = useState(80);
  return <div className="shelf-items">
    {items.slice(0, limit).map(it =>
      <button key={it.id} className="shelf-row" onClick={it.select} title={it.name}>
        <Icon name={it.icon} size={15} />
        <span>{it.name}</span>
        <small>{it.icon === 'chat' ? new Date(it.time).toLocaleDateString() : it.meta}</small>
      </button>)}
    {!items.length && <span className="shelf-empty">{empty}</span>}
    {items.length > limit && <button className="btn ghost sm" onClick={() => show(limit + 80)}>{tr('加载更多')}</button>}
  </div>;
}
