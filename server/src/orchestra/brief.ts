import { tr } from '../i18n/index.js';
import { excerpt, relevance } from '../harness/recall.js';

export interface BriefReceipt {
  sources: number;
  original: number;
  included: number;
}

/** Reduce fan-in only on nodes whose author opted in. This runs before session
 * reference expansion. Do not introduce an implicit reference to a transcript:
 * an upstream reply might be much smaller than the conversation that made it. */
export function briefOutputs(items: ReadonlyMap<string, string>, question: string) {
  const score = relevance(question);
  const perSource = Math.max(320, Math.min(2600, Math.floor(9600 / Math.max(1, items.size))));
  const bodies = new Map<string, string>();
  const byOutput = new Map<string, string>();
  const byLine = new Map<string, string>();
  const receipt: BriefReceipt = { sources: items.size, original: 0, included: 0 };
  const duplicate = (id: string) => tr('〔已在 {id} 中引用相同原文〕', { id });
  for (const [id, text] of items) {
    const same = byOutput.get(text);
    let value = text;
    if (same && text.length > 120) value = duplicate(same);
    else if (text.length > perSource || (text.length > 320 && items.size > 1)) {
      // Collapse identical lines already *visible* in another branch. No
      // approximate merging: one changed number, negation or sign can matter.
      let last = '';
      const unique: string[] = [];
      for (const line of text.split('\n')) {
        const owner = line.length >= 80 ? byLine.get(line) : undefined;
        if (!owner) {
          unique.push(line);
          last = '';
          continue;
        }
        if (last !== owner) unique.push(duplicate(owner));
        last = owner;
      }
      const combined = unique.join('\n');
      value =
        combined.length > perSource
          ? tr('〔分支摘录，省略处请核对原文〕\n{body}', { body: excerpt(combined, perSource, score) })
          : combined;
    }
    if (!same) byOutput.set(text, id);
    for (const line of value.split('\n')) {
      if (line.length >= 80 && text.includes(line) && !byLine.has(line)) byLine.set(line, id);
    }
    bodies.set(id, value);
    receipt.original += text.length;
    receipt.included += value.length;
  }
  return { bodies, receipt };
}
