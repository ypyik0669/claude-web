import { staticFact } from './facts.js';
import { jsonRow, scanRows } from './table.js';

/** A strict, optional verifier for plain value questions. It cannot grant
 * access to a file, select a model, write, or run any project code. Parse
 * the complete request. Unrecognized phrasing falls back to normal review.
 * Only coordinates, not the selected values, can enter a proof receipt. */
type Check = { matches: boolean; line?: number; kind: 'cell' | 'expression' };

const field = String.raw`([\p{L}_][\p{L}\p{N}_-]{0,63})`;
const value = String.raw`([\p{L}\p{N}_][\p{L}\p{N}_.-]{0,95})`;
const forward = new RegExp(
  '^for\\s+(?:the\\s+)?' +
    field +
    '(?:\\s+(?:is\\s+)?|\\s*[=:]\\s*)' +
    value +
    ',?\\s+(?:give|find|get|print|return|show|output)\\s+(?:only\\s+)?(?:(?:its|the)\\s+)?' +
    field +
    '$',
  'iu',
);
const reverse = new RegExp(
  '^(?:what is|give|find|get|print|return|show|output)\\s+(?:only\\s+)?(?:the\\s+)?' +
    field +
    '\\s+(?:of|for|where)\\s+(?:the\\s+)?' +
    field +
    '(?:\\s+(?:is\\s+)?|\\s*[=:]\\s*)' +
    value +
    '$',
  'iu',
);
const zh =
  /^(?:查询|查找|找到|查出|返回|给出|取|核对)?\s*(?:当前\s+)?\s*([\p{L}_][\p{L}\p{N}_-]{0,63})\s*(?:为|等于|是|=|：|:)\s*([\p{L}\p{N}_][\p{L}\p{N}_.-]{0,95})\s*的\s*([\p{L}_][\p{L}\p{N}_-]{0,63}?)(?:\s*是多少)?$/u;

function cellQuestion(q: string) {
  const m = forward.exec(q) ?? zh.exec(q);
  if (m) return { key: m[1], id: m[2], field: m[3] };
  const reversed = reverse.exec(
    q.replace(/^(what is|find|get|return|give|print|output|show)\s+((?:only\s+)?(?:the\s+)?)current\s+/iu, '$1 $2'),
  );
  if (reversed) return { key: reversed[2], id: reversed[3], field: reversed[1] };
}

function question(goal: string, path: string) {
  if (goal.length > 420 || goal.includes('\0') || goal.split(path).length !== 2) return;
  const q = goal
    .replace(/[\x60]([^\x60\r\n]+)[\x60]/gu, '$1')
    .replace(path, '\0')
    .trim();
  const body = q.match(
    /^(?:(?:read|in|from|open|using|check)\s+\0(?:\s*[,.:]|\s+)|(?:读取|在|从|打开|查看)\s*\0\s*(?:中|里)?\s*[,，。:：]?)\s*(.+)$/iu,
  )?.[1];
  if (!body) return;
  return body
    .replace(/[.?。？!]$/u, '')
    .replace(
      /(?:[.,?]\s*(?:your answer must contain|respond with|return|give|output|show|print|answer with)\s+only\s+(?:the\s+)?(?:requested\s+)?(?:value|answer|number|result|string)|[，,。？]\s*(?:请)?只(?:需|要)?(?:回复|给出|输出|返回)(?:该|对应的?|最终)?(?:值|结果|答案|数字))$/iu,
      '',
    )
    .trim();
}

/** Single top-level scalar, optional explicit null substitution. Refuse
 * missing fields, duplicate keys, nested objects and additional tasks. */
function jsonQuestion(q: string) {
  // An optional exclusion can name another field, but never qualify
  // the asked-for field. It is not itself a source of facts.
  const exclusion = q.match(
    /(?:[.]\s*(?:do not use|ignore)\s+(?:the\s+)?([a-z_][\w-]{0,63})(?:\s+value)?|[。；，,]\s*(?:不采用|不要使用|忽略)\s*([a-z_][\w-]{0,63}))$/iu,
  );
  const except = exclusion?.[1] ?? exclusion?.[2];
  const body = exclusion ? q.slice(0, exclusion.index).trim() : q;
  const [request, ...tail] = body.split(/[.。;；?？]\s*/u);
  if (!request || tail.length > 2) return;
  const en = request.match(
    /^(?:return|give|show|print|output|find|get|what is)(?:\s+only)?(?:\s+the)?(?:\s+value\s+of)?\s+([a-z_][\w-]{0,63})(?:\s+(?:value|field))?$/i,
  );
  const zh = request.match(
    /^(?:查找|查询|给出|返回|只返回|只输出|只给出|读取)?\s*([a-z_][\w-]{0,63})\s*(?:字段\s*)?(?:的|实际)?(?:值(?:是什么|是多少)?)?$/iu,
  );
  const field = (en ?? zh)?.[1];
  if (!field || except?.toLowerCase() === field.toLowerCase()) return;
  // Require a request, not just an isolated field name or conditional.
  if (!en && request === field) return;
  if (!tail.length) return { field };
  const [condition, otherwise] = tail;
  if (
    otherwise != null &&
    !/^(?:否则只返回(?:字段)?值|otherwise (?:return|print) only (?:the )?value)$/iu.test(otherwise)
  )
    return;
  const fallback =
    condition.match(
      /^(?:if|when)\s+(?:it is\s+)?null[,\s]+(?:return|give|print|output)\s+(?:only\s+)?([a-z0-9_-]{1,64})$/i,
    ) ??
    condition.match(
      /^(?:没有记录时|为空时|若为\s*null\s*则|如果是\s*null\s*则?)\s*[,，]?\s*(?:只返回|返回|只输出|输出)\s*([a-z0-9_-]{1,64})$/iu,
    );
  if (fallback) return { field, onNull: fallback[1] };
}

// A null rule is not a value stored in the source. Keep this distinction
// visible to a reviewer, who must compare the actual draft separately.
export function fieldCheck(goal: string, path: string, source: string) {
  if (!/\.json$/i.test(path) || source.length > 24000) return;
  const q = question(goal, path);
  if (!q) return;
  const spec = jsonQuestion(q);
  if (!spec) return;
  const pairs = jsonRow(source);
  if (!pairs) return;
  const actual = pairs.find(([key]) => key === spec.field);
  if (!actual || pairs.some(([key]) => key !== spec.field && key.toLowerCase() === spec.field.toLowerCase())) return;
  const value = actual[1] === null ? spec.onNull : String(actual[1]);
  if (!value || !/^[\p{L}\p{N}_.+-]{1,128}$/u.test(value)) return;
  return { field: spec.field, raw: actual[1], ifNull: spec.onNull, value };
}

type Literal = Omit<Check, 'matches'> & { value: string };

async function resolve(goal: string, path: string, source: string): Promise<Literal | undefined> {
  const q = question(goal, path);
  if (!q) return;
  if (/\.[cm]?js$/i.test(path)) {
    // Pure numeric or boolean expressions only. Broader code questions still
    // need independent reasoning and the usual review.
    const expr = q.match(
      /^(?:evaluate|what is|return(?: only)?(?: the result of)?|求|计算|返回)\s*([a-z_$][\w$]*\s*\([\s\d,.-]*\))(?:\s*的结果)?$/iu,
    )?.[1];
    if (!expr) return;
    const fact = await staticFact('evaluate ' + expr, path, source);
    if (!fact || !['number', 'boolean'].includes(typeof JSON.parse(fact.result))) return;
    return { kind: 'expression', value: fact.result };
  }
  if (/\.json$/i.test(path)) {
    const match = fieldCheck(goal, path, source);
    if (match) return { kind: 'cell', value: match.value };
    return;
  }
  const spec = cellQuestion(q);
  if (!spec || spec.field === spec.key) return;
  let found: string | undefined, line: number | undefined;
  const lines = source.split(/\r?\n/);
  const scanned = scanRows(lines, path, (pairs, n) => {
    const row = new Map(pairs);
    const id = row.get(spec.key);
    if (id == null || id === '') return false;
    if (String(id).trim().toLowerCase() !== spec.id.toLowerCase()) return true;
    // Case collisions, duplicates, missing/structured values and uncertain
    // whitespace do not establish a unique answer.
    if (String(id) !== spec.id || String(id).trim() !== String(id) || found !== undefined) return false;
    const v = row.get(spec.field);
    if (v == null || !String(v).trim() || String(v).trim() !== String(v) || String(v).length > 256) return false;
    found = String(v);
    line = n;
    return true;
  });
  if (!scanned || found === undefined) return;
  if (
    /\.txt$/i.test(path) &&
    [...scanned.samples].some(
      (i) => lines[i].toLowerCase().includes(spec.id.toLowerCase()) || !/^[\p{L}\p{N} _./-]{1,160}$/u.test(lines[i]),
    )
  )
    return;
  return { kind: 'cell', value: found, line };
}

/** Join two literal assignments when the user's order and separator are
 * explicit. This is an advisory consistency check, not a standalone proof
 * path. Conflicts, duplicate fields, partial sources and transformations
 * do not qualify. A reviewer must still check the draft. */
export function joinFields(goal: string, separator: string, complete: string[]) {
  if (!separator || complete.length !== 2 || goal.length > 300) return;
  const [request, ...clauses] = goal
    .trim()
    .replace(/[.。]$/, '')
    .split(/[.。]\s*/u);
  if (
    !clauses.length ||
    clauses.length > 2 ||
    !clauses.every((c) =>
      /^(?:(?:return|give|output|print) only (?:the )?(?:(?:joined|combined|resulting) )?(?:string|value|result|answer)|preserve case|保留大小写|只(?:返回|输出)(?:(?:组合|连接|拼接)后的)?(?:字符串|结果|值))$/iu.test(
        c,
      ),
    )
  )
    return;
  const fields =
    request.match(
      /^(?:join|combine|concatenate)\s+([a-z_]\w*)\s+(?:and|with)\s+([a-z_]\w*)\s+(?:with|using|separated by)\s+(?:(?:a|one|an)\s+)?(?:single\s+)?(?:hyphen|slash|colon|underscore|comma)(?:,\s*\1\s+first)?$/i,
    ) ??
    request.match(
      /^(?:依次)?(?:用|使用)(?:短横线|斜杠|英文冒号|下划线|英文逗号)(?:连接|拼接|组合)\s*([a-z_]\w*)\s*(?:与|和|、)\s*([a-z_]\w*)(?:，(?:保留大小写|\1在前))?$/iu,
    );
  if (!fields || fields[1].toLowerCase() === fields[2].toLowerCase()) return;
  const values = new Map<string, string>();
  for (const text of complete) {
    const parts = text.match(/^\s*([a-z_]\w*)\s*=\s*([a-z0-9_.-]{1,80})\s*$/iu);
    if (!parts || values.has(parts[1])) return;
    values.set(parts[1], parts[2]);
  }
  const a = values.get(fields[1]),
    b = values.get(fields[2]);
  if (a && b) return a + separator + b;
}

/** Only fulfill a request for a bare, plain scalar. Arbitrary text, markup,
 * compound requests, citations, multiple candidates and explanations all
 * take the regular model path. Never cache or replay the answer. */
export async function localLiteral(goal: string, path: string, source: string) {
  if (
    !/\b(?:give|find|get|print|return|show|output|respond with|answer with|your answer must contain)\s+only\b|只(?:需|要)?(?:回复|给出|输出|返回)/iu.test(
      goal,
    )
  )
    return;
  const result = await resolve(goal, path, source);
  if (!result || !/^[\p{L}\p{N}_.+-]{1,128}$/u.test(result.value)) return;
  if (
    /(?:only (?:the )?(?:requested )?number|只(?:需|要)?(?:回复|给出|输出|返回)(?:该|对应的|最终)?数字)/iu.test(goal) &&
    !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(result.value)
  )
    return;
  return result.value;
}

export async function verifyLiteral(
  goal: string,
  path: string,
  source: string,
  answer: string,
): Promise<Check | undefined> {
  if (!answer.trim()) return;
  const result = await resolve(goal, path, source);
  if (!result) return;
  const { value, ...proof } = result;
  return { ...proof, matches: value === answer.trim() };
}
