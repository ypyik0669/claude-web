/** Bounded extractive context, shared by the speaker and graph. No model,
 * persistence, credentials or cross-room index. The caller owns trust boundaries:
 * never run this on user instructions, approvals or private persona fields. */
const common = new Set(
  'the a an and is on or to as we of in at this our it which what all keep these those check for by are from into can would with how that please have has should your you tell about earlier give now any does must why only can its when from their'.split(
    ' ',
  ),
);
const han = /[\u3400-\u9fff]/u;

export type Relevance = (text: string) => number;

/** Match paths, identifiers, numbers and overlapping CJK pairs. Score presence
 * once per term, never frequency. Exact anchors (a test name, a ticket, a
 * threshold) win against many mentions of a generic word. */
export function relevance(query: string): Relevance {
  const terms = new Map<string, number>();
  const goal = query.length > 2400 ? query.slice(0, 1200) + ' ' + query.slice(-1200) : query;
  for (const [w] of goal.toLowerCase().matchAll(/[\u3400-\u9fff]+|[\p{L}\p{N}_][\p{L}\p{N}_./-]*/gu)) {
    if (han.test(w)) {
      for (let i = 1; i < w.length; i++) terms.set(w.slice(i - 1, i + 1), 1);
    } else {
      const t = w.replace(/[./-]+$/, '').slice(0, 96);
      if ((t.length < 2 && !/\d/.test(t)) || common.has(t)) continue;
      terms.set(t, /[._/\d-]/.test(t) ? 8 : t.length > 4 ? 4 : 2);
    }
  }
  const keys = [...terms].sort((a, b) => b[1] - a[1]).slice(0, 18);
  if (!keys.length) return () => 0;
  return (text) => {
    const lower = text.toLowerCase();
    let score = 0;
    for (const [s, weight] of keys) if (lower.includes(s)) score += weight;
    return score;
  };
}

// Include negation and counterexamples even if the topic was only named on
// the preceding line. Avoid cutting through surrogate pairs in the display.
const constraint =
  /(?:\b(?:not|never|must|blocked|fail(?:ed|ure|ing)?|error|unless|instead|assert|expected|actual|regression|cannot|limit)\b|[<>=≤≥]\s*\d|\d\s*(?:ms|mi?b|%|fps)|\u4e0d|\u5fc5\u987b|\u7981\u6b62|\u9650\u5236|\u5931\u8d25|\u53cd\u4f8b|\u4f46\u662f|\u672a\u8fbe\u6807)/iu;
const cut = (s: string, end: number) => end - (end > 0 && end < s.length && /[\ud800-\udbff]/.test(s[end - 1]) ? 1 : 0);

/** Small inputs are byte-identical. Preserve order, the setup, the conclusion,
 * and the most relevant supporting passages. All gaps are visible. */
export function excerpt(text: string, limit: number, score: Relevance): string {
  if (text.length <= limit) return text;
  if (limit < 2) return limit > 0 ? '…' : '';
  if (limit < 100) return text.slice(0, cut(text, limit - 1)) + '…';
  // Keep enough room for first and last, and leave a budget for middle evidence.
  const width = Math.min(260, Math.floor((limit - 12) / 3));
  const spans: { start: number; end: number; weight: number }[] = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + width, text.length);
    if (end < text.length) {
      const start = i + Math.floor(width / 2);
      for (let j = end - 1; j >= start; j--) {
        if (/[\n。！？]/.test(text[j]) || (text[j] === '.' && text[j + 1] === ' ')) {
          end = j + 1;
          break;
        }
      }
    }
    end = cut(text, end);
    const section = text.slice(i, end);
    spans.push({
      start: i,
      end,
      weight:
        i === 0 || end === text.length
          ? Infinity
          : score(text.slice(Math.max(0, i - 26), end + 26)) + (constraint.test(section) ? 12 : 0) + i / text.length,
    });
    i = end;
  }
  const keep: typeof spans = [];
  let left = limit;
  for (const span of spans.sort((a, b) => b.weight - a.weight)) {
    const size = span.end - span.start + 3;
    if (size <= left) {
      keep.push(span);
      left -= size;
    }
  }
  let last = 0;
  return keep
    .sort((a, b) => a.start - b.start)
    .map(({ start, end }) => {
      const gap = start === last ? '' : '\n…\n';
      last = end;
      return gap + text.slice(start, end);
    })
    .join('');
}

/** Keep exact quotations and provenance separate from this list. Avoid
 * filling all positions with repeated status pings. */
export function recall<T extends { author: string; human: boolean; summary: boolean; text: string }>(
  entries: readonly T[],
  score: Relevance,
  budget: number,
  count: number,
): T[] {
  const seen = new Set<string>();
  const ranked: { i: number; item: T; weight: number }[] = [];
  let newestUser = true,
    newestConclusion = true;
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i];
    const key = JSON.stringify([item.author, item.human, item.summary]) + item.text;
    if (seen.has(key)) continue;
    seen.add(key);
    const lastUser = newestUser && item.human;
    const lastConclusion = newestConclusion && item.summary;
    if (item.human) newestUser = false;
    if (item.summary) newestConclusion = false;
    const matches = score(item.text);
    const recency = 10 / (entries.length - i);
    const weight = lastUser
      ? 1000
      : i === entries.length - 1
        ? 900
        : matches * (item.human ? 2 : 1) + (lastConclusion ? 6 : 0) + recency + (item.human ? 1 : 0);
    ranked.push({ i, item, weight });
  }
  const chosen = ranked.sort((a, b) => b.weight - a.weight).slice(0, count);
  // Start everyone with a fair share, then spend the residue on long items in
  // priority order. Keep the chronological order when emitting the prompt.
  const minimum = Math.floor(budget / Math.max(1, chosen.length));
  let remaining = budget - chosen.reduce((s, r) => s + Math.min(r.item.text.length, minimum), 0);
  for (const r of chosen) {
    const extra = Math.min(Math.max(0, r.item.text.length - minimum), remaining);
    remaining -= extra;
    if (minimum + extra < r.item.text.length)
      r.item = { ...r.item, text: excerpt(r.item.text, minimum + extra, score) };
  }
  return chosen.sort((a, b) => a.i - b.i).map((r) => r.item);
}
