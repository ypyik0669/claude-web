import type { HostCall, HostState, OrchRun } from '@shared';
import { tr } from '@/i18n';

function count(n: unknown) {
  return typeof n === 'number' && n >= 0 && Number.isSafeInteger(n) ? n : 0;
}

/** Read tokens over input tokens, never the average of per-request ratios.
 * A server may report total tokens but omit cache fields. Show its tokens,
 * exclude it from the cache denominator, and explicitly report coverage. */
export function callUsage(calls: HostCall[]) {
  let input = 0,
    output = 0,
    read = 0,
    written = 0,
    coveredInput = 0,
    covered = 0,
    known = 0,
    durationMs = 0,
    failed = 0;
  for (const c of calls) {
    durationMs += count(c.durationMs);
    if (c.status === 'interrupted' || c.status === 'failed') failed++;
    const u = c.usage;
    if (!u) continue;
    const n = count(u.input) + count(u.cacheWrite) + count(u.cacheRead);
    input += n;
    output += count(u.output);
    if (u.unknown || c.status === 'started') continue;
    known++;
    // Older receipts retain a positive cache read, but do not disambiguate
    // a missing field from an explicit 0.
    if (n > 0 && (u.cacheUnknown === false || (u.cacheUnknown == null && u.cacheRead > 0))) {
      covered++;
      coveredInput += n;
      read += count(u.cacheRead);
      written += count(u.cacheWrite);
    }
  }
  const percent = coveredInput ? Math.floor((10000 * read) / coveredInput) / 100 : null;
  return {
    calls: calls.length,
    failed,
    known,
    input,
    output,
    covered,
    coveredInput,
    read,
    written,
    percent,
    durationMs,
  };
}

/** Match the detailed panel. A missing counter and a reported zero differ. */
export function usageTitle(calls: HostCall[]): string {
  if (!calls.length) return tr('未调用模型');
  const u = callUsage(calls);
  if (u.known !== u.calls) return tr('部分用量未知');
  if (u.covered === u.calls)
    return tr('输入 {input}，输出 {output}，缓存读取 {read}，缓存写入 {write}', {
      input: u.input,
      output: u.output,
      read: u.read,
      write: u.written,
    });
  const total = tr('输入 {input} · 输出 {output}，包含缓存', { input: u.input, output: u.output });
  if (!u.covered) return total + ' · ' + tr('未报告缓存');
  return [
    total,
    tr('{n}/{total} 次有缓存数据', { n: u.covered, total: u.calls }),
    tr('读取 {read} / 输入 {total} Token', { read: u.read, total: u.coveredInput }),
  ].join(' · ');
}

export function afterFirstPerModel(calls: HostCall[]) {
  const seen = new Set<string>();
  return calls.filter((c) => {
    if (seen.has(c.pin)) return true;
    if (c.status === 'ok') seen.add(c.pin);
    return false;
  });
}

export function byProfile(h: HostState) {
  const profiles = [h.profile, h.reviewer, ...(h.branches ?? []).map((b) => b.profile)];
  const groups = new Map<string, HostCall[]>();
  for (const call of h.calls) {
    const group = groups.get(call.pin) ?? [];
    group.push(call);
    groups.set(call.pin, group);
  }
  return [...groups].map(([pin, calls], i) => {
    const p = profiles.find((profile) => profile?.pin === pin);
    return {
      num: i + 1,
      title: p?.model ?? '',
      provider: p?.name ?? '',
      u: callUsage(calls),
      warm: callUsage(afterFirstPerModel(calls)),
    };
  });
}

/** Construct this from an allowlist, never redact a full run via regex.
 * IDs, path names, timestamps, model/endpoint names, decisions, gate tokens,
 * messages, repository content, arguments and response text are all private. */
export function anonymousStats(run: OrchRun, h: HostState, now = Date.now()) {
  const numberById = new Map(run.workflow.map((s, i) => [s.id, i + 1]));
  const pins = new Map([...new Set(h.calls.map((c) => c.pin))].map((p, i) => [p, i + 1]));
  return {
    version: 1,
    finished: run.state === 'done',
    edit: h.mode === 'edit',
    repairs: count(h.repairs),
    elapsedMs: count(h.elapsedMs) + (run.state === 'running' && count(h.activeAt) ? count(now - h.activeAt!) : 0),
    localReview: !!h.proof,
    profiledRecords: h.tools.reduce((n, t) => n + count(t.profiledRows), 0),
    all: callUsage(h.calls),
    afterFirst: callUsage(afterFirstPerModel(h.calls)),
    reads: h.tools.filter((t) => t.kind === 'read' && t.ok).length,
    shared: h.tools.filter((t) => t.ok && t.shared).length,
    checks: h.checks.map((c) => ({ ok: c.ok === true, durationMs: count(c.durationMs) })),
    steps: run.workflow.map((s) => ({
      dependencies: s.dependsOn.map((id) => numberById.get(id) ?? 0),
      modelCalls: h.calls
        .filter((c) => c.nodeId === s.id)
        .map((c) => ({ profile: pins.get(c.pin), ...callUsage([c]) })),
    })),
  };
}
