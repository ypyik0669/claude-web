import { tr } from '@/i18n';

export const COVER_KEY = 'ui.projectCovers';
export const LIST_KEY = 'ui.projectList';

export const COVERS = [
  ['aurora', 'light', 'bottom-left'],
  ['none', 'light', 'top-left'],
  ['ember', 'dark', 'top-right'],
  ['glacier', 'light', 'bottom-left'],
  ['dusk', 'dark', 'top-left'],
  ['verdant', 'light', 'top-right'],
] as const;

export function coverName(index: number): string {
  return [tr('晨曦'), tr('白瓷'), tr('熔岩'), tr('冰川'), tr('暮色'), tr('苔原')][index];
}

/** Oldest first. New projects are prepended in the sidebar, so decorating by display position
 * would swap every existing cover and visitor on each addition or drag. */
export function coverSlots(projects: readonly { id: string; addedAt: number }[]) {
  return new Map([...projects].sort((a, b) => a.addedAt - b.addedAt || a.id.localeCompare(b.id)).map((p, i) => [p.id, i]));
}

export function coverIndex(saved: unknown, id: string, order: number): number {
  const value = saved && typeof saved === 'object' ? (saved as Record<string, unknown>)[id] : null;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < COVERS.length
    ? value : Math.max(order, 0) % COVERS.length;
}

export function setCover(saved: unknown, id: string, value: number | null) {
  const next: Record<string, unknown> = saved && typeof saved === 'object' ? { ...saved } : {};
  if (value == null) delete next[id];
  else next[id] = value;
  return next;
}
