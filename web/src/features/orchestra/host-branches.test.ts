import { expect, it } from 'vitest';
import type { HostState } from '@shared';
import { reuseInput, validateBranches, withoutBranch } from './host-branches';
const rows = [[], [], [1, 2], [2, 3]].map((after, i) => ({ title: 'Role ' + i, task: 'Look for issues', after }));
it('renumbers direct links on removal and preserves independent roles', () => {
  expect(validateBranches(rows, [], 6)).toEqual({ depth: [1, 1, 2, 3] });
  const next = withoutBranch(rows, 2);
  expect(next.map((n) => n.after)).toEqual([[], [1], [2]]);
  expect(rows[3].after).toEqual([2, 3]);
  expect(validateBranches(next, [], 5)).toEqual({ depth: [1, 2, 3] });
});
it('blocks broken links, stale model pins, repeated titles and insufficient budget', () => {
  expect(validateBranches([...rows, { ...rows[0], title: ' ROLE 0 ' }], [], 8).error).toBe('duplicate');
  expect(validateBranches([{ ...rows[0], after: [1] }], [], 8).error).toBe('invalid');
  expect(validateBranches([{ ...rows[0], profile: 'old' }], ['new'], 8).error).toBe('model');
  expect(validateBranches(rows, [], 5).error).toBe('calls');
  expect(validateBranches([{ ...rows[0], quotation: 'x'.repeat(8001) }], [], 5).error).toBe('quote');
});
it('copies role links and profile pins without a gate or old content, without mutating history', () => {
  const h = {
    gate: 'private',
    answer: 'private',
    reference: 'private',
    patches: [{ choice: 'approve' }],
    mode: 'inspect',
    profile: { pin: 'owner' },
    reviewer: { pin: 'second' },
    limits: { maxCalls: 10, maxRepairs: 1, minutes: 5, tokenLimit: 0 },
    branches: rows.map((r) => ({ ...r, quotation: 'private', profile: { pin: 'helper' } })),
  } as unknown as HostState;
  const draft = reuseInput({ input: 'question', cwd: 'project' }, h);
  expect(draft).toMatchObject({ objective: '', cwd: 'project', profile: 'owner', reviewer: 'second', maxCalls: 10 });
  expect(JSON.stringify(draft)).not.toMatch(/private|approve/);
  expect(
    reuseInput({ input: 'keep this', cwd: 'project' }, { ...h, branches: undefined, reference: undefined }).objective,
  ).toBe('keep this');
  expect(reuseInput({ input: 'check quotes', cwd: 'project' }, { ...h, reference: undefined }).objective).toBe('');
  expect(draft.branches![2].profile).toBe('helper');
  draft.branches![2].after.pop();
  expect(h.branches![2].after).toEqual([1, 2]);
});
