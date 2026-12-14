import { SseParser, type SseEvent } from '../gateway/sse.js';
import { ResponseCalls } from '../gateway/response-tools.js';

// Shared by the probe, non-streaming consumers of the shim, and the local agent.
// A terminal event is required for streams. A delta, [DONE], or response.created
// can precede a failure, and a partial tool call must never become an action.
export class ResponsesReader {
  private bytes = 0;
  private decoder = new TextDecoder();
  private parser?: SseParser;
  private raw = '';
  private json = false;
  private calls = new ResponseCalls();
  private partial = new Set<number>();
  private items = new Map<number, Record<string, any>>();
  private terminal?: Record<string, any>;

  constructor(private readonly limit = 2 * 1024 * 1024) {}

  get streaming() { return !!this.parser; }

  feed(chunk: Uint8Array) {
    this.bytes += chunk.byteLength;
    if (this.bytes > this.limit) throw new Error('responses_size');
    const text = this.decoder.decode(chunk, { stream: true });
    if (this.parser) this.events(this.parser.feed(text));
    else if (this.json) this.raw += text;
    else {
      const start = (this.raw + text).trimStart();
      this.raw = start;
      if (start.startsWith('{') || start.startsWith('[')) this.json = true;
      else if (start.startsWith(':') || /^(event|data|id|retry):/.test(start)) {
        this.parser = new SseParser();
        this.events(this.parser.feed(start));
        this.raw = '';
      }
    }
    return !!this.terminal;
  }

  private events(events: SseEvent[]) {
    for (const { data, event } of events) {
      if (!data || data === '[DONE]') continue;
      const frame = JSON.parse(data);
      const type = frame.type ?? event;
      if (type === 'error' || type === 'response.failed' || type === 'response.cancelled') throw new Error('responses_failed');
      this.calls.observe(type, frame);
      const i = frame.output_index;
      if (Number.isSafeInteger(i) && i >= 0) {
        if (type === 'response.output_item.done' && frame.item && typeof frame.item.type === 'string' &&
            (!frame.item.status || frame.item.status === 'completed')) {
          this.items.set(i, frame.item);
          this.partial.delete(i);
        } else if (type === 'response.output_item.added' || type === 'response.output_item.done' || type?.endsWith?.('.delta')) {
          this.partial.add(i);
        }
      }
      if (type === 'response.completed' || type === 'response.incomplete') {
        const response = frame.response;
        const status = type === 'response.completed' ? 'completed' : 'incomplete';
        if (!response || response.error || (response.status && response.status !== status)) throw new Error('responses_invalid');
        let output = response.output;
        // Some relays leave the completed items out of the final usage frame.
        // Only accept a contiguous, fully closed set. Never manufacture a tool
        // from argument deltas or trust an incomplete list.
        if (output === undefined && status === 'completed' && this.items.size && !this.partial.size) {
          output = Array.from({ length: this.items.size }, (_, i) => this.items.get(i));
          if (output.some((item: unknown) => !item)) throw new Error('responses_invalid');
        }
        if (!Array.isArray(output)) throw new Error('responses_invalid');
        const result = { ...response, output, status };
        this.calls.finish(result);
        this.terminal = result;
        return;
      }
    }
  }

  finish(): Record<string, any> {
    if (this.terminal) return this.terminal;
    if (!this.parser) {
      const result = JSON.parse(this.raw + this.decoder.decode());
      if (Array.isArray(result?.output)) this.calls.finish(result);
      return result;
    }
    this.events(this.parser.feed(this.decoder.decode()));
    if (!this.terminal) this.events(this.parser.end());
    if (!this.terminal) throw new Error('responses_unfinished');
    return this.terminal;
  }
}

/** Probe and routing helpers read only visible completed message text, never a reasoning item. */
export function completedText(data: Record<string, any>) {
  if (data?.error || (data?.status && data.status !== 'completed') || !Array.isArray(data?.output)) return '';
  const parts: string[] = [];
  for (const item of data.output) {
    if (item?.type !== 'message' || (item.status && item.status !== 'completed') || !Array.isArray(item.content)) continue;
    for (const part of item.content) if (part?.type === 'output_text' && typeof part.text === 'string') parts.push(part.text);
  }
  return parts.join('').trim();
}

export function responsesTestBody(model: string) {
  return { model, instructions: 'Answer this connection test briefly.', input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with exactly: ok' }] }], stream: true, store: false };
}

export async function readResponses(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const parser = new ResponsesReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done || parser.feed(next.value)) break;
    }
    return { data: parser.finish(), streaming: parser.streaming };
  } finally {
    // Some relays leave the connection up after response.completed.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
