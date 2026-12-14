// Shared, pure arithmetic for the human message's popover and the speaker's input. Recompute on
// demand. No new history fields, external lookups or facts taken from another participant.
const pair = /(?<![\dA-Za-z.,+−-])(\d{1,10}(?:\.\d{1,6})?)[ \t]{0,5}(%|％|[KMG]i?B|ms|毫秒|秒|fps)[ \t]{0,6}(?:(?:上升|下降|降低|减少|增加|提高|提升|升|降|增|减|涨|跌|变)?[至到]|→|->|\bto\b)[ \t]{0,6}(\d{1,10}(?:\.\d{1,6})?)[ \t]{0,5}(%|％|[KMG]i?B|ms|毫秒|秒|fps)(?![A-Za-z\d/])/gi;
const unit = (raw: string) => raw === '％' ? '%' : raw;

function millionths(raw: string) {
  const [whole, fraction = ''] = raw.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
}

// Only a same-unit target immediately following the pair, in the same sentence. Do not
// guess which of several metrics a separate acceptance criterion or a bare number concerns.
const bound = /^[ \t]*(?:[,，、(（][ \t]*)?(?:(?:目标(?:值)?|要求|target|goal|limit)\s*[:：]?\s*)?(不超过|不高于|上限(?:为|是)?|至多|最多|不低于|下限(?:为|是)?|至少|低于|高于|小于|大于|at most|at least|no more than|no less than|less than|greater than|<=|>=|≤|≥|<|>)[ \t]*(\d{1,10}(?:\.\d{1,6})?)[ \t]{0,5}(%|％|[KMG]i?B|ms|毫秒|秒|fps)(?![A-Za-z\d/])/i;
function target(suffix: string, u: string, end: string) {
  const m = bound.exec(suffix);
  if (!m || unit(m[3]) !== u || /[\r\n]/.test(m[0])) return;
  const sign = /^(?:小于|低于|less than|<)$/i.test(m[1]) ? '<' : /^(?:大于|高于|greater than|>)$/i.test(m[1]) ? '>'
    : /^(?:不低于|下限|至少|at least|no less than|>=|≥)/i.test(m[1]) ? '≥' : '≤';
  const diff = Number(millionths(end) - millionths(m[2])) / 1e6;
  const met = sign === '<' ? diff < 0 : sign === '>' ? diff > 0 : sign === '≥' ? diff >= 0 : diff <= 0;
  return { sign, value: Number(m[2]), met, difference: diff };
}

export interface RoomChange {
  label: string; unit: string; before: number; after: number;
  difference: number; relativePercent: number | null;
  target?: { sign: string; value: number; met: boolean; difference: number };
}

export function roomChanges(text: string): RoomChange[] {
  const out: RoomChange[] = [];
  for (const m of text.matchAll(pair)) {
    const u = unit(m[2]);
    if (u !== unit(m[4])) continue;
    const before = Number(m[1]), after = Number(m[3]);
    // Use integer millionths for subtraction. The accepted numbers have up to six decimals.
    const difference = Number(millionths(m[3]) - millionths(m[1])) / 1e6;
    const relativePercent = before ? Number((difference / before * 100).toPrecision(6)) : null;
    // Short literal excerpt from the same clause. Never interpolate it into HTML, labels or instructions.
    const context = text.slice(Math.max(0, m.index - 48), m.index).split(/[,，：:。！？;；\n]/).pop()?.trim() ?? '';
    const label = context.replace(/(?:从|由|\bfrom)$/i, '').trim();
    const offset = m.index + m[0].length;
    const goal = target(text.slice(offset, offset + 128), u, m[3]);
    out.push({ before, after, unit: u, label: label.length > 28 ? '' : label, difference, relativePercent,
      ...(goal && { target: goal }) });
    if (out.length === 8) break;
  }
  return out;
}
