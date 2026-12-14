import { expect, it } from 'vitest';
import type { BotRoomMessage } from '@shared';
import { reviewRound } from './room-handoff';

const m = (id: string, kind: BotRoomMessage['kind'], text: string, round = 'r2'): BotRoomMessage => ({
  id,
  at: 1,
  kind,
  text,
  round,
  from: 'private-id',
  usage: { model: 'private-model', durationMs: 4 },
  name: 'Alex',
  to: ['private-id'],
});
const question = m('x', 'user', 'old instruction');
const a = m('a', 'reply', 'Only A');
const b = m('b', 'reply', 'Only B');
const end = m('c', 'summary', 'Consensus');
it('only carries the selected visible replies and adds a final check with explicit dependencies', () => {
  const messages = [
    m('z', 'reply', 'previous discussion', 'r1'),
    question,
    a,
    b,
    end,
    m('d', 'reply', 'later comment'),
  ];
  const team = reviewRound(messages, end)!;
  expect(team.map((row) => [row.quotation, row.after])).toEqual([
    ['Only A', []],
    ['Only B', []],
    [undefined, [1, 2]],
  ]);
  expect(new Set(team.map((row) => row.title)).size).toBe(3);
  expect(JSON.stringify(team)).not.toMatch(/private|r2|Consensus|previous|later|instruction/);
  expect(team.every((row) => !row.profile && !row.task.includes('Only'))).toBe(true);
});
it('does not invent an absent participant or offer an incomplete, failed or repeated round', () => {
  for (const msgs of [
    [question, a, end],
    [a, b, end],
    [question, a, m('e', 'error', 'failed'), b, end],
    [question, a, b],
  ]) {
    expect(reviewRound(msgs, end)).toBeUndefined();
  }
  expect(reviewRound([question, a, b, end], { ...end, repeatOf: 'a' })).toBeUndefined();
  expect(reviewRound([question, a, b, end], b)).toBeUndefined();
});
