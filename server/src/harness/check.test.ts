import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it, afterEach, beforeEach, expect } from 'vitest';
import { noTests, verify, checkEnvironment, failureKey } from './check.js';

let cwd: string;
const signal = new AbortController().signal;
const set = (body: string) => fs.writeFile(path.join(cwd, 'smoke.test.mjs'), body);
beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cw-check space-'));
});
afterEach(async () => {
  await fs.rm(cwd, { recursive: true, force: true });
});

it('distinguishes skipped checks from mixed suites and a successful type check', () => {
  expect(noTests('node', '# tests 2\n# pass 0\n# skipped 2')).toBe(true);
  expect(noTests('npm', 'Tests: 2 skipped, 2 total')).toBe(true);
  expect(noTests('pytest', '=== no tests ran in 0.01s ===')).toBe(true);
  expect(noTests('cargo', '0 passed; 0 failed;\n3 passed; 0 failed;')).toBe(false);
  expect(noTests('npm', 'Tests: 2 skipped, 1 passed, 3 total')).toBe(false);
  expect(noTests('typecheck', '')).toBe(false);
  expect(noTests('node', '')).toBe(true);
});

it('runs the user-selected program and distinguishes a failed check from success', async () => {
  await set("import test from 'node:test';test('example',()=>{throw Error('broken')})");
  const r = await verify(cwd, 'node', 'abc', signal);
  expect(r.ok).toBe(false);
  expect(r.exitCode).toBe(1);
  expect(r.output).toContain('broken');
  expect(r.version).toBe('abc');
  expect(failureKey(r)).toBe(failureKey(await verify(cwd, 'node', 'abc', signal)));
  await set("import test from 'node:test';test('example',()=>{})");
  const pass = await verify(cwd, 'node', 'abc', signal);
  expect(pass.ok).toBe(true);
  expect(pass.outputHash).toMatch(/^[a-f0-9]{64}$/);
});
it('does not mark a project with zero discovered tests as verified', async () => {
  const r = await verify(cwd, 'node', 'abc', signal);
  expect(r.ok).toBe(false);
  expect(r.empty).toBe(true);
});
it('bounds logs, scrubs keys and does not inherit secrets', async () => {
  const env = checkEnvironment({
    PATH: '.' + path.delimiter + cwd,
    ANTHROPIC_API_KEY: 'secret',
    NODE_OPTIONS: '--inspect',
    SystemRoot: 'windows',
    TEMP: 'tmp',
  });
  expect(env).toMatchObject({ PATH: cwd, SystemRoot: 'windows', TEMP: 'tmp' });
  expect(env).not.toHaveProperty('NODE_OPTIONS');
  expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
  await set('console.log("X".repeat(200000));console.log("Bearer sk-fakeforexample")');
  const r = await verify(cwd, 'node', 'abc', signal);
  expect(r.output.length).toBeLessThanOrEqual(4096);
  expect(r.output).not.toContain('fakeforexample');
});
it('enforces abort and timeout on the full tree', async () => {
  await set('setInterval(()=>{},10000)');
  const r = await verify(cwd, 'node', 'abc', signal, 200);
  expect(r.ok).toBe(false);
  expect(r.timeout).toBe(true);
  const a = new AbortController();
  const pending = verify(cwd, 'node', 'abc', a.signal);
  setTimeout(() => a.abort(), 180);
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
}, 20000);
it('never accepts a shell command or object property in place of a preset', async () => {
  for (const id of ['__proto__', 'toString', 'node && echo hi'])
    await expect(verify(cwd, id as 'node', 'abc', signal)).rejects.toThrow();
});
