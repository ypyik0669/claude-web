import { expect, it } from 'vitest';
import { lookupRows } from './focus.js';

const records = Array.from({ length: 42 }, (_, i) => JSON.stringify({ id: 'srv-' + (100 + i), value: 'v' + i }));
const table = ['header', ...records, records[22]];
const ask = (q: string, lines = table, path = 'services.txt', budget = 3800) => lookupRows(lines, q, path, budget);

it('keeps headers, complete literal records, equal keys and immediate neighbors in source order', () => {
  const a = ask('查找 srv-122 对应的值');
  expect(a?.spans).toEqual([
    [1, 1],
    [23, 25],
    [43, 44],
  ]);
  expect(a?.text.match(/"srv-122"/g)).toHaveLength(2);
  expect(a?.text).not.toContain('srv-137');
  expect(a?.text).toContain('header');
  expect(ask('find srv-10')).toBeUndefined();
  expect(ask('Which srv-122 or srv-139?', table, 'data.ndjson')?.text).toContain('srv-139');
  expect(ask('find srv-abcde', ['header', ...records, '{"id":"srv-abcde"}'])?.text).toContain('srv-abcde');
});
it('declines ambiguous, truncated, aggregate and unrelated queries', () => {
  for (const q of [
    'why srv-122',
    'what is srv-922',
    'find srv-121 and srv-555',
    'compare all, find srv-122',
    '修改 srv-122 对应的值',
    'find srv-122 then replace it',
  ]) {
    expect(ask(q), q).toBeUndefined();
  }
  const q = 'Find srv-122';
  expect(ask(q, table, 'services.ts')).toBeUndefined();
  expect(ask(q, table, 'keys.txt', 42)).toBeUndefined();
  expect(ask(q, Array(24).fill(records[22]))).toBeUndefined();
  expect(ask(q, Array(27).fill('This is prose, not data, an example.').concat(records[22]))).toBeUndefined();
  expect(
    ask(
      q,
      table.map((l) => l + 'unfinished'),
    ),
  ).toBeUndefined();
  expect(ask(q, ['a'.repeat(140000), ...records])).toBeUndefined();
  const csv = ['name,id,age', ...records.map((_, i) => 'test,srv-' + (100 + i) + ',0')];
  expect(ask(q, csv, 'data.csv')?.text).toContain('name,id,age');
  expect(ask(q, [...csv, 'a,"b,', 'c",d'], 'data.csv')).toBeUndefined();
});
