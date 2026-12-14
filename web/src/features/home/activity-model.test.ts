
import { describe, expect, it } from 'vitest';
import type { SessionSummary, Workspace } from '@shared';
import { activitySummary, heatCells, projectLabels, projectSessions, timelineStep } from './activity-model';

describe('local activity display', () => {
  const today = 20000;
  const r = { day: today, sessionId: 'a', model: 'x', turns: 1, input: 200, read: 0, output: 20 };
  const rows = [r, { ...r, day: today - 6, input: 800, read: 800, model: 'y' }, { ...r, day: today - 7 }, { ...r, sessionId: 'b', day: today - 29 }, { ...r, day: today + 1 }];
  it('uses inclusive day ranges and weights cache reads by all input tokens', () => {
    expect(activitySummary({ today, rows }, 7)).toMatchObject({ sessions: 1, turns: 2, tokens: 1040, hit: .8, models: [{ name: 'y' }, { name: 'x' }] });
    expect(activitySummary({ today, rows }, 30)).toMatchObject({ turns: 4, sessions: 2 });
    expect(activitySummary({ today, rows }, 0, new Set(['b']))).toMatchObject({ turns: 1, sessions: 1 });
    expect(activitySummary({ today, rows: [] }, 0).hit).toBe(null);
  });
  it('marks trailing days as future, starts on Monday and never paints data outside the selected range', () => {
    const { days } = activitySummary({ today, rows }, 0);
    const cells = heatCells(today, 0, days, 'tokens');
    expect(cells).toHaveLength(224);
    expect((cells[0].day + 3) % 7).toBe(0);
    expect(cells.filter((c) => !c.future).at(-1)?.day).toBe(today);
    expect(heatCells(today, 7, days, 'turns').map((c) => c.level)).toEqual([4, 0, 0, 0, 0, 0, 4]);
  });
  it('keeps shared project names distinct without repeating whole paths', () => {
    const projects = ['/work/one/web', '/work/two/web', 'D:\\work\\two\\api'].map((path, i) => ({ id: String(i), path, name: i === 2 ? 'api' : 'web' }));
    expect(projectLabels(projects)).toEqual([
      { value: '0', label: 'web', description: '…/one/web' },
      { value: '1', label: 'web', description: '…/two/web' },
      { value: '2', label: 'api' },
    ]);
  });
  it('tracks physical heatmap columns, bar days and both endpoints', () => {
    expect(timelineStep('ArrowLeft', 0, undefined, 1, 50)).toBe(43);
    expect(timelineStep('ArrowLeft', 7, undefined, 44, 50)).toBe(49);
    expect(timelineStep('ArrowUp', 0, 20, 1, 50)).toBe(19);
    expect(timelineStep('ArrowRight', 0, 48, 1, 50)).toBe(50);
    expect(timelineStep('ArrowUp', 30, 48, 1, 50)).toBeUndefined();
    expect(timelineStep('Home', 30, 48, 21, 50)).toBe(21);
    expect(timelineStep('End', 7, 48, 44, 50)).toBe(50);
  });
  it('respects explicit project assignment, worktree groups and path boundaries', () => {
    const p = { id: 'tea', path: '/work/a' } as Workspace;
    const sessions = ['/work/a', '/work/a/b', '/work/ab', '/other', '/other'].map((cwd, i) => ({ cwd, sessionId: String(i) })) as SessionSummary[];
    expect([...projectSessions(p, sessions, { '0': { workspaceId: 'other' }, '3': { groupCwd: '/work/a' }, '4': { workspaceId: 'tea' } })]).toEqual(['1', '3', '4']);
  });
});
