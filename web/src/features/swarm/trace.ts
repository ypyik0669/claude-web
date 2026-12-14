import type { ToolUseBlock } from '@/model/conversation';
import type { TurnParts } from '@/model/turn';
import { firstLine, isDelegate, type Branch } from './run';

type Bar = { from: number; width: number };
export interface Trace { span: number; bars: Map<string, Bar> }

/** Bar positions come from absolute timestamps. A duration alone does not locate a branch. */
export function trace(rows: readonly Branch[], now: number): Trace {
  const intervals = [];
  for (const r of rows) {
    if (r.state === 'pending' || r.state === 'launched') continue;
    const end = r.until ?? (r.state === 'active' || r.state === 'waiting' ? now : undefined);
    if (end == null || !Number.isFinite(end)) continue;
    const start = r.since ?? (r.ms != null ? end - r.ms : undefined);
    if (start == null || !Number.isFinite(start) || start < 0 || start > end) continue;
    intervals.push({ id:r.id, start, end });
  }
  const bars = new Map<string, Bar>();
  if (!intervals.length) return { span:0, bars };
  const origin = Math.min(...intervals.map(x => x.start));
  const span = Math.max(...intervals.map(x => x.end)) - origin;
  for (const it of intervals) bars.set(it.id, {
    from: span ? (it.start - origin) / span : 0, width: span ? (it.end - it.start) / span : 0,
  });
  return { span, bars };
}

export interface RunStory {
  tools: ToolUseBlock[];
  goal: string;
  answer?: { after: string; text: string; streaming: boolean };
}

/** No sidechains, hidden kickoffs or intermediate tool output in the goal and answer. */
export function story(parts: TurnParts, user?: { text:string; hidden?:boolean; meta?:boolean }): RunStory | null {
  if (!parts.work) return null;
  const tools = [];
  let last: ToolUseBlock | undefined;
  for (const it of parts.process) if (it.kind === 'assistant') {
    for (const b of it.blocks) if (b?.type === 'tool_use') {
      last = b;
      if (isDelegate(b.name)) tools.push(b);
    }
  }
  if (!tools.length) return null;
  const result: RunStory = { tools, goal:user && !user.hidden && !user.meta ? firstLine(user.text) : '' };
  if (last && last === tools.at(-1)) for (const item of parts.final) {
    if (item.error) continue;
    for (const block of item.blocks) {
      if (block?.type !== 'text') continue;
      const text = firstLine(block.text);
      if (text) return { ...result, answer:{ after:last.id, text, streaming:item.streaming } };
    }
  }
  return result;
}

/** Count only successful WebFetch calls with a distinct HTTP target in loaded branch transcripts. */
export function fetchedPages(tools: readonly ToolUseBlock[]) {
  const pages = new Set<string>();
  for (const tool of tools) for (const item of tool.children) if (item.kind === 'assistant') {
    for (const b of item.blocks) {
      if (b?.type !== 'tool_use' || b.name !== 'WebFetch' || b.status !== 'done' || !b.result || b.result.isError) continue;
      if (typeof b.input?.url !== 'string') continue;
      try {
        const url = new URL(b.input.url);
        if (!['http:', 'https:'].includes(url.protocol)) continue;
        url.hash = '';
        pages.add(url.href);
      } catch { /* malformed target */ }
    }
  }
  return pages.size;
}
