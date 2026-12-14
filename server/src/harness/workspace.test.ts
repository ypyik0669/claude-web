import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Workspace, validPath } from './workspace.js';
import { apply, propose, version, UncertainWrite, type Edit } from './patch.js';
import type { HostState } from './types.js';

let dir: string, s: Workspace, host: HostState;
const signal = new AbortController().signal;
const write = (name: string, text: string) => fs.writeFile(path.join(dir, name), text);
const read = (name: string) => fs.readFile(path.join(dir, name), 'utf8');
const inspect = async (name: string) => {
  const result = await s.tool('a', { kind: 'read', path: name }, signal);
  host.tools.push(result.receipt);
  return result;
};
const plan = async (edits: Edit[]) => {
  const patch = await propose(s, host, 'b', edits);
  patch.choice = 'approve';
  patch.applyingAt = Date.now();
  return patch;
};
const edit = (path = 'a.ts', find = '123', replace = '456') => ({ path, find, replace });
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cw-work-')));
  s = await Workspace.bind(dir);
  host = { tools: [], patches: [], mode: 'edit', check: 'node' } as unknown as HostState;
  await write('a.ts', 'let a = 123\r\n');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { force: true, recursive: true });
});
it('handles portable paths, Unicode, unsafe Windows components and traversal', async () => {
  for (const p of [
    '',
    '/file',
    '\\share\\file',
    '../a',
    'c:/a',
    'folder/.hidden/x',
    'a\\b',
    'a/b:stream',
    'a/con.ts',
    'lpt1',
    'AUX.json',
    'a/.. /c',
    'a/.env',
    'secrets/key',
    'a.pem',
    'file.',
    'a\0b',
  ])
    expect(validPath(p), p).toBe(false);
  await write('示例 2.txt', '你好');
  expect((await inspect('示例 2.txt')).text).toBe('你好');
  await expect(Workspace.bind(path.parse(dir).root)).rejects.toThrow();
  await expect(Workspace.bind(os.homedir())).rejects.toThrow();
});
it('enforces ignores at every depth even on direct read and create', async () => {
  await fs.mkdir(path.join(dir, 'src'));
  await write('.gitignore', '*.log\nsrc/only.txt\n');
  await write('src/.gitignore', 'local*\n!local-safe.ts\n');
  for (const name of ['src/a.log', 'src/only.txt', 'src/local.ts', 'src/local-safe.ts']) await write(name, 'sample');
  for (const name of ['src/a.log', 'src/only.txt', 'src/local.ts'])
    expect((await inspect(name)).receipt.ok).toBe(false);
  const listed = await s.tool('a', { kind: 'list', path: 'src' }, signal);
  expect(listed.text).toBe('src/local-safe.ts');
  await expect(plan([edit('src/local2.ts', '', '...')])).rejects.toThrow();
});
it('does not read links, binary files, private keys or unexpectedly big files', async () => {
  await write('key.txt', '-----BEGIN PRIVATE KEY-----\nexample');
  await write('binary', 'a\0b');
  await write('big', '7'.repeat(512 * 1024 + 1));
  await fs.link(path.join(dir, 'a.ts'), path.join(dir, 'linked'));
  await fs.symlink(dir, path.join(dir, 'back'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const name of ['key.txt', 'linked', 'binary', 'big', 'back/key.txt', '../other', 'a.ts'])
    expect((await inspect(name)).receipt.ok, name).toBe(false);
});
it('returns bounded lines and searches literally without authorizing a write', async () => {
  await write('lines.ts', Array.from({ length: 180 }, (_, i) => 'line *' + i).join('\n'));
  const search = await s.tool('test', { kind: 'search', query: '*179' }, signal);
  expect(search.text).toContain('lines.ts:180');
  expect((await inspect('lines.ts')).receipt.lines).toBe(160);
  expect((await s.tool('test', { kind: 'read', line: 180, path: 'lines.ts' }, signal)).text).toBe('line *179');
  await expect(plan([edit()])).rejects.toThrow();
});
it('obtains exact identifier candidates only from fresh, verified paths on a complete scan', async () => {
  const search = () => s.tool('test', { kind: 'search', query: 'ProjectVersion' }, signal);
  await write('draft.ts', 'ProjectVersionNext=1\nprojectVersion = "xxx"\n$ProjectVersion = false;\n');
  expect((await search()).matches).toEqual([]);
  await write('.gitignore', 'hidden.ts\n');
  await write('hidden.ts', 'ProjectVersion is private');
  await write('actual.ts', ' // hidden.ts:42 ProjectVersion = 7');
  expect((await search()).matches).toEqual(['actual.ts']);
  await write('b.ts', 'const ProjectVersion = 3;');
  expect((await search()).matches).toEqual(['actual.ts', 'b.ts']);
  await write('b.ts', '\0');
  expect((await search()).matches).toBeUndefined();
  await write('b.ts', 'ProjectVersion\n'.repeat(35));
  expect((await search()).matches).toBeUndefined();
});
it('uses literal, versioned windows across long files and honors explicit line requests', async () => {
  const content = Array.from({ length: 500 }, (_, i) => (i === 399 ? 'deploymentCode = jade' : 'line ' + (i + 1))).join(
    '\r\n',
  );
  await write('release.md', content);
  const focused = await s.tool(
    'probe',
    { kind: 'read', path: 'release.md' },
    signal,
    'where is deploymentCode in release.md?',
  );
  expect(focused.text).toContain('deploymentCode = jade');
  expect(focused.receipt.spans).toEqual([[395, 412]]);
  expect(focused.receipt.lines).toBe(18);
  expect(focused.text).not.toContain('line 300');
  const explicit = await s.tool('probe', { kind: 'read', path: 'release.md', line: 1 }, signal, 'deploymentCode');
  expect(explicit.text).not.toContain('deploymentCode');
  expect(explicit.receipt.digest).toBe(focused.receipt.digest);
  const line = await s.tool('probe', { kind: 'read', path: 'release.md' }, signal, '第272行是什么');
  expect(line.text).toContain('line 272');
  host.tools.push(focused.receipt);
  await write('release.md', content + '\nmore');
  await expect(version(s, host)).rejects.toThrow();
});
it('expires approval if the project is replaced at the same path', async () => {
  const dir2 = dir + '-old';
  await fs.rename(dir, dir2);
  try {
    await fs.mkdir(dir);
    await expect(s.validate()).rejects.toThrow();
  } finally {
    await fs.rm(dir2, { recursive: true });
  }
});
it('matches literal replacements including $& and preserves BOM, CRLF and file permissions', async () => {
  await write('a.ts', '\uFEFFlet a = 123\r\nlet b = 456\r\n');
  await fs.chmod(path.join(dir, 'a.ts'), 0o755);
  const content = await inspect('a.ts');
  expect(content.text.startsWith('\uFEFF')).toBe(true);
  const before = await version(s, host);
  const patch = await plan([
    edit('a.ts', '456', '$&'),
    edit('a.ts', '123\n', '000\nnew\n'),
    edit('b.ts', '', 'hello\n'),
  ]);
  expect(patch.changes.map((c) => c.line)).toEqual([1, 2, 1]);
  await apply(s, patch, signal);
  expect(await read('a.ts')).toBe('\uFEFFlet a = 000\r\nnew\r\nlet b = $&\r\n');
  if (process.platform !== 'win32') expect((await fs.stat(path.join(dir, 'a.ts'))).mode & 0o777).toBe(0o755);
  expect(await read('b.ts')).toBe('hello\n');
  await expect(version(s, host)).rejects.toThrow();
  host.patches.push({ ...patch, appliedAt: Date.now() });
  expect(await version(s, host)).not.toBe(before);
  await expect(apply(s, patch, signal)).rejects.toThrow();
});
it('checks every preimage, refuses an ambiguous replacement and never overwrites an appeared file', async () => {
  await inspect('a.ts');
  await write('b.ts', '123 123');
  await inspect('b.ts');
  await expect(plan([edit('b.ts')])).rejects.toThrow();
  await expect(plan([edit(), edit('a.ts', '23', 'X')])).rejects.toThrow();
  await expect(plan([edit('c.ts', '', 'x'), edit('C.ts', '', 'z')])).rejects.toThrow();
  const patch = await plan([edit(), edit('c.ts', '', 'new')]);
  await write('c.ts', 'owned by someone else');
  await expect(apply(s, patch, signal)).rejects.toThrow();
  expect(await read('c.ts')).toBe('owned by someone else');
  expect(await read('a.ts')).toContain('123');
  const p = await plan([edit()]);
  p.changes[0].replace = 'not the approved diff';
  await expect(apply(s, p, signal)).rejects.toThrow();
  expect(await read('a.ts')).toContain('123');
});
it('undoes a batch on partial failure, retains external edits and reports ambiguity', async () => {
  await inspect('a.ts');
  const patch = await plan([edit(), edit('new.ts', '', 'hi')]);
  const fail = vi.spyOn(fs, 'link').mockRejectedValueOnce(new Error('disk'));
  await expect(apply(s, patch, signal)).rejects.toThrow();
  expect(await read('a.ts')).toBe('let a = 123\r\n');
  fail.mockImplementationOnce(async () => {
    await write('a.ts', 'outside editor');
    throw new Error('disk');
  });
  await expect(apply(s, patch, signal)).rejects.toBeInstanceOf(UncertainWrite);
  expect(await read('a.ts')).toBe('outside editor');
  expect(await fs.readdir(dir)).toEqual(['a.ts']);
});
it('disallows read-only changes and aborts before mutation', async () => {
  await inspect('a.ts');
  const patch = await plan([edit()]);
  host.mode = 'inspect';
  await expect(plan([edit()])).rejects.toThrow();
  await expect(apply(s, patch, AbortSignal.abort())).rejects.toThrow();
  expect(await read('a.ts')).toContain('123');
});
