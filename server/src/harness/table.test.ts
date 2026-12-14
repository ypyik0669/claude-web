import { expect, it } from 'vitest';
import { tableFacts } from './table.js';

const rows = Array.from({ length: 90 }, (_, i) =>
  JSON.stringify({
    id: 'code' + i,
    area: i % 7,
    note: 'Delivered: "ok"',
    tag: i === 1 ? null : i === 4 ? undefined : '',
  }),
);
const read = (l: string[], ext = 'jsonl', q = 'Report the schema and duplicate columns') =>
  tableFacts(l, q, 'inventory.' + ext, 6000);
const facts = (text: string) => JSON.parse(text.split('\n')[1]);

it('computes counts, sparse columns and exact repetition witnesses over all records', () => {
  const result = read(['Stock', ...rows, rows[68], 'End of stock', ''], 'txt', '核对字段名和重复键')!;
  expect(result.records).toBe(91);
  expect(result.text).toContain('End of stock');
  expect(result.text).toContain('Stock');
  expect(result.text).not.toContain('code45');
  expect(facts(result.text)).toContainEqual({
    column: 'id',
    distinct: 90,
    missing: 0,
    emptyOrNull: 0,
    firstRepeatedLines: [70, 92],
  });
  expect(facts(result.text)).toContainEqual({
    column: 'tag',
    distinct: 2,
    missing: 1,
    emptyOrNull: 90,
    firstRepeatedLines: [2, 4],
  });
});
it('preserves escaped delimiters, whitespace, leading zeros, case and quoted fields', () => {
  const csv = [
    'Key,Name,Description',
    ...Array.from({ length: 100 }, (_, i) => String(i).padStart(4, '0') + ',City,"Hall, annexe ""C"""'),
  ];
  csv.push('0,city,"Hall, annexe ""C"""');
  for (const sep of [',', '\t']) {
    const text = read(
      csv.map((s) => s.replaceAll(',', sep)),
      sep === ',' ? 'csv' : 'tsv',
    )!.text;
    expect(facts(text).map((c: { distinct: number }) => c.distinct)).toEqual([101, 2, 1]);
  }
  for (const s of ['a,b', '"a",b,c,d', '"q\n","cash', 'a",b,c', 'a,"b" x,1']) {
    expect(read([...csv, s], 'csv')).toBeUndefined();
  }
  expect(read(['Key,Key,Name', ...csv.slice(1)], 'csv')).toBeUndefined();
});
it('falls back on duplicates within JSON, lossy numbers, malformed data and unrelated questions', () => {
  for (const extra of [
    '{"i":1,"\\u0069":2}',
    '{"a":{}}',
    '[{"x":1}]',
    'not a row',
    '{"i":9007199254740993}',
    '{"i":0.1}',
    '{"i":1.00000000000000001}',
    '{"i":1e-400}',
    '{"i":-0}',
    '{}',
  ]) {
    expect(read([...rows, extra])).toBeUndefined();
  }
  for (const q of ['Read a file', 'Update its schema', 'return all rows with duplicates', '逐行查找重复项']) {
    expect(read(rows, 'txt', q)).toBeUndefined();
  }
  expect(read(rows, 'js')).toBeUndefined();
  expect(read(['file', ...rows, 'invalid', ...rows], 'txt')).toBeUndefined();
  expect(read(rows.slice(0, 4))).toBeUndefined();
});
