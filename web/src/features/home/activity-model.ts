import type { ActivitySnapshot, SessionMeta, SessionSummary, Workspace } from '@shared';
import { isWithin } from '@/features/paths';

export type Period = 0 | 7 | 30;
export type Metric = 'tokens' | 'turns';
interface Amount { tokens: number; turns: number }
interface ModelAmount extends Amount { name: string; read: number; input: number }

export function projectSessions(workspace: Workspace, sessions: SessionSummary[], meta: Record<string, SessionMeta>) {
  const ids = new Set<string>();
  for (const s of sessions) {
    const m = meta[s.sessionId];
    if (m?.workspaceId ? m.workspaceId === workspace.id : isWithin(m?.groupCwd || s.cwd, workspace.path)) ids.add(s.sessionId);
  }
  return ids;
}

export function activitySummary(data: ActivitySnapshot, period: Period, ids?: Set<string>) {
  const sessions = new Set<string>();
  const days = new Map<number, Amount>();
  const models = new Map<string, ModelAmount>();
  let turns = 0, input = 0, output = 0, read = 0;
  for (const r of data.rows) {
    if (r.day > data.today || (period && r.day <= data.today - period) || (ids && !ids.has(r.sessionId))) continue;
    sessions.add(r.sessionId);
    const day = days.get(r.day) ?? { turns: 0, tokens: 0 };
    const model = models.get(r.model) ?? { name: r.model, turns: 0, tokens: 0, input: 0, read: 0 };
    turns += r.turns;
    input += r.input;
    output += r.output;
    read += r.read;
    day.tokens += r.input + r.output;
    day.turns += r.turns;
    model.tokens += r.input + r.output;
    model.turns += r.turns;
    model.read += r.read;
    model.input += r.input;
    days.set(r.day, day);
    models.set(r.model, model);
  }
  const ranked = [...models.values()].sort((a, b) => b.turns - a.turns || b.tokens - a.tokens || a.name.localeCompare(b.name));
  return { sessions: sessions.size, days, models: ranked, turns, tokens: input + output, input, output, hit: input ? read / input : null };
}

export type Summary = ReturnType<typeof activitySummary>;

// Based on agy-powertools' native-panels.js Heatmap (MIT, web/public/licenses/agy-powertools.txt). Fixed daily buckets
// for short periods and whole calendar weeks for all time. Ordinals make DST and remote browser time zones immaterial.
export function heatCells(today: number, period: Period, days: Map<number, Amount>, metric: Metric) {
  const weekday = (today + 3) % 7; // 1970-01-01 was Thursday, Monday first
  const start = period ? today - period + 1 : today - 31 * 7 - weekday;
  const cells = Array.from({ length: period || 32 * 7 }, (_, i) => {
    const day = start + i;
    const amount = days.get(day);
    return { day, future: day > today, amount, value: amount?.[metric] ?? 0 };
  });
  const max = Math.max(1, ...cells.map((c) => c.value));
  return cells.map((c) => ({ ...c, level: Math.ceil(c.value / max * 4), height: Math.round(c.value / max * 100) }));
}

/** A short name usually suffices. For namesakes use the shortest distinct path suffix. */
export function projectLabels(projects: Pick<Workspace, 'id' | 'name' | 'path'>[]) {
  const groups = new Map<string, string[][]>();
  const parts = projects.map(({ name, path }) => {
    const segments = path.split(/[\\/]/).filter(Boolean);
    const group = groups.get(name) ?? [];
    group.push(segments);
    groups.set(name, group);
    return segments;
  });
  return projects.map(({ name, id, path }, i) => {
    const group = groups.get(name)!;
    if (group.length === 1) return { value: id, label: name };
    const segments = parts[i];
    for (let n = 1; n <= segments.length; n++) {
      const suffix = segments.slice(-n).join('/');
      if (group.every((s) => s === segments || s.slice(-n).join('/') !== suffix)) {
        return { value: id, label: name, description: (n < segments.length ? '…/' : '') + suffix };
      }
    }
    return { value: id, label: name, description: path };
  });
}

export function timelineStep(key: string, period: Period, current: number | undefined, start: number, end: number) {
  if (key === 'Home') return start;
  if (key === 'End') return end;
  const x = period ? 1 : 7;
  const delta = key === 'ArrowLeft' ? -x : key === 'ArrowRight' ? x :
    !period && key === 'ArrowUp' ? -1 : !period && key === 'ArrowDown' ? 1 : 0;
  if (delta) return Math.min(end, Math.max(start, (current ?? end) + delta));
}
