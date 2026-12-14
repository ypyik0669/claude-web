import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { tr } from '../i18n/index.js';
import { digest, HostFault } from './common.js';
import type { HostPatch, HostChange, HostState } from './types.js';
import { Workspace, sensitiveText, type TextFile } from './workspace.js';

export interface Edit {
  path: string;
  find: string;
  replace: string;
}
const maxBytes = 512 * 1024;
const stale = () => new HostFault(tr('文件版本已变化，未继续操作。请核对项目后重新提出修改'));
const mismatch = () => new HostFault(tr('替换内容必须精确匹配一处，多个替换不能重叠'));
const unsafe = () => new HostFault(tr('修改超出范围、包含敏感内容或没有实际变化'));
export class UncertainWrite extends HostFault {
  constructor() {
    super(tr('写入中断，无法确认所有文件的状态。请人工核对，系统不会自动重放'));
  }
}

type Prepared = { old: TextFile | null; path: string; text: string; changes: HostChange[] };
function prepare(old: TextFile | null, edits: Edit[]): Prepared {
  const original = old?.text ?? '';
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const native = (s: string) => s.replace(/\r?\n/g, eol);
  const changes = edits
    .map((edit) => {
      const find = native(edit.find),
        replace = native(edit.replace);
      if ((!old && find) || (old && !find && original) || (!original && edits.length > 1)) throw mismatch();
      const index = original.indexOf(find);
      if (index < 0 || (find && original.indexOf(find, index + 1) !== -1)) throw mismatch();
      if (
        find === replace ||
        find.includes('\0') ||
        replace.includes('\0') ||
        Buffer.from(replace).toString() !== replace
      )
        throw unsafe();
      return { path: edit.path, find, replace, index, line: original.slice(0, index).split('\n').length };
    })
    .sort((a, b) => a.index - b.index);
  let text = '',
    at = 0;
  for (const change of changes) {
    if (change.index < at) throw mismatch();
    text += original.slice(at, change.index) + change.replace;
    at = change.index + change.find.length;
  }
  text += original.slice(at);
  if (text === original || Buffer.byteLength(text) > maxBytes || sensitiveText(text)) throw unsafe();
  const before = old?.hash ?? null,
    after = digest(text);
  return {
    old,
    text,
    path: edits[0].path,
    changes: changes.map(({ path, find, replace, line }) => ({ path, before, after, find, replace, line })),
  };
}

async function stageEdits(space: Workspace, edits: Edit[], proof: Map<string, string | null>) {
  if (!edits.length || edits.length > 12 || edits.reduce((n, e) => n + e.find.length + e.replace.length, 0) > 32_000)
    throw unsafe();
  const byFile = new Map<string, Edit[]>(),
    seen = new Set<string>();
  for (const e of edits) {
    if (!byFile.has(e.path)) {
      const label = e.path.normalize('NFC').toLowerCase();
      if (seen.has(label) || seen.size >= 8) throw unsafe();
      seen.add(label);
      byFile.set(e.path, []);
    }
    byFile.get(e.path)!.push(e);
  }
  const result: Prepared[] = [];
  for (const [rel, items] of byFile) {
    const old = await space.file(rel, true);
    if (old && !proof.has(rel)) throw new HostFault(tr('修改已有文件前必须先读取该文件'));
    if ((proof.get(rel) ?? null) !== (old?.hash ?? null)) throw stale();
    result.push(prepare(old, items));
  }
  return result;
}

/** A successful search or an invented path is not a read authorization. Use
 * actual read receipts plus our own applied versions, including earlier rounds. */
export function versions(host: Pick<HostState, 'tools' | 'patches'>) {
  const map = new Map<string, string>();
  for (const r of host.tools)
    if (r.ok && r.kind === 'read' && r.digest) {
      if (!map.has(r.target)) map.set(r.target, r.digest);
    }
  for (const p of host.patches) if (p.appliedAt) for (const change of p.changes) map.set(change.path, change.after);
  return map;
}

/** Verify files used as evidence, including after a long wait for the user. */
export async function version(space: Workspace, host: Pick<HostState, 'tools' | 'patches'>) {
  await space.validate();
  const hashes = versions(host);
  for (const [rel, hash] of hashes) if ((await space.file(rel))?.hash !== hash) throw stale();
  return digest(JSON.stringify([...hashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

export async function propose(space: Workspace, host: HostState, nodeId: string, edits: Edit[]): Promise<HostPatch> {
  if (host.mode !== 'edit' || !host.check) throw unsafe();
  const changes = (await stageEdits(space, edits, versions(host))).flatMap((item) => item.changes);
  return { nodeId, id: randomUUID(), changes };
}

async function install(space: Workspace, item: Prepared, expected: string | null, text: string) {
  const target = path.join(space.root, item.path);
  const tmp = path.join(path.dirname(target), '.cw-' + randomUUID() + '.tmp');
  // Every temporary file is created in the destination directory. Exclusive
  // open and link for creates prevent overwriting a newly appeared user file.
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(text);
      if (item.old && process.platform !== 'win32') await handle.chmod(item.old.mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (((await space.file(item.path, true))?.hash ?? null) !== expected) throw stale();
    if (expected === null) await fs.link(tmp, target);
    else await fs.rename(tmp, target);
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
}

/** Recompute the preview rather than trusting a persisted text blob. Check every
 * preimage before the first write. On a recoverable error undo only our versions.
 * A machine crash is handled by the on-disk pending marker, never automatic replay. */
export async function apply(space: Workspace, patch: HostPatch, signal: AbortSignal) {
  if (patch.choice !== 'approve' || !patch.applyingAt || patch.appliedAt) throw unsafe();
  signal.throwIfAborted();
  const work = await stageEdits(space, patch.changes, new Map(patch.changes.map((c) => [c.path, c.before])));
  if (JSON.stringify(work.flatMap((item) => item.changes)) !== JSON.stringify(patch.changes)) throw stale();
  const installed: Prepared[] = [];
  try {
    for (const item of work) {
      signal.throwIfAborted();
      await install(space, item, item.old?.hash ?? null, item.text);
      installed.push(item);
    }
    for (const item of installed) if ((await space.file(item.path))?.hash !== item.changes[0].after) throw stale();
    signal.throwIfAborted();
  } catch (e) {
    let uncertain = false;
    for (const item of installed.reverse()) {
      try {
        const ours = item.changes[0].after;
        if ((await space.file(item.path))?.hash !== ours) throw stale();
        if (item.old) await install(space, item, ours, item.old.text);
        else await fs.unlink(path.join(space.root, item.path));
      } catch {
        uncertain = true;
      }
    }
    if (uncertain) throw new UncertainWrite();
    signal.throwIfAborted();
    throw e instanceof HostFault ? e : new HostFault(tr('未能写入，已回退本次修改'));
  }
}
