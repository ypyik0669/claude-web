import type { Expression, Statement, Program } from 'acorn';
import type { HostFact } from './types.js';

// A deliberately small interpreter for verifiable questions. It never imports
// or evaluates project code. Unknown syntax and ambiguous inputs yield no proof.
type Atom = number | boolean | string | null;
const unsupported = (): never => {
  throw Error('unsupported');
};
function atom(v: unknown): Atom {
  if (
    v === null ||
    typeof v === 'boolean' ||
    (typeof v === 'string' && v.length <= 256) ||
    (typeof v === 'number' &&
      Number.isFinite(v) &&
      !Object.is(v, -0) &&
      (!Number.isInteger(v) || Number.isSafeInteger(v)))
  )
    return v;
  return unsupported();
}
function numeric(a: Atom) {
  return typeof a === 'number' ? a : unsupported();
}
function compute(ast: Program, name: string, args: Atom[]): Atom {
  let fuel = 256;
  const scope = new Map<string, Atom>();
  function expr(e: Expression): Atom {
    if (--fuel < 0) unsupported();
    switch (e.type) {
      case 'Identifier':
        if (scope.has(e.name)) return scope.get(e.name)!;
        break;
      case 'Literal':
        return atom(e.value);
      case 'UnaryExpression': {
        const v = expr(e.argument);
        if (e.operator === '!') return !v;
        if (e.operator === '-') return atom(-numeric(v));
        if (e.operator === '+') return numeric(v);
        break;
      }
      case 'ConditionalExpression':
        return expr(expr(e.test) ? e.consequent : e.alternate);
      case 'LogicalExpression': {
        const left = expr(e.left);
        if (e.operator === '&&') return left && expr(e.right);
        if (e.operator === '||') return left || expr(e.right);
        return left ?? expr(e.right);
      }
      case 'BinaryExpression': {
        if (e.left.type === 'PrivateIdentifier') return unsupported();
        const a = expr(e.left),
          b = expr(e.right);
        switch (e.operator) {
          case '===':
            return a === b;
          case '!==':
            return a !== b;
          case '+':
            return atom(
              typeof a === 'string' || typeof b === 'string' ? String(a) + String(b) : numeric(a) + numeric(b),
            );
          case '-':
            return atom(numeric(a) - numeric(b));
          case '*':
            return atom(numeric(a) * numeric(b));
          case '/':
            return atom(numeric(a) / numeric(b));
          case '%':
            return atom(numeric(a) % numeric(b));
          case '**':
            return atom(numeric(a) ** numeric(b));
          case '>=':
            return numeric(a) >= numeric(b);
          case '>':
            return numeric(a) > numeric(b);
          case '<=':
            return numeric(a) <= numeric(b);
          case '<':
            return numeric(a) < numeric(b);
        }
      }
    }
    return unsupported();
  }
  function block(list: Statement[]) {
    for (const s of list) {
      if (s.type === 'ReturnStatement' && s.argument) return expr(s.argument);
      if (s.type !== 'VariableDeclaration' || s.kind !== 'const') return unsupported();
      for (const d of s.declarations) {
        if (d.id.type !== 'Identifier' || !d.init || scope.has(d.id.name)) return unsupported();
        scope.set(d.id.name, expr(d.init));
      }
    }
    return unsupported();
  }
  // Do not infer a binding that might have been reassigned elsewhere.
  let result: Atom | undefined;
  for (const top of ast.body) {
    if (top.type === 'EmptyStatement') continue;
    const d = top.type === 'ExportNamedDeclaration' || top.type === 'ExportDefaultDeclaration' ? top.declaration : top;
    const v =
      d?.type === 'VariableDeclaration' && d.kind === 'const' && d.declarations.length === 1 ? d.declarations[0] : null;
    const f = d?.type === 'FunctionDeclaration' ? d : v?.init?.type === 'ArrowFunctionExpression' ? v.init : null;
    if (!f) return unsupported();
    const binding = f.type === 'FunctionDeclaration' ? f.id?.name : v?.id.type === 'Identifier' ? v.id.name : undefined;
    if (binding !== name) continue;
    if (result !== undefined || f.async || f.generator || f.params.length !== args.length) unsupported();
    for (const [i, p] of f.params.entries()) {
      if (p.type !== 'Identifier' || scope.has(p.name)) return unsupported();
      scope.set(p.name, args[i]);
    }
    result = f.body.type === 'BlockStatement' ? block(f.body.body) : expr(f.body);
  }
  return result === undefined ? unsupported() : result;
}

export async function staticFact(goal: string, path: string, source: string): Promise<HostFact | undefined> {
  if (
    !/\.[cm]?js$/i.test(path) ||
    source.length > 24_000 ||
    !/输出|结果|返回|是多少|求值|return|output|result|evaluate/i.test(goal)
  )
    return;
  const calls = [...goal.matchAll(/(?<![\w$.])([a-z_$][\w$]*)\s*\(([^()\r\n]{0,200})\)/gi)];
  if (calls.length !== 1) return;
  const [expression, name, parameters] = calls[0];
  try {
    const args = (JSON.parse('[' + parameters + ']') as unknown[]).map(atom);
    const { parse } = await import('acorn');
    const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    const result = JSON.stringify(compute(ast, name, args));
    return { path, expression, result };
  } catch {
    return;
  }
}

const escaped = (value: string) => value.replace(/[.*+?^$()|[\]\\]/g, '\\$&');

/** Avoid mistaking an echoed argument, a source location, a negated value
 * or one operand of a different answer for evidence of the result. */
export function consistent(text: string, fact: HostFact) {
  const expr = escaped(fact.expression)
    .replace(/\s+/g, '\\s*')
    .replace(/,(?!\\s)/g, ',\\s*');
  const answer = text
    .replace(new RegExp(escaped(fact.path) + '(?::\\d+(?::\\d+)?)?', 'g'), '')
    .replace(new RegExp(expr, 'g'), '')
    .replace(/[−－]/g, '-')
    .replace(/(?:\x60+|\*{2})/g, '')
    .replace(/(?:\bline\s+|#L|第\s*)\d+(?:[-–]\d+)?\s*行?/gi, '');
  const value = JSON.parse(fact.result);
  const negative = /(?:\b(?:not|isn't|never|incorrectly|instead of)\s*|不(?:是|为|等于)|并非|≠|!=)\s*[\x60"']?$/i;
  if (typeof value === 'number') {
    const numbers = [...answer.matchAll(/(?<![\w.+-])[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?![\w%])/gi)];
    let found = false;
    for (const n of numbers) {
      const left = answer.slice(0, n.index),
        right = answer.slice(n.index! + n[0].length);
      if (negative.test(left)) continue;
      if (/^\s*[-+*/×÷]\s*[+-]?\d/.test(right) || /\d\s*[-+*/×÷]\s*$/.test(left)) continue;
      if (/[-+]\s+$/.test(left)) return false;
      if (Number(n[0]) === value) found = true;
      else if (
        /(?:[=→]|returns?|output|answer|result|结果|得到|返回|等于|是|为|或|\bor\b)(?:\s+(?:is|of))?\s*[:：\x60"']*\s*$/i.test(
          left,
        )
      )
        return false;
    }
    return found;
  }
  if (value === true || value === false || value === null) {
    const claims = [...answer.matchAll(/\b(?:true|false|null)\b/gi)].filter(
      (m) => !negative.test(answer.slice(0, m.index)),
    );
    return !!claims.length && claims.every((m) => m[0].toLowerCase() === fact.result);
  }
  const candidates = [fact.result, ...(value ? [value] : [])];
  return candidates.some((token) => {
    const i = answer.indexOf(token);
    if (i < 0 || negative.test(answer.slice(0, i))) return false;
    const edge = /[\w]/;
    return (
      !(edge.test(token[0]) && edge.test(answer[i - 1] ?? '')) &&
      !(edge.test(token.at(-1)!) && edge.test(answer[i + token.length] ?? ''))
    );
  });
}
