import type { BotRoomMessage, BotRoomMode, BotRoomSend } from '@shared';

export const emptyMessage: BotRoomSend = { text: '', mode: 'relay', to: [] };

/** Preserve the destination, existing quote and unsent text. Clicking twice must not
 * append the same figures twice or discard the draft when it would exceed the limit. */
export function reviewDraft(draft: BotRoomSend | undefined, source: string, check: string): BotRoomSend | undefined {
  const before = draft ?? emptyMessage;
  const text = before.text.endsWith(check) ? before.text : [before.text, check].filter(Boolean).join('\n\n');
  if (text.length > 12_000) return;
  return { ...before, text, replyTo: before.replyTo ?? source };
}

/** Single-line display for the roster, graph and quotes. Leave identifiers, issue numbers
 * and the message used for copy/handoff intact. Keep work bounded even on very long replies. */
export function speechPreview(text: string, max = 160) {
  return text.slice(0, Math.max(512, max * 2))
    .replace(/^(?:#{1,6}|>)\s+/gm, '')
    .replace(/!?\[([^\]\n]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*|~~|`+/g, '')
    .replace(/(^|[\s(])([*_]{1,2})([^\s*_](?:[^*_\n]*[^\s*_])?)\2(?=$|[\s.,;:，。？！)])/g, '$1$3')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Only an explicit selection becomes a recipient. A pasted transcript (or a web address) is never executable. */
export function mentionAt(text: string, caret: number) {
  if (caret < 0) return null;
  const m = /(?:^|\s)[@＠]([^\s@＠]{0,40})$/.exec(text.slice(0, caret));
  return m ? { index: caret - m[1].length - 1, query: m[1].toLowerCase() } : null;
}
export function roomLimit(mode: BotRoomMode, named: number, total: number): number {
  if (mode === 'relay') return 6;
  if (mode === 'direct') return named || 1;
  const n = named || total;
  return n > 1 ? n + 1 : 1;
}

export function speechLayers(messages: BotRoomMessage[]) {
  const byId = new Map<string, number>();
  const layers: BotRoomMessage[][] = [];
  for (const m of messages) {
    if (m.kind === 'notice') continue;
    const level = m.kind === 'user' ? 0 : 1 + Math.max(0, ...m.replyTo?.map((id) => byId.get(id) ?? 0) ?? []);
    byId.set(m.id, level);
    (layers[level] ??= []).push(m);
  }
  return layers.filter(Boolean);
}

/** One lane per real predecessor, with the long links to the closing speech routed under the other nodes. */
export function speechMap(messages: BotRoomMessage[], available = Infinity) {
  const layers = speechLayers(messages);
  const rows = Math.max(1, ...layers.map((layer) => layer.length));
  // At most five columns (question, three waves, chair). Tighten the gaps first, but keep each
  // button at least 44 px wide. The scrollable container still works at high zoom or in a tiny split.
  const columns = Math.max(1, layers.length);
  const space = columns === 1 ? 0 : Math.max(14, Math.min(38, Math.floor(available * .18 / (columns - 1))));
  const width = Math.max(44, Math.min(108, Math.floor((available - space * (columns - 1)) / columns)));
  const height = 44, pitch = width + space, gap = 8;
  const bend = Math.min(20, space / 2);
  const h = rows * (height + gap) - gap;
  const nodes = layers.flatMap((layer, col) => layer.map((message, row) => ({
    message, x: col * pitch, y: ((rows - layer.length) / 2 + row) * (height + gap),
  })));
  const edges: { from: string; to: string; d: string }[] = [];
  let bypass = false;
  for (const target of nodes) {
    if (target.message.kind === 'user') continue;
    for (const id of target.message.replyTo ?? []) {
      const source = nodes.find((n) => n.message.id === id);
      if (!source || source.x >= target.x) continue;
      const x = source.x + width, y = source.y + height / 2;
      const u = target.x, v = target.y + height / 2;
      const direct = target.x - source.x === pitch;
      if (!direct) bypass = true;
      edges.push({ from: id, to: target.message.id, d: direct
        ? `M${x} ${y}C${x + bend} ${y} ${u - bend} ${v} ${u} ${v}`
        : `M${x} ${y}Q${x + 10} ${y} ${x + 10} ${y + 10}V${h + 1}q0 10 10 10H${u - 20}q10 0 10 -10V${v + 10}q0 -10 10 -10` });
    }
  }
  return { nodes, edges, w: Math.max(0, layers.length - 1) * pitch + width, h: h + (bypass ? 13 : 0), width, height };
}

export function discussionRounds(messages: BotRoomMessage[]) {
  const groups = new Map<string, BotRoomMessage[]>();
  for (const m of messages) {
    if (!groups.has(m.round)) groups.set(m.round, []);
    groups.get(m.round)!.push(m);
  }
  return [...groups.entries()];
}

/** Ratios are token weighted. Never infer zero from a missing API counter. */
export function roundCache(messages: BotRoomMessage[]) {
  let input=0, read=0;
  for (const m of messages) {
    if (m.kind==='user' || m.kind==='notice') continue;
    const n=m.usage?.inputTokens, hits=m.usage?.cacheRead;
    if (n==null || hits==null || !Number.isSafeInteger(n) || !Number.isSafeInteger(hits) || n<1 || hits<0 || hits>n) return;
    input+=n; read+=hits;
  }
  if(input>0)return {input,read};
}

export function roundTokens(messages: BotRoomMessage[]) {
  const turns = messages.filter(m => m.kind !== 'user' && m.kind !== 'notice');
  if (!turns.length || turns.some(m => !Number.isSafeInteger(m.usage?.tokens) || m.usage!.tokens! < 1)) return;
  return turns.reduce((sum, m) => sum + m.usage!.tokens!, 0);
}

/** Don't present an incomplete sum as the price of an entire round. */
export function roundCost(messages: BotRoomMessage[]) {
  const turns = messages.filter((m) => m.kind !== 'user' && m.kind !== 'notice');
  if (!turns.length || turns.some((m) => m.usage?.costUsd == null)) return;
  return { costUsd: turns.reduce((n, m) => n + m.usage!.costUsd!, 0), costEstimated: turns.some((m) => m.usage?.costEstimated) };
}
