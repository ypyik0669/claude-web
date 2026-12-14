import { useEffect, useRef, useState } from 'react';
import type { FsEntry, Workspace } from '@shared';
import { tr } from '@/i18n';
import { dlg } from '@/ui/dialog';
import { Icon } from '@/ui/icons';
import { ws } from '@/ws/client';
import { useStore } from '@/store';
import { joinPath } from '@/features/paths';
import { childPath, sizeLabel } from './folder-utils';

export function Directory({ project, openFile }: { project: Workspace; openFile: (path: string) => void }) {
  const [trail, setTrail] = useState([project.path]);
  const path = trail[trail.length - 1];
  const [state, setState] = useState<{ path: string; files?: FsEntry[]; error?: string }>();
  const [version, reload] = useState(0);
  const [limit, show] = useState(100);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    viewport.current?.scrollTo(0, 0);
    show(100);
    void ws.request<FsEntry[]>({ kind: 'fs.list', path }).then(files => {
      if (live) setState({ path, files });
    }, e => { if (live) setState({ path, error: e.message }); });
    return () => { live = false; };
  }, [path, version]);

  async function create(dir: boolean) {
    const input = await dlg.prompt(dir ? tr('新建文件夹') : tr('新建文件'), '', { message: path, placeholder: dir ? tr('文件夹名称') : tr('文件名') });
    if (!input) return;
    const target = childPath(path, input);
    if (!target) return useStore.getState().toast(tr('请输入单个有效名称，不要包含路径'));
    if (state?.files?.some(f => f.name === input.trim())) return useStore.getState().toast(tr('已存在同名文件'));
    try {
      await ws.request(dir ? { kind: 'fs.mkdir', path: target } : { kind: 'fs.create', path: target });
      if (!viewport.current) return;
      if (dir) setTrail([...trail, target]);
      else openFile(target);
    } catch (e) { useStore.getState().toast((e as Error).message); }
  }
  const files = state?.path === path ? state.files : undefined;
  return <>
    <div className="shelf-tools">
      {trail.length > 1 && <button className="icon-btn" aria-label={tr('上一级')} onClick={() => setTrail(trail.slice(0, -1))}><Icon name="arrowLeft" size={15} /></button>}
      {project.folders?.length > 0 && <select aria-label={tr('源文件夹')} value={trail[0]} onChange={e => setTrail([e.target.value])}>
        {[project.path, ...project.folders].map(root => <option key={root} value={root}>{root}</option>)}
      </select>}
      <span className="shelf-path" title={path}>{path}</span>
      <button className="icon-btn" title={tr('刷新')} aria-label={tr('刷新')} onClick={() => reload(v => v + 1)}><Icon name="refresh" size={14} /></button>
      <button className="btn ghost sm" onClick={() => void create(true)}><Icon name="folder" size={14}/>{tr('新建文件夹')}</button>
      <button className="btn ghost sm" onClick={() => void create(false)}><Icon name="files" size={14}/>{tr('新建文件')}</button>
    </div>
    <div className="shelf-items" ref={viewport}>
      {!files ? <span className="shelf-empty">{state?.path === path && state.error || tr('加载中…')}</span> : <>
        {!files.length && <span className="shelf-empty">{tr('空文件夹')}</span>}
        {files.slice(0, limit).map(f => {
          const target = joinPath(path, f.name);
          return <button key={f.name} title={target} className="shelf-row"
            onClick={() => f.dir ? setTrail([...trail, target]) : openFile(target)}>
            <Icon name={f.dir ? 'folder' : 'read'} size={15} />
            <span>{f.name}</span>
            {f.dir ? <Icon name="chevronRight" size={13} /> : <small>{f.size == null ? '' : sizeLabel(f.size)}</small>}
          </button>;
        })}
        {files.length > limit && <button className="btn ghost sm" onClick={() => show(limit + 100)}>{tr('加载更多')}</button>}
      </>}
    </div>
  </>;
}
