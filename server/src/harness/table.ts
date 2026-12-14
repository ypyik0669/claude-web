/** A delegated schema check should not have to count thousands of values in
 * a shortened excerpt. Compute column statistics on the already authorized
 * bytes. Decline malformed or ambiguous inputs rather than silently skipping
 * records. Raw line reads are still available for any other question. */
export function asksForSchema(q: string) {
  return (
    /\b(?:schema|column names?|field names?|unique(?:ness)?|duplicate(?:s| keys?)?|distinct)\b|字段名|表结构|列名|唯一性?|重复(?:项|键|记录|值)/iu.test(
      q,
    ) &&
    !/\b(?:edit|replace|update|modify|delete|fix|each row|all rows|full file|every row|sum|average)\b|修改|更新|删除|逐行|全文|平均|合计/iu.test(
      q,
    )
  );
}

type Cell = string | number | null | boolean;

export function jsonRow(line: string) {
  // Reject duplicate object keys (including escaped equivalents), mixed
  // records, nested values and lossy integer conversion.
  let row: Record<string, Cell>;
  try {
    row = JSON.parse(line);
  } catch {
    return;
  }
  if (!row || typeof row !== 'object' || Array.isArray(row)) return;
  const pairs = Object.entries(row);
  // JSON.parse loses the distinction between 1 and 1.0000000000000001
  // (and underflows very small exponents to zero). Do not certify either
  // one from a rounded Number. Strings, including escaped text, are opaque.
  const fields = line.replace(/"(?:[^"\\]|\\.)*"/g, '');
  if (/\.|\d[eE]|-0\b/.test(fields)) return;
  const colons = fields.match(/:/g)?.length;
  if (!pairs.length || pairs.length > 32 || pairs.length !== colons) return;
  if (
    pairs.some(
      ([k, v]) =>
        !k ||
        k.length > 80 ||
        (v !== null && typeof v === 'object') ||
        (typeof v === 'number' && !Number.isSafeInteger(v)),
    )
  )
    return;
  return pairs;
}

function delimited(s: string, sep: string) {
  // Only one physical line per record. No trimming of cells or header names.
  const cells: string[] = [];
  let i = 0;
  for (;;) {
    let value = '';
    if (s[i] === '"') {
      i++;
      for (;;) {
        const end = s.indexOf('"', i);
        if (end < 0) return;
        value += s.slice(i, end);
        i = end + 1;
        if (s[i] !== '"') break;
        value += '"';
        i++;
      }
    } else {
      const end = s.indexOf(sep, i);
      value = s.slice(i, end < 0 ? undefined : end);
      if (value.includes('"')) return;
      i = end < 0 ? s.length : end;
    }
    cells.push(value);
    if (cells.length > 32) return;
    if (i === s.length) return cells;
    if (s[i++] !== sep) return;
  }
}

/** Bounded, synchronous scan. The caller must discard its accumulators if
 * any record is rejected, including records after a match. */
export function scanRows(lines: string[], path: string, visit: (row: [string, Cell][], line: number) => boolean) {
  if (!lines.length || lines.length > 12000 || !/\.(?:jsonl|ndjson|txt|csv|tsv)$/i.test(path)) return;
  const sep = /\.csv$/i.test(path) ? ',' : /\.tsv$/i.test(path) ? '\t' : undefined;
  if (lines.some((line) => /[\r\n]/.test(line))) return;
  const data = lines.map((s, i) => ({ s, i })).filter(({ s }) => s.trim().length);
  if (data.length < 2) return;
  const samples = new Set<number>();
  let header: string[] | undefined;
  if (sep) {
    const first = data.shift()!;
    header = delimited(first.s, sep);
    if (
      !header ||
      header.length < 2 ||
      header.some((k) => !k.trim() || k.length > 80) ||
      new Set(header).size !== header.length
    )
      return;
    samples.add(first.i);
  } else if (/\.txt$/i.test(path)) {
    // Keep optional plain-text captions visible and outside the row count.
    for (const edge of ['start', 'end']) {
      if (!data.length) return;
      const { s, i } = edge === 'start' ? data[0] : data.at(-1)!;
      if (/^[^{}[\]"\\\t]{1,160}$/u.test(s)) {
        samples.add(i);
        if (edge === 'start') data.shift();
        else data.pop();
      }
    }
  }
  if (!data.length) return;
  for (const { s, i } of data) {
    let pairs: [string, Cell][] | undefined;
    if (sep && header) {
      const values = delimited(s, sep);
      if (values?.length !== header.length) return;
      pairs = header.map((key, i) => [key, values[i]]);
    } else pairs = jsonRow(s);
    if (!pairs || !visit(pairs, i + 1)) return;
  }
  return { data, samples };
}

export function tableFacts(lines: string[], query: string, path: string, budget: number) {
  if (lines.length < 12 || !asksForSchema(query)) return;
  const cols = new Map<
    string,
    { values: Map<Cell, number>; present: number; blank: number; repeated?: [number, number] }
  >();
  const scan = scanRows(lines, path, (pairs, line) => {
    for (const [name, value] of pairs) {
      let col = cols.get(name);
      if (!col) {
        if (cols.size >= 32) return false;
        cols.set(name, (col = { values: new Map(), present: 0, blank: 0 }));
      }
      col.present++;
      if (value === null || value === '') col.blank++;
      const first = col.values.get(value);
      if (first === undefined) col.values.set(value, line);
      else col.repeated ??= [first, line];
    }
    return true;
  });
  if (!scan || scan.data.length < 10) return;
  const { data, samples } = scan;
  const facts = [...cols].map(([column, c]) => ({
    column,
    distinct: c.values.size,
    missing: data.length - c.present,
    emptyOrNull: c.blank,
    firstRepeatedLines: c.repeated,
  }));
  const label =
    '[Computed over ' +
    data.length +
    ' records, lines ' +
    (data[0].i + 1) +
    '-' +
    (data.at(-1)!.i + 1) +
    '. Exact case-sensitive values per column, missing fields excluded. Sample lines follow. Request a line to read source.]\n';
  samples.add(data[0].i);
  samples.add(data.at(-1)!.i);
  const spans: [number, number][] = [...samples].sort((a, b) => a - b).map((i) => [i + 1, i + 1]);
  const text = label + JSON.stringify(facts) + '\n' + spans.map(([n]) => n + ' ' + lines[n - 1]).join('\n');
  const original = lines.reduce((n, s) => n + s.length, 0);
  if (text.length * 2 > original || text.length > Math.min(budget, 3200)) return;
  return { text, spans, count: samples.size, records: data.length };
}
