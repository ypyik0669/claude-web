import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { tr } from '../i18n/index.js';
import { runSummary } from './live.js';
import type { OrchRun, OrchRunSummary } from './types.js';

const fileId = /^[a-f0-9]{24}$/;
const closed = (s: string) => s === 'done' || s === 'cancelled' || s === 'failed';
const cached = z.strictObject({
  stamp: z.string().max(256),
  summary: z.strictObject({
    id: z.string().regex(fileId),
    workflowId: z.literal('host'),
    name: z.string().max(64),
    cwd: z.string().max(8192),
    revision: z.int().nonnegative(),
    state: z.enum(['done', 'failed', 'cancelled']),
    startedAt: z.number(),
    finishedAt: z.number().optional(),
    total: z.int().min(1).max(64),
    done: z.int().nonnegative().max(64),
    waiting: z.literal(0),
  }),
});
type IndexEntry = { stamp: string; summary: OrchRunSummary };
const missing = () => new Error(tr('运行记录不存在'));
const limit = 8;
const maxIndexBytes = 8 * 1024 * 1024;
const MAX_IN_MEMORY = 2 * 1024 * 1024;
export async function fileStamp(file: string) {
  const s = await fs.lstat(file);
  if (!s.isFile()) throw missing();
  return [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join('/');
}

/** Only finished, immutable host runs are eligible. Neither pending approvals
 * nor legacy workflows with retained worktrees are ever evicted. The cache
 * contains index rows only, can be deleted and cannot resume any operation.
 * Cold details come from the original file and are never made actionable. */
export class HostHistory {
  private rows = new Map<string, IndexEntry>();
  private recent = new Map<string, { run: OrchRun; size: number }>();
  private reads = new Map<string, Promise<OrchRun>>();
  private bytes = 0;
  private dirty = false;
  private persisted = false;
  private writes = Promise.resolve();
  private get index() {
    return path.join(this.dir, '.host-history-v1');
  }
  constructor(private dir: string) {}
  static eligible(run: OrchRun) {
    return (
      !!run.host &&
      run.host.version === 1 &&
      run.workflowId === 'host' &&
      fileId.test(run.id) &&
      !run.baseBranch &&
      closed(run.state) &&
      !run.host.gate &&
      !run.host.paused &&
      run.workflow.every((n) => n.kind === 'host' && Object.hasOwn(run.nodes, n.id)) &&
      Object.values(run.nodes).every(
        (n) => !n.worktrees?.length && !n.candidates?.length && !n.retained?.length && n.state !== 'waiting',
      )
    );
  }

  /** Reuse the index only for unchanged ordinary files that still exist.
   * Replaced, missing, active and malformed records go through normal recovery. */
  async restore(files: string[]) {
    let raw: unknown;
    try {
      const s = await fs.lstat(this.index);
      if (!s.isFile() || s.size > maxIndexBytes) return;
      this.persisted = true;
      raw = JSON.parse(await fs.readFile(this.index, 'utf8'));
    } catch {
      return;
    }
    if (!Array.isArray(raw)) return;
    const exists = new Set(files);
    for (let i = 0; i < raw.length; i += 12) {
      await Promise.all(
        raw.slice(i, i + 12).map(async (entry: unknown) => {
          const result = cached.safeParse(entry);
          if (!result.success) return;
          const { summary, stamp } = result.data;
          const f = summary.id + '.json';
          if (!exists.has(f)) return;
          try {
            if ((await fileStamp(path.join(this.dir, f))) === stamp) this.rows.set(summary.id, result.data);
          } catch {
            /* let the normal loader decide */
          }
        }),
      );
    }
    if (this.rows.size !== raw.length) this.dirty = true;
  }
  has(id: string) {
    return this.rows.has(id);
  }
  list() {
    return Array.from(this.rows.values(), (r) => ({ ...r.summary }));
  }
  remember(run: OrchRun, stamp: string) {
    if (!HostHistory.eligible(run)) return false;
    this.rows.set(run.id, { stamp, summary: runSummary(run) });
    this.dirty = true;
    this.keep(run, stamp);
    return true;
  }
  private keep(run: OrchRun, stamp: string) {
    const size = Number(stamp.split('/')[2]);
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_IN_MEMORY || this.recent.has(run.id)) return;
    while (this.recent.size >= limit || this.bytes + size > MAX_IN_MEMORY) {
      const key = this.recent.keys().next().value;
      if (!key) break;
      this.evict(key);
    }
    this.recent.set(run.id, { run, size });
    this.bytes += size;
  }
  private evict(id: string) {
    const entry = this.recent.get(id);
    if (!entry) return;
    this.bytes -= entry.size;
    this.recent.delete(id);
  }
  hot(id: string) {
    return this.recent.get(id)?.run;
  }
  detail(id: string) {
    const cached = this.hot(id);
    if (cached) return cached;
    const row = this.rows.get(id);
    if (!row) throw missing();
    const same = this.reads.get(id);
    if (same) return same;
    const file = path.join(this.dir, id + '.json');
    const pending = (async () => {
      try {
        if ((await fileStamp(file)) !== row.stamp) throw missing();
        const run = JSON.parse(await fs.readFile(file, 'utf8')) as OrchRun;
        if (
          run.id !== id ||
          !HostHistory.eligible(run) ||
          run.state !== row.summary.state ||
          run.host?.revision !== row.summary.revision ||
          this.rows.get(id) !== row
        )
          throw missing();
        this.keep(run, row.stamp);
        return run;
      } catch {
        throw missing();
      }
    })().finally(() => this.reads.delete(id));
    this.reads.set(id, pending);
    return pending;
  }
  remove(id: string) {
    if (!this.rows.delete(id)) return;
    this.evict(id);
    this.dirty = true;
  }
  flush() {
    if (!this.dirty) return this.writes;
    this.dirty = false;
    this.writes = this.writes.then(async () => {
      const tmp = this.index + '.' + randomBytes(8).toString('hex') + '.tmp';
      try {
        if (this.rows.size < limit) {
          if (this.persisted) await fs.rm(this.index, { force: true });
          this.persisted = false;
          return;
        }
        const body = JSON.stringify([...this.rows.values()]);
        if (Buffer.byteLength(body) > maxIndexBytes) {
          await fs.rm(this.index, { force: true });
          this.persisted = false;
          return;
        }
        await fs.writeFile(tmp, body, { flag: 'wx', mode: 0o600 });
        await fs.rename(tmp, this.index);
        this.persisted = true;
      } catch {
        this.dirty = true;
        await fs.rm(tmp, { force: true }).catch(() => {});
      }
    });
    return this.writes;
  }
}
