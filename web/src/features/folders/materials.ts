import type { ProjectFile, Workspace } from '@shared';
import { tr } from '@/i18n';
import { ws } from '@/ws/client';
import { dlg } from '@/ui/dialog';
import { useStore } from '@/store';
import { uploadTo } from '@/features/cloud/logic';
import { conflicts } from './folder-utils';
import { noteMaterials } from './material-count';

export interface Materials { dir: string; files: ProjectFile[] }
export const sharingNote = () => tr('这个项目里的对话都能读这些文件（单个文件上限 20 MB）。');
export async function listMaterials(id: string): Promise<Materials> {
  const result = await ws.request<Materials>({ kind: 'projects.files.list', workspaceId: id });
  noteMaterials(id, result.files, result.dir);
  return result;
}

const inFlight = new Set<string>();
export async function addMaterials(w: Workspace, incoming: File[], dragged: boolean, stillOpen = () => true) {
  const id = w.id;
  if (inFlight.has(id) || !incoming.length) return;
  inFlight.add(id);
  let newest: string | undefined;
  try {
    if (incoming.some(f => f.size > 20 * 1024 * 1024)) throw new Error(tr('文件太大（上限 20 MB）'));
    const current = await listMaterials(id);
    const duplicates = conflicts(incoming.map(f => f.name), current.files.map(f => f.name));
    if (!stillOpen()) return;
    if (duplicates.length || dragged) {
      const accepted = await dlg.confirm(duplicates.length ? tr('替换同名资料？') : tr('添加到「{name}」的项目资料？', { name: w.name }), {
        danger: !!duplicates.length, focusCancel: !!duplicates.length,
        message: sharingNote(), items: duplicates.length ? duplicates : incoming.map(f => f.name),
        okLabel: duplicates.length ? tr('替换') : tr('添加'),
      });
      if (!accepted) return;
    }
    try {
      for (const f of incoming) {
        if (!stillOpen()) break;
        await uploadTo(`api/project-files?workspaceId=${encodeURIComponent(id)}&name=${encodeURIComponent(f.name)}`, f);
        newest = f.name;
      }
    } catch (e) { useStore.getState().toast((e as Error).message); }
    if (newest) return { newest, materials: await listMaterials(id) };
  } finally { inFlight.delete(id); }
}
