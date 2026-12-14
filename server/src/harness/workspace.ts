import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { focusWindows, lookupRows } from './focus.js';
import { tableFacts } from './table.js';
import ignore from 'ignore';
import { isSecretFile } from '../files/secret-name.js';
import { scrubForLog } from '../privacy/detect.js';
import { tr } from '../i18n/index.js';
import { digest, HostFault } from './common.js';
import type { HostTool } from './types.js';

const FILE_LIMIT = 512 * 1024;
const WINDOW = 6000;
const SKIP =
  /^(node_modules|__pycache__|dist|out|build|vendor|coverage|target|venv|bower_components|secrets?|keychains?|passwords?|private[-_]keys?|tokens?\.json|auth\.json|service[-_]account.*|.*\.keystore)$/i;
const DEVICE = /^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³])(?:\.|$)/i;
const denied = () => new HostFault(tr('只允许访问项目内未被忽略的普通文本文件'));
const stale = () => new HostFault(tr('项目目录已变化，已停止访问'));
export const sensitiveText = (text: string) =>
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:ASIA|AKIA)[A-Z0-9]{16}\b/.test(text) || scrubForLog(text) !== text;
export function validPath(rel: string): boolean {
  return (
    rel.length > 0 &&
    rel.length <= 480 &&
    !isSecretFile(rel) &&
    rel
      .split('/')
      .every(
        (part) =>
          part.length > 0 &&
          part.length <= 220 &&
          !part.startsWith('.') &&
          !/[. ]$/.test(part) &&
          !/[\\<>:"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(part) &&
          !DEVICE.test(part) &&
          !SKIP.test(part),
      )
  );
}

export type ReadTool =
  | { kind: 'list'; path?: string }
  | { kind: 'read'; path: string; line?: number }
  | { kind: 'search'; query: string; path?: string };
export interface TextFile {
  path: string;
  text: string;
  hash: string;
  mode: number;
}
/** Complete small source for the in-process verifier only. Never persisted or
 * used as the text of an observation (the latter must respect the read window). */
export interface ToolReply {
  receipt: HostTool;
  text: string;
  source?: string;
  complete?: boolean;
  /** Fresh candidates from an exhaustive scan only. Never parse paths from
   * snippets, which can contain arbitrary, untrusted file content. */
  matches?: string[];
}
const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

async function identity(root: string) {
  const info = await fs.lstat(root, { bigint: true });
  if (!info.isDirectory() || (await fs.realpath(root)) !== root) throw stale();
  return digest(JSON.stringify([root, String(info.dev), String(info.ino)]));
}

/** Bound reads including when a file grows after stat. Never follow a symlink or
 * hard link, and reject special files before opening them. */
async function readPlain(file: string, limit: number) {
  const initial = await fs.lstat(file, { bigint: true });
  if (!initial.isFile() || initial.nlink !== 1n || initial.size > limit) throw denied();
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat({ bigint: true });
    if (
      !stat.isFile() ||
      stat.dev !== initial.dev ||
      stat.ino !== initial.ino ||
      stat.size !== initial.size ||
      stat.nlink !== 1n
    )
      throw denied();
    const buf = Buffer.alloc(Number(stat.size) + 1);
    let pos = 0;
    while (pos < buf.length) {
      const { bytesRead } = await handle.read(buf, pos, buf.length - pos, pos);
      if (!bytesRead) break;
      pos += bytesRead;
    }
    if (pos !== Number(stat.size) || (await handle.stat({ bigint: true })).mtimeNs !== stat.mtimeNs) throw denied();
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, pos));
    if (text.includes('\x00')) throw denied();
    return { text, mode: Number(stat.mode) & 0o777 };
  } finally {
    await handle.close();
  }
}

/** All paths in model JSON and receipts are relative POSIX paths, including
 * on Windows. Dirty working copies are allowed. The filesystem remains authoritative. */
export class Workspace {
  constructor(
    readonly root: string,
    readonly id: string,
  ) {}
  static async bind(cwd: string) {
    try {
      if (!path.isAbsolute(cwd) || /^(\\\\|\/\/)/.test(cwd)) throw denied();
      const root = await fs.realpath(cwd);
      if (root === path.parse(root).root || root === (await fs.realpath(os.homedir()).catch(() => os.homedir())))
        throw denied();
      return new Workspace(root, await identity(root));
    } catch {
      throw new HostFault(tr('请选择可访问的本机项目目录，不能选择主目录或磁盘根目录'));
    }
  }
  async validate() {
    try {
      if ((await identity(this.root)) !== this.id) throw stale();
    } catch {
      throw stale();
    }
  }
  private async rules(dir: string) {
    try {
      const { text } = await readPlain(path.join(dir, '.gitignore'), 64 * 1024);
      return ignore().add(text);
    } catch (e) {
      if (!absent(e)) throw denied();
    }
  }

  /** Walk each component without accepting parent symlinks, even when the
   * target would point back inside the tree. Nested .gitignore rules apply. */
  private async directory(rel: string) {
    if (rel && !validPath(rel)) throw denied();
    await this.validate();
    const parts = rel ? rel.split('/') : [];
    let dir = this.root;
    const rules: { offset: number; check: ReturnType<typeof ignore> }[] = [];
    for (let i = 0; i <= parts.length; i++) {
      const check = await this.rules(dir);
      if (check) rules.push({ offset: i, check });
      if (i === parts.length) break;
      if (rules.some((r) => r.check.ignores(parts.slice(r.offset, i + 1).join('/') + '/'))) throw denied();
      dir = path.join(dir, parts[i]);
      if (!(await fs.lstat(dir)).isDirectory() || path.relative(dir, await fs.realpath(dir))) throw denied();
    }
    return {
      dir,
      allowed: (name: string, isDir = false) =>
        validPath(name) &&
        !rules.some((r) => r.check.ignores([...parts.slice(r.offset), name].join('/') + (isDir ? '/' : ''))),
    };
  }

  async file(rel: string, allowMissing = false): Promise<TextFile | null> {
    if (!validPath(rel)) throw denied();
    try {
      const i = rel.lastIndexOf('/');
      const { dir, allowed } = await this.directory(i < 0 ? '' : rel.slice(0, i));
      const name = rel.slice(i + 1);
      if (!allowed(name)) throw denied();
      const file = path.join(dir, name);
      let data;
      try {
        data = await readPlain(file, FILE_LIMIT);
      } catch (e) {
        if (allowMissing && absent(e)) return null;
        throw e;
      }
      if (path.relative(file, await fs.realpath(file)) || sensitiveText(data.text)) throw denied();
      return { path: rel, ...data, hash: digest(data.text) };
    } catch (e) {
      if (e instanceof HostFault) throw e;
      throw denied();
    }
  }

  private async entries(rel: string, signal: AbortSignal) {
    const { dir, allowed } = await this.directory(rel);
    const names: string[] = [];
    let n = 0,
      limited = false;
    for await (const ent of await fs.opendir(dir)) {
      signal.throwIfAborted();
      if (++n > 2048 || names.length >= 512) {
        limited = true;
        break;
      }
      if ((ent.isFile() || ent.isDirectory()) && allowed(ent.name, ent.isDirectory()) && !sensitiveText(ent.name))
        names.push((rel ? rel + '/' : '') + ent.name + (ent.isDirectory() ? '/' : ''));
    }
    return { names: names.sort(), limited };
  }

  /** A scan shares a checked directory listing in small batches. Nothing lives
   * across tool calls. Before exposing a hit we repeat the *full* path, ignore,
   * link, content and root checks on the file and use only the fresh text.
   * Unrelated files avoid the expensive secret scan and SHA-256. */
  private async search(rel: string, query: string, signal: AbortSignal) {
    const queue = [rel],
      found: string[] = [];
    const matches = new Set<string>();
    let scanned = 0,
      remaining = 4 * 1024 * 1024,
      dirs = 0,
      limited = false;
    const lower = query.toLowerCase();
    // A substring or case variant can inform a later plan, but it cannot
    // by itself justify selecting a source. Only interpolate plain names.
    const identifier = /^[a-zA-Z_]\w{0,71}$/.test(query)
      ? new RegExp('(?:^|[^\\p{L}\\p{N}_$])' + query + '(?![\\p{L}\\p{N}_$])', 'u')
      : undefined;
    outer: while (queue.length && dirs++ < 24) {
      const dir = queue.shift()!;
      const { names, limited: truncated } = await this.entries(dir, signal);
      if (truncated) limited = true;
      const files: string[] = [];
      for (const name of names) {
        if (name.endsWith('/')) {
          if (queue.length < 40) queue.push(name.slice(0, -1));
          else limited = true;
        } else if (validPath(name)) files.push(name);
      }
      for (let i = 0; i < files.length;) {
        signal.throwIfAborted();
        if (scanned >= 120 || remaining <= 0 || found.length >= 16) {
          limited = true;
          break outer;
        }
        // The sum of all in-flight reservations never exceeds the remaining
        // byte budget. Parallel reads are consumed in filename order.
        const width = Math.min(6, 120 - scanned, Math.max(1, Math.floor(remaining / FILE_LIMIT)));
        const batch = files.slice(i, i + width);
        const { dir: parent, allowed } = await this.directory(dir);
        const results = await Promise.all(
          batch.map(async (name) => {
            const leaf = name.slice(name.lastIndexOf('/') + 1);
            if (!allowed(leaf)) return;
            const file = path.join(parent, leaf);
            const data = await readPlain(file, Math.min(remaining, FILE_LIMIT)).catch(() => null);
            if (!data) return;
            const hit = data.text.toLowerCase().includes(lower);
            return { bytes: Buffer.byteLength(data.text), hit };
          }),
        );
        i += batch.length;
        scanned += batch.length;
        for (const [index, r] of results.entries()) {
          signal.throwIfAborted();
          if (!r) {
            limited = true;
            continue;
          }
          remaining -= r.bytes;
          if (!r.hit) continue;
          const name = batch[index];
          const file = await this.file(name).catch(() => null);
          if (!file) {
            limited = true;
            continue;
          }
          const lines = file.text.split(/\r?\n/);
          for (let line = 0; line < lines.length; line++) {
            const offset = lines[line].toLowerCase().indexOf(lower);
            if (offset < 0) continue;
            if (identifier?.test(lines[line])) matches.add(name);
            found.push(name + ':' + (line + 1) + ' ' + lines[line].slice(Math.max(0, offset - 80), offset + 180));
            if (found.length >= 16) {
              limited = true;
              break outer;
            }
          }
        }
      }
    }
    if (limited || queue.length) return { text: found.join('\n') + '\n[scan limit]' };
    return { text: found.join('\n') || '[no match in scanned files]', matches: [...matches] };
  }

  async tool(nodeId: string, req: ReadTool, signal: AbortSignal, query?: string): Promise<ToolReply> {
    signal.throwIfAborted();
    const dir = req.path === '.' ? '' : (req.path ?? '');
    const receipt: HostTool = {
      nodeId,
      at: Date.now(),
      kind: req.kind,
      target: req.kind === 'search' ? scrubForLog((dir ? dir + '/ ' : '') + req.query) : dir || '.',
      bytes: 0,
      ok: false,
    };
    try {
      let text: string,
        source: string | undefined,
        complete = false;
      let matches: string[] | undefined;
      if (req.kind === 'list') {
        const rows = await this.entries(dir, signal);
        text = (rows.names.join('\n') || '[empty]') + (rows.limited ? '\n[scan limit]' : '');
      } else if (req.kind === 'search') ({ text, matches } = await this.search(dir, req.query, signal));
      else {
        const file = await this.file(req.path);
        if (!file) throw denied();
        receipt.explicitLine = req.line !== undefined;
        const start = (req.line ?? 1) - 1;
        if (!Number.isInteger(start) || start < 0) throw denied();
        const lines = file.text.split(/\r?\n/);
        if (start >= lines.length) throw denied();
        const profile = query && req.line === undefined ? tableFacts(lines, query, req.path, WINDOW) : undefined;
        if (profile) receipt.profiledRows = profile.records;
        const focus =
          profile ??
          (query && req.line === undefined
            ? (lookupRows(lines, query, req.path, WINDOW) ??
              (lines.length > 160 || file.text.length > WINDOW ? focusWindows(lines, query, WINDOW) : undefined))
            : undefined);
        if (focus) {
          text = focus.text;
          receipt.spans = focus.spans;
          receipt.lines = focus.count;
        } else {
          text = lines
            .slice(start, start + 160)
            .join('\n')
            .slice(0, WINDOW);
          receipt.line = start + 1;
          receipt.lines = text.split('\n').length;
          if (start + receipt.lines < lines.length || text.length >= WINDOW) text += '\n[window ends]';
          else complete = start === 0;
        }
        receipt.digest = file.hash;
        if (!start && file.text.length <= 24000) source = file.text;
      }
      signal.throwIfAborted();
      if (text.length > WINDOW + 32) text = text.slice(0, WINDOW) + '\n[window ends]';
      receipt.bytes = Buffer.byteLength(text);
      receipt.ok = true;
      return { receipt, text, source, complete, matches };
    } catch {
      signal.throwIfAborted();
      return { receipt, text: '[unavailable, ignored, non-text, or outside project]' };
    }
  }
}
