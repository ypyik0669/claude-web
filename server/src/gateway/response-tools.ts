import { tr } from '../i18n/index.js';
import { parseToolJson, type IrPart } from './ir.js';

export const incompleteResponse = () => tr('Responses 没有返回完整的回复');

function invalid(): never { throw new Error(incompleteResponse()); }

type Tool = Extract<IrPart, { type: 'tool_call' }>;

/** Validate before handing anything to an executor. In particular a broken
 * object must never become an empty argument list for a tool with defaults. */
export function responseTool(item: any, seen: Set<string>): Tool {
  const id = item.call_id ?? item.id;
  if (typeof id !== 'string' || !id.trim() || seen.has(id) || typeof item.name !== 'string' || !item.name.trim() ||
      (item.status != null && item.status !== 'completed') || typeof item.arguments !== 'string') invalid();
  let args;
  try { args = parseToolJson(item.arguments); } catch { invalid(); }
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid();
  seen.add(id);
  return { type: 'tool_call', id, name: item.name, args };
}

type WireCall = Pick<Tool, 'id' | 'name'> & { json: string };

interface Pending {
  id?: string;
  call_id?: string;
  name?: string;
  index?: number;
  arguments: string;
  opened?: boolean;
  sealed?: boolean;
  pending?: boolean;
}

/** Responses deltas can interleave. The target IR appends arguments to the
 * last open tool, so release each validated pair together, only after success. */
export class ResponseCalls {
  private aliases = new Map<string, Pending>();
  private calls = new Set<Pending>();
  private chars = 0;

  get size() { return this.calls.size; }

  private resolve(item: any, index: unknown): Pending {
    const keys: string[] = [];
    if (index !== undefined) {
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) invalid();
      keys.push('index:' + index);
    }
    for (const k of ['id', 'call_id'] as const) {
      if (item[k] === undefined) continue;
      if (typeof item[k] !== 'string' || !item[k].trim()) invalid();
      keys.push(k + ':' + item[k]);
    }
    if (!keys.length) invalid();
    let call: Pending | undefined;
    for (const k of keys) {
      const prev = this.aliases.get(k);
      if (prev && call && prev !== call) invalid();
      call ??= prev;
    }
    call ??= { arguments: '' };
    for (const k of ['id', 'call_id', 'name'] as const) {
      if (item[k] === undefined) continue;
      if (typeof item[k] !== 'string' || (call[k] !== undefined && call[k] !== item[k])) invalid();
      call[k] = item[k];
    }
    if (typeof index === 'number') {
      if (call.index !== undefined && call.index !== index) invalid();
      call.index = index;
    }
    this.calls.add(call);
    if (this.calls.size > 4096) invalid();
    for (const k of keys) this.aliases.set(k, call);
    return call;
  }

  /** Observe the same frames in the streaming and whole-response paths. */
  observe(type: unknown, frame: any) {
    if (type === 'response.function_call_arguments.delta') this.accept(frame, 'delta');
    else if (type === 'response.function_call_arguments.done') this.accept(frame, 'args');
    else if (frame.item?.type === 'function_call') {
      if (type === 'response.output_item.added') this.accept(frame, 'open');
      if (type === 'response.output_item.done') this.accept(frame, 'close');
    }
  }

  private accept(frame: any, kind: 'open' | 'delta' | 'args' | 'close') {
    const call = this.resolve(frame.item ?? { id: frame.item_id, call_id: frame.call_id }, frame.output_index);
    if (kind === 'open') {
      if (call.opened || call.sealed) invalid();
      call.opened = true;
      call.pending = frame.item.status != null && frame.item.status !== 'completed';
    }
    const value = kind === 'delta' ? frame.delta : kind === 'args' ? frame.arguments : frame.item.arguments;
    if (kind === 'close') {
      if (frame.item.status != null && frame.item.status !== 'completed') invalid();
      call.pending = false;
    }
    if (kind === 'delta' && call.sealed) invalid();
    if (kind === 'args' || kind === 'close') call.sealed = true;
    if (value === undefined && (kind === 'open' || kind === 'close')) return;
    if (typeof value !== 'string') invalid();
    // Count fragments as they arrive. A complete snapshot replaces earlier
    // fragments rather than being appended to them.
    this.chars += value.length - (kind === 'delta' ? 0 : call.arguments.length);
    if (this.chars > 16 * 1024 * 1024) invalid();
    if (kind === 'delta') call.arguments += value;
    else call.arguments = value;
  }

  finish(response: any): WireCall[] {
    const seen = new Set<string>();
    // After validation retain the exact wire arguments. Reserializing a parsed
    // object here can silently round IDs larger than Number.MAX_SAFE_INTEGER.
    const wire = (item: any): WireCall => {
      const { id, name } = responseTool(item, seen);
      return { id, name, json: item.arguments };
    };
    if (response.status && response.status !== 'completed' &&
        (this.size || response.output?.some((item: any) => item?.type === 'function_call'))) invalid();
    if (response.output !== undefined) {
      if (!Array.isArray(response.output)) invalid();
      // A terminal snapshot is authoritative. No call that appeared in the
      // stream may be missing or refer to a different tool in that snapshot.
      const present = new Set<Pending>();
      const out: WireCall[] = [];
      for (const [index, item] of response.output.entries()) {
        if (item?.type !== 'function_call') continue;
        const call = this.resolve(item, index);
        if (present.has(call)) invalid();
        present.add(call);
        out.push(wire(item));
      }
      if (present.size !== this.size) invalid();
      return out;
    }
    // Some relays send only usage at completion.
    const calls = [...this.calls];
    if (calls.every(c => c.index !== undefined)) calls.sort((a, b) => a.index! - b.index!);
    return calls.map(c => c.pending ? invalid() : wire(c));
  }
}
