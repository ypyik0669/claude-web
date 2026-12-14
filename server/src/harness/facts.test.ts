import { it, expect } from 'vitest';
import { consistent, staticFact } from './facts.js';
it('binds arguments, local constants, unary signs, comparisons and conditionals from actual pure source', async () => {
  expect(
    await staticFact(
      'What does gap(3,9) return?',
      'unit.js',
      'export function gap(x,y){ const d=x-y;return d>0?d:-d; }',
    ),
  ).toMatchObject({ result: '6' });
  expect(await staticFact('输出 fee(16.5,2)', 'src/fee.mjs', 'export const fee=(n,k)=>n*k-1')).toMatchObject({
    result: '32',
  });
  expect(await staticFact('结果 check(true,0)', 'unit.js', 'function check(x,y){return x && !y;}')).toMatchObject({
    result: 'true',
  });
  expect(await staticFact('结果 t("abc")', 'unit.js', 'const t=v=>"_"+v;')).toMatchObject({ result: '"_abc"' });
});
it('refuses to execute calls, arbitrary syntax, or analyze ambiguous bindings', async () => {
  for (const src of [
    'function answer(a){return process.exit(1)}',
    'function answer(a){return Math.random()}',
    'function answer(a){return a/0}',
    'function answer(a){return a} answer=()=>1',
    'async function answer(a){return a}',
    'function answer(a){return other}',
    'function answer(a){throw "x"}',
    'export default "text"',
    'function answer(a){return a.toString()}',
  ])
    expect(await staticFact('What does answer(1) return?', 'unit.js', src)).toBeUndefined();
});
it('does not accept reversed signs, inputs echoed back or embedded digits as arithmetic evidence', () => {
  const fact = { path: 'unit.js', expression: 'gap(8,6)', result: '2' };
  for (const t of [
    '-2',
    '−2',
    '02.1',
    '12',
    '2.9',
    '2%',
    'gap(8,6)',
    '2e5',
    '-12',
    'unit.js:2 returns 4',
    '第2行，返回5',
    'not 2',
    '− 2',
    '2 * 4 = 8',
    '2 or 5',
    '2. Answer: 3',
  ])
    expect(consistent(t, fact), t).toBe(false);
  for (const t of ['gap(8,6) → 2.', 'unit.js:5 returns 8 - 6 = 2', '返回值为 2。', 'not 3, but 2', 'Result:2'])
    expect(consistent(t, fact), t).toBe(true);
  expect(consistent('gap(2, 0)', { ...fact, expression: 'gap(2,0)' })).toBe(false);
  expect(consistent('not true', { ...fact, result: 'true' })).toBe(false);
  expect(consistent('xcat', { ...fact, result: '"cat"' })).toBe(false);
});
