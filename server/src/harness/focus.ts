import { relevance } from './recall.js';

/**
 * A narrow key lookup in a long record-oriented table should not pay for
 * every row. Require a literal identifier and a lookup request. Include
 * the header, all matching records (including duplicate keys), and adjacent
 * lines. If the file looks like free prose or code, use the normal reader.
 */
export function lookupRows(lines: string[], query: string, path: string, budget: number) {
  if (
    lines.length < 12 ||
    !/\.(?:txt|csv|jsonl|ndjson|tsv|log)$/i.test(path) ||
    !/(?:\b(?:find|return|lookup|look up|which|value|what is)\b|查找|查询|找到|返回|对应|的值|哪一)/i.test(query) ||
    /(?:\b(?:all|full|entire|whole|list|duplicate|duplicates|count|across|total|audit|every|compare|calculate|average|update|fix|edit|replace|change)\b|所有|全部|完整|整张|逐行|重复|列出|合计|比较|检查全部|对比|多少|统计|总量|平均|修改|更新|修复|替换)/i.test(
      query,
    )
  )
    return;
  const ids = [
    ...new Set(
      (query.match(/[a-z0-9_]+(?:-[a-z0-9_]+)*/gi) ?? [])
        .filter((s) => s.length >= 5 && s.length <= 72 && /[a-z]/i.test(s) && (/\d/.test(s) || /-[a-z]{5,}$/i.test(s)))
        .map((s) => s.toLowerCase()),
    ),
  ];
  if (!ids.length || ids.length > 4) return;
  const matches = new Set<string>(),
    picks = new Set<number>([0]);
  const needles = ids.map((id) => new RegExp('(?:^|[^a-z0-9_-])' + id + '(?![a-z0-9_-])', 'i'));
  let tables = 0,
    body = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    body++;
    const json = /^\s*\{\s*"/.test(line) && line.trimEnd().endsWith('}');
    if (!json && line.includes('"') && line.split('"').length % 2 === 0) return; // multi-line quoted CSV
    if (json || line.split(/[\t|]/, 3).length === 3 || (/\.csv$/i.test(path) && line.split(',', 3).length === 3))
      tables++;
    for (const [iNeedle, id] of ids.entries()) {
      if (!needles[iNeedle].test(line)) continue;
      matches.add(id);
      for (let j = Math.max(0, i - 1); j <= Math.min(i + 1, lines.length - 1); j++) picks.add(j);
      if (picks.size > 18 || picks.size * 2 > lines.length) return;
    }
  }
  if (matches.size !== ids.length || tables < 8 || tables * 5 < body * 4) return;
  const label = '[all literal matches for ' + ids.join(', ') + ' with neighbors, not the full table]\n';
  const excerpt = windows(picks, lines, Math.min(budget - label.length, 3400));
  if (excerpt) return { ...excerpt, text: label + excerpt.text };
}

function windows(chosen: Set<number>, lines: string[], budget: number) {
  const spans: [number, number][] = [];
  for (const i of [...chosen].sort((a, b) => a - b)) {
    const last = spans.at(-1);
    if (last && i === last[1]) last[1] = i + 1;
    else spans.push([i + 1, i + 1]);
  }
  const text = spans
    .map(([a, b]) => '[lines ' + a + '-' + b + ' / ' + lines.length + ']\n' + lines.slice(a - 1, b).join('\n'))
    .join('\n');
  if (text.length > budget) return;
  return { text, spans, count: chosen.size };
}

/** Select literal source windows across the entire already-authorized file.
 * This is not a summary. Every returned line comes from the version recorded
 * by Workspace. A numeric line request always bypasses this selection. */
export function focusWindows(lines: string[], query: string, budget: number) {
  const rank = relevance(query);
  const anchors = new Set<number>();
  for (const m of query.matchAll(/(?:(?:\bline|#L|第)\s*|[.]\w+:)(\d{1,7})(?:\b|行)/gi)) anchors.add(Number(m[1]) - 1);
  // Keep the best few positions, not all matches in generated files. A tie
  // favors the later occurrence, but the kept windows retain source order.
  const top: { line: number; weight: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const weight = anchors.has(i) ? 1e6 : rank(line);
    if (!weight || (top.length === 10 && weight < top.at(-1)!.weight)) continue;
    const index = top.findIndex((t) => weight >= t.weight);
    top.splice(index === -1 ? top.length : index, 0, { line: i, weight });
    if (top.length > 10) top.pop();
  }
  if (!top.length) return;
  const chosen = new Set<number>();
  const centers: number[] = [];
  let left = budget - 120;
  const add = (i: number) => {
    if (i < 0 || i >= lines.length || chosen.has(i) || left < lines[i].length + 1) return;
    chosen.add(i);
    left -= lines[i].length + 1;
  };
  for (const { line } of top) {
    if (centers.some((x) => Math.abs(x - line) < 4)) continue;
    if (!centers.length && lines[line].length > left) return;
    add(line);
    if (chosen.has(line)) centers.push(line);
    if (centers.length === 4) break;
  }
  if (!centers.length) return;
  for (let distance = 1; distance <= 12; distance++) {
    for (const line of centers) {
      add(line + distance);
      if (distance <= 5) add(line - distance);
    }
  }
  return windows(chosen, lines, budget);
}
