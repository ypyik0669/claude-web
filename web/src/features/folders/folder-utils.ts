import { joinPath } from '@/features/paths';

/** Only direct children are created. Keep the server's path separator even across OSes. */
export function childPath(parent: string, input: string): string | null {
  const name = input.trim();
  if (!name || name === '.' || name === '..' || /[\\/\0-\x1f]/.test(name)) return null;
  if (/^(?:[a-z]:|\\\\)/i.test(parent) && (/[<>:"|?*]|[. ]$/u.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))) return null;
  return joinPath(parent, name);
}

export const SHELF_PAGE = 12;

/** Show a direct link on the first page, without expanding the entire list or
 * reordering the actual workspaces. Keep this position stable on Load more. */
export function shelfOrder<T extends { id: string }>(items: readonly T[], direct?: string) {
  const at = direct ? items.findIndex(w => w.id === direct) : -1;
  return at < SHELF_PAGE ? items : [items[at], ...items.slice(0, at), ...items.slice(at + 1)];
}

export function sizeLabel(n: number) {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function conflicts(incoming: readonly string[], names: readonly string[]) {
  const key = (name: string) => name.trim().normalize().toLowerCase();
  const existing = new Set(names.map(key));
  const duplicates = new Set<string>();
  for (const name of incoming) {
    if (existing.has(key(name))) duplicates.add(name);
    existing.add(key(name));
  }
  return Array.from(duplicates);
}

/** The front page is the interrupted or busy chat when there is one. Keep one
 * slot for a project file, even if three conversations are more recent. */
export function fanPages<T extends { id: string; time: number }>(chats: T[], files: T[], priority?: string) {
  const recent = [...chats, ...files].sort((a, b) => b.time - a.time);
  const first = priority && chats.find(p => p.id === priority);
  const visible = (first ? [first, ...recent.filter(p => p !== first)] : recent).slice(0, 3);
  if (files.length && !visible.includes(files[0])) visible[2] = files[0];
  return visible;
}
