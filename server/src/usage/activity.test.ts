
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { LedgerService } from './ledger.js';
import type { LedgerEntry } from '../protocol.js';

const row: LedgerEntry = {
  ts: new Date(2026, 8, 4, 0, 0).getTime(), sessionId: 'xyz', model: 'sonnet', durationMs: 432,
  input: 12, output: 14, cacheRead: 788, cacheWrite: 200, costUsd: 0, ok: true,
};
const day = Date.UTC(2026, 8, 4) / 86_400_000;
async function testLedger(run: (service: LedgerService, file: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cw-ledger-'));
  const file = path.join(dir, 'ledger');
  const service = new LedgerService();
  Reflect.set(service, 'file', file);
  try {
    await run(service, file);
  } finally {
    await vi.waitFor(() => expect(Reflect.get(service, 'writing')).toBeUndefined());
    await fs.rm(dir, { recursive: true, force: true });
  }
}

describe('start page activity', () => {
  it('counts completed local turns, never gateway copies or retries, and uses civil days', () => testLedger(async (l, file) => {
    await fs.writeFile(file, '[\n' + [row, { ...row, ts: row.ts - 1 }, { ...row, kind: 'gateway' }, { ...row, ok: false }, { ...row, ts: row.ts + 1 }].map((r) => JSON.stringify(r)).join('\n') + '\n');
    const before = await l.activity();
    expect(before.rows).toEqual([
      { day, sessionId: 'xyz', model: 'sonnet', turns: 2, input: 2000, read: 1576, output: 28 },
      { day: day - 1, sessionId: 'xyz', model: 'sonnet', turns: 1, input: 1000, read: 788, output: 14 },
    ]);
    l.record(row);
    l.record({ ...row, model: 'other' });
    expect((await l.activity()).rows.map((e) => e.turns)).toEqual([3, 1, 1]);
    expect(before.rows[0].turns).toBe(2);
  }));

  it.each([false, true])('merges in-flight appends during a cold scan once (sessions first = %s)', (sessions) => testLedger(async (l) => {
    l.record(row);
    l.record({ ...row, ts: row.ts + 1 });
    const indexing = sessions ? l.rowsFor('xyz') : null;
    const a = l.activity(), b = l.activity();
    l.record({ ...row, ts: row.ts + 2 });
    for (const result of await Promise.all([a, b])) expect(result.rows[0]?.turns).toBe(3);
    if (indexing) expect(await indexing).toHaveLength(3);
  }));

  it('can retry after the file becomes readable', () => testLedger(async (l, file) => {
    await fs.mkdir(file);
    await expect(l.activity()).rejects.toThrow();
    await fs.rmdir(file);
    await fs.writeFile(file, JSON.stringify(row) + '\n');
    expect((await l.activity()).rows[0]?.turns).toBe(1);
  }));
});
