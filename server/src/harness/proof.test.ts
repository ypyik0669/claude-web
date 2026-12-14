import { expect, it } from 'vitest';
import { fieldCheck, joinFields, verifyLiteral, localLiteral } from './proof.js';

const q = 'Read inventory.csv. For sku BK-12, return its warehouse. Your answer must contain only the requested value.';
const csv = 'sku,warehouse\nBK-120,kiel\nBK-12,bremen\n';
const check = (goal = q, file = csv, answer = 'bremen') => verifyLiteral(goal, 'inventory.csv', file, answer);
it('checks the whole value against a single unambiguous record', async () => {
  for (const goal of [
    q,
    'In inventory.csv, what is the warehouse for sku=BK-12?',
    'Open inventory.csv: get warehouse where sku is BK-12.',
    '在 inventory.csv 中查询 sku 为 BK-12 的 warehouse，只返回值。',
    '读取 inventory.csv，查找 sku=BK-12 的 warehouse 是多少？',
  ]) {
    expect(await check(goal), goal).toEqual({ kind: 'cell', line: 3, matches: true });
  }
  expect((await check(q, csv, 'bremen!'))?.matches).toBe(false);
  expect((await check(q, csv, 'BREMEN'))?.matches).toBe(false);
});
it('does not certify an inconvenient answer, extra constraints, malformed data or an ambiguous row', async () => {
  for (const extra of ['BK-12,bremen', 'bk-12,Kiel', ',derby', 'broken', 'unused,ok,x'])
    expect(await check(q, csv + extra)).toBeUndefined();
  for (const goal of [
    'Do not ' + q,
    q + ' Explain.',
    q + ' Cite inventory.csv',
    q.replace('its', 'its other'),
    q.replace('sku', 'skus'),
    q.replace('BK-12', 'BK-1'),
    q.replace('warehouse', 'weight'),
  ])
    expect(await check(goal), goal).toBeUndefined();
  expect(
    await verifyLiteral('Read t.txt. Give val for key=x', 't.txt', '{"key":"x","val":2}\n{"k":3}', '2'),
  ).toBeUndefined();
  expect(
    await verifyLiteral('Read t.jsonl. Give val for key=x', 't.jsonl', '{"key":"x","val":2}\n{"key":"y","val":4}', '2'),
  ).toEqual({ kind: 'cell', line: 1, matches: true });
});
it('only answers explicit requests for plain values locally and keeps lookalikes ambiguous', async () => {
  const ask = (g: string, file = csv) => localLiteral(g, 'inventory.csv', file);
  expect(await ask(q)).toBe('bremen');
  expect(await ask('读取 inventory.csv，查找 sku=BK-12 的 warehouse是多少？只输出值。')).toBe('bremen');
  for (const goal of [
    'Read inventory.csv. For sku BK-12, return its warehouse.',
    q + ' Explain.',
    'Read inventory.csv. For sku BK-12, return its warehouse. Return only the number.',
  ]) {
    expect(await ask(goal)).toBeUndefined();
  }
  for (const file of [
    csv + 'BK-12 ,dubai',
    csv.replace('bremen', '**Text**'),
    csv.replace('bremen', 'north wing'),
    csv + 'BK-12,kiel',
  ]) {
    expect(await ask(q, file)).toBeUndefined();
  }
});
it('selects exact table keys even when the previous discussion or adjacent keys look similar', async () => {
  const file = 'product,slot\nBX-4a,50\nBX-4,13\nBX-40,4\n';
  const zh = '在 data.csv 中核对当前 product 为 BX-4 的 slot。只返回对应值。';
  const en = 'In data.csv, find the current slot for product BX-4. Give only the value.';
  for (const text of [zh, en]) {
    expect(await localLiteral(text, 'data.csv', file)).toBe('13');
    expect(await localLiteral(text, 'data.csv', file + 'BX-4,1\n')).toBeUndefined();
    expect(await localLiteral(text, 'data.csv', file.replace('BX-4,', 'BX-5,'))).toBeUndefined();
  }
});
it('requires a real JSON scalar and an explicit null rule, with no implicit equivalence to an absent key', async () => {
  const file = '{"estimated":"2028","delivered":null,"status":"pending"}';
  const en = 'Read details.json. Return only the delivered value. If null return NA. Do not use the estimated value.';
  const zh = '读取 details.json。delivered 字段实际值是什么？为空时只输出 NA。否则只返回值，不采用 estimated。';
  for (const text of [zh, en]) {
    expect(fieldCheck(text, 'details.json', file)).toEqual({
      field: 'delivered',
      raw: null,
      ifNull: 'NA',
      value: 'NA',
    });
    expect(await localLiteral(text, 'details.json', file)).toBe('NA');
    expect(await verifyLiteral(text, 'details.json', file, '2028')).toEqual({ kind: 'cell', matches: false });
    expect(await localLiteral(text, 'details.json', file.replace('null', '"OK"'))).toBe('OK');
    for (const other of [
      '{"delivered":5e-1}',
      '{"delivered":9007199254740993}',
      '{"delivered":[1]}',
      '{"delivered":1,"de\\u006civered":2}',
      '{"delivered":null,"Delivered":2}',
      '{"delivered":"a b"}',
      '{"delivered":"ok\\nnext"}',
      '{"delivered":""}',
      '{"delivered":1,"other":{}}',
      '{"other":null}',
    ])
      expect(await localLiteral(text, 'details.json', other)).toBeUndefined();
  }
  const scalar = 'Read details.json. Return only the status.';
  expect(await localLiteral(scalar, 'details.json', file)).toBe('pending');
  expect(await localLiteral('读取 details.json，只返回 status 的值。', 'details.json', file)).toBe('pending');
  expect(await localLiteral(scalar, 'details.json', '{"status":false}')).toBe('false');
  for (const goal of [
    scalar + ' Explain why.',
    en.replace('estimated', 'delivered'),
    scalar.replace('status', 'delivered'),
    en.replace('If null', 'If empty'),
    en + ' Then replace the field.',
  ])
    expect(await localLiteral(goal, 'details.json', file)).toBeUndefined();
});
it('never trusts the arrival order, a truncated source or prose as a pair of scalar assignments', () => {
  const source = ['Tail = C7\n', 'Head = blue'];
  const text = 'Combine Head and Tail using an underscore. Output only the result.';
  expect(joinFields(text, '_', source)).toBe('blue_C7');
  for (const other of [
    source.slice(0, 1),
    ['Tail = red', 'Tail = green'],
    ['Head = blue\nnewline', source[0]],
    ['head=blue', source[0]],
  ]) {
    expect(joinFields(text, '_', other)).toBeUndefined();
  }
  expect(joinFields(text + ' Change case.', '_', source)).toBeUndefined();
  expect(joinFields(text.replace('underscore', 'hyphen, Tail first'), '_', source)).toBeUndefined();
});
it('can recompute pure literal expressions without running project code', async () => {
  const ask = (goal: string, source = 'export const twice=n=>2*n') => verifyLiteral(goal, 'unit.mjs', source, '32');
  expect(await ask('Read unit.mjs. Evaluate twice(16).')).toEqual({ kind: 'expression', matches: true });
  expect(await ask('读取 unit.mjs，计算 twice(16) 的结果，只输出数字。')).toEqual({
    kind: 'expression',
    matches: true,
  });
  expect(await ask('What is twice(16)? Explain it in unit.mjs.')).toBeUndefined();
  expect(await ask('Read unit.mjs. Evaluate twice(16).', 'export const twice=n=>fetch(n)')).toBeUndefined();
});
