import { create } from 'zustand';
import { ws } from '@/ws/client';
import type { ProjectFile } from '@shared';

// The sidebar only needs a count and the three newest names. Share one bounded queue,
// never request file contents and let a completed upload win over an older listing.
interface PocketFiles { count: number; dir: string; latest: ProjectFile[] }
const counts = create<{ values: Map<string, PocketFiles> }>(() => ({ values: new Map() }));
export const usePocketFiles = (id?: string) => counts(s => id ? s.values.get(id) : undefined);
export function noteMaterials(id: string, files: ProjectFile[], dir: string) {
  const latest = [...files].sort((a, b) => b.mtime - a.mtime).slice(0, 3);
  const prev = counts.getState().values.get(id);
  if (prev && prev.count === files.length && prev.dir === dir && latest.every((file, i) =>
    prev.latest[i]?.name === file.name && prev.latest[i].mtime === file.mtime && prev.latest[i].size === file.size)) return;
  counts.setState(s => ({ values: new Map(s.values).set(id, { count: files.length, latest, dir }) }));
}

const waiting = new Set<string>();
const running = new Set<string>();
function pump() {
  if (running.size >= 2 || !waiting.size) return;
  const id = waiting.values().next().value!;
  waiting.delete(id);
  running.add(id);
  void ws.request<{ files: ProjectFile[]; dir: string }>({ kind: 'projects.files.list', workspaceId: id })
    .then(r => { if (!counts.getState().values.has(id)) noteMaterials(id, r.files, r.dir); })
    .catch(() => { /* Older servers simply show the conversation count. */ })
    .finally(() => { running.delete(id); pump(); });
}
export function requestCount(id: string) {
  if (running.has(id) || counts.getState().values.has(id)) return;
  waiting.add(id);
  pump();
  return () => { waiting.delete(id); };
}
