import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import readline from 'node:readline';
import path from 'node:path';
import { dataDir } from '../files/service.js';
import type { ActivityRow, ActivitySnapshot, LedgerEntry, ProviderType } from '../protocol.js';
import { inputIncludesCacheRead, trustsCliCost } from './pricing.js';

/**
 * Traffic ledger: one line per model turn (`result` message) plus API retries / errors, appended to
 * ~/.claude-web/ledger.jsonl. Independent of the transcripts so it survives session deletion and captures
 * latency (duration_api_ms), cache hit sizes and failures that never reach a transcript.
 */
/** During a cold scan, remember only the writes which might race it. A matching line at EOF consumes
 * one pending write. Multiple legitimate rows with the same time / duration / output still count. */
class PendingAppends {
  private entries = new Map<number, LedgerEntry[]>();
  constructor(initial: LedgerEntry[]) { for (const e of initial) this.add(e); }
  add(e: LedgerEntry) {
    if (e.kind === 'gateway') return;
    const group = this.entries.get(e.ts);
    if (group) group.push(e); else this.entries.set(e.ts, [e]);
  }
  seen(e: LedgerEntry) {
    const group = this.entries.get(e.ts);
    if (!group) return;
    const line = JSON.stringify(e);
    const at = group.findIndex((pending) => JSON.stringify(pending) === line);
    if (at >= 0) group.splice(at, 1);
    if (!group.length) this.entries.delete(e.ts);
  }
  visit(f: (e: LedgerEntry) => void) {
    for (const group of this.entries.values()) for (const e of group) f(e);
  }
}
function add(map: Map<string, LedgerEntry[]>, e: LedgerEntry) {
  if (!e.sessionId) return;
  const l = map.get(e.sessionId);
  if (l) l.push(e);
  else map.set(e.sessionId, [e]);
}

function localDay(ms: number) {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400_000;
}

function countTurn(map: Map<string, ActivityRow>, e: LedgerEntry) {
  // Each accepted result counts once. Retries, gateway copies, and unsuccessful runs are not completed turns.
  if (!e?.ok || !e.sessionId || e.kind === 'gateway' || !Number.isFinite(e.ts)) return;
  const day = localDay(e.ts);
  const key = JSON.stringify([day, e.sessionId, e.model]);
  let row = map.get(key);
  if (!row) {
    row = { day, sessionId: e.sessionId, model: e.model || '', turns: 0, input: 0, read: 0, output: 0 };
    map.set(key, row);
  }
  const tokens = (v: number) => Number.isFinite(v) && v > 0 ? v : 0;
  row.turns++;
  row.input += tokens(e.input) + tokens(e.cacheRead) + tokens(e.cacheWrite);
  row.read += tokens(e.cacheRead);
  row.output += tokens(e.output);
}

export class LedgerService {
  private file = path.join(dataDir(), 'ledger.jsonl');
  private queue: LedgerEntry[] = [];
  private writing?: LedgerEntry[];
  private inFlight() { return [...(this.writing ?? []), ...this.queue]; }

  /** providerType: a session's profile type by id (index.ts reads it from meta) — decides usage / cost fix-ups. */
  constructor(private providerType?: (providerId: string) => ProviderType | undefined) {}

  private async flush() {
    if (this.writing || !this.queue.length) return;
    this.writing = this.queue;
    const chunk = this.writing.map((row) => JSON.stringify(row) + '\n').join('');
    this.queue = [];
    try {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.appendFile(this.file, chunk, 'utf8');
    } catch { /* ignore */ }
    this.writing = undefined;
    if (this.queue.length) void this.flush();
  }

  record(e: LedgerEntry) {
    this.queue.push(e);
    void this.flush();
    if (this.activityRows) countTurn(this.activityRows, e);
    else this.activityLate?.add(e);
    if (e.kind !== 'gateway') {
      if (this.bySession) add(this.bySession, e);
      else this.late?.add(e);
    }
  }

  /** A session's rows (not the gateway's), indexed once and kept up to date: history reads them for every load. */
  private bySession: Map<string, LedgerEntry[]> | null = null;
  private indexing: Promise<void> | null = null;
  private late?: PendingAppends;
  async rowsFor(sessionId: string): Promise<LedgerEntry[]> {
    if (!this.bySession) {
      this.indexing ??= (async () => {
        const pending = this.late = new PendingAppends(this.inFlight());
        const map = new Map<string, LedgerEntry[]>();
        await this.forEachRow((e) => {
          if (e.kind !== 'gateway') { add(map, e); pending.seen(e); }
        });
        pending.visit((e) => add(map, e));
        this.late = undefined;
        this.bySession = map;
      })().catch((error) => {
        this.late = undefined;
        this.indexing = null;
        throw error;
      });
      await this.indexing;
    }
    return this.bySession?.get(sessionId) ?? [];
  }

  /** Feed raw SDK messages of a session here. */
  observe(sessionId: string, m: any, providerId?: string) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'result') {
      // our own end-of-turn marker for a turn a provider / agent switch cut off (session/swap.ts): it carries no usage,
      // no model and no call — the turn's real cost, if any, was in the process that was stopped
      if (m.terminal_reason === 'aborted_swap') return;
      const u = m.usage ?? {};
      const models = m.modelUsage ? Object.keys(m.modelUsage) : [];
      const model = models[0] ?? '';
      const type = providerId ? this.providerType?.(providerId) : undefined;
      const cacheRead = u.cache_read_input_tokens ?? 0;
      const input = u.input_tokens ?? 0;
      const unknown = !!m.cost_unknown || !trustsCliCost(type, model);
      this.record({
        ts: Date.now(),
        sessionId,
        model,
        durationMs: m.duration_ms ?? 0,
        apiMs: m.duration_api_ms,
        ...(Number.isFinite(m.cw_first_token_ms) && m.cw_first_token_ms >= 0 ? { firstTokenMs: m.cw_first_token_ms } : {}),
        ...(Number.isFinite(m.cw_elapsed_ms) && m.cw_elapsed_ms >= 0 ? { elapsedMs: m.cw_elapsed_ms } : {}),
        input: inputIncludesCacheRead(type) ? Math.max(0, input - cacheRead) : input,
        output: u.output_tokens ?? 0,
        cacheRead,
        cacheWrite: u.cache_creation_input_tokens ?? 0,
        // ccb prices every model with Claude's table: meaningless for other vendors' models (0 + costUnknown)
        costUsd: unknown ? 0 : m.total_cost_usd ?? 0,
        ...(unknown ? { costUnknown: true } : {}),
        ok: !m.is_error,
        error: m.is_error ? (m.subtype ?? m.terminal_reason ?? 'error') : undefined,
        turns: m.num_turns,
        providerId,
      });
    } else if (m.type === 'system' && m.subtype === 'api_retry') {
      this.record({ ts: Date.now(), sessionId, model: '', durationMs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, ok: false, error: `retry ${m.error_status ?? ''} ${m.error ?? ''}`.trim(), providerId });
    }
  }

  // Keep only per-day totals for the start page. Do not read transcripts or send a copy of the ledger to each tab.
  private activityRows?: Map<string, ActivityRow>;
  private activityLate?: PendingAppends;
  private activityScan?: Promise<void>;

  async activity(): Promise<ActivitySnapshot> {
    if (!this.activityRows) {
      this.activityScan ??= (async () => {
        const totals = new Map<string, ActivityRow>();
        if (this.indexing) await this.indexing;
        if (this.bySession) {
          for (const list of this.bySession.values()) for (const e of list) countTurn(totals, e);
        } else {
          const pending = this.activityLate = new PendingAppends(this.inFlight());
          await this.forEachRow((e) => { countTurn(totals, e); pending.seen(e); });
          pending.visit((e) => countTurn(totals, e));
          this.activityLate = undefined;
        }
        this.activityRows = totals;
      })().catch((error) => {
        this.activityLate = undefined;
        this.activityScan = undefined;
        throw error;
      });
      await this.activityScan;
    }
    return { today: localDay(Date.now()), rows: Array.from(this.activityRows!.values(), (row) => ({ ...row })) };
  }

  private async forEachRow(visit: (e: LedgerEntry) => void) {
    try {
      const rl = readline.createInterface({ input: createReadStream(this.file, 'utf8'), crlfDelay: Infinity });
      for await (const line of rl) {
        if (!line) continue;
        let e: LedgerEntry;
        try { e = JSON.parse(line); } catch { continue; }
        if (e && typeof e === 'object') visit(e);
      }
    } catch (e: any) { if (e?.code !== 'ENOENT') throw e; }
  }

  async list(days = 7, sessionId?: string): Promise<LedgerEntry[]> {
    const since = Date.now() - days * 86400_000;
    const out: LedgerEntry[] = [];
    await this.forEachRow((e) => {
      if (e.ts >= since && (!sessionId || e.sessionId === sessionId)) out.push(e);
    }).catch(() => { /* unreadable ledger */ });
    return out;
  }

  async exportCsv(days = 30): Promise<string> {
    const rows = await this.list(days);
    const head = ['time', 'sessionId', 'provider', 'model', 'ok', 'error', 'durationMs', 'apiMs', 'firstTokenMs', 'elapsedMs', 'input', 'output', 'cacheRead', 'cacheWrite', 'costUsd', 'turns', 'source', 'gatewayMember', 'switches'];
    const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [head.join(','), ...rows.map((r) => [new Date(r.ts).toISOString(), r.sessionId, r.providerId ?? 'claude', r.model, r.ok, r.error, r.durationMs, r.apiMs, r.firstTokenMs, r.elapsedMs, r.input, r.output, r.cacheRead, r.cacheWrite, r.costUsd, r.turns, r.kind ?? 'session', r.gateway?.member, r.gateway?.switches].map(esc).join(','))];
    const dir = path.join(dataDir(), 'exports');
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `ledger-${new Date().toISOString().slice(0, 10)}.csv`);
    await fs.writeFile(file, '﻿' + lines.join('\n'), 'utf8');
    return file;
  }
}
