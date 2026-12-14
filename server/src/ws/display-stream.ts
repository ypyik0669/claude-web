import type { DisplayFrame, ServerEvent } from '../protocol.js';

// Only a renderer which explicitly opts in may receive joined text. Raw SDK,
// federation, tunnel and recorder consumers retain every original event.
// Independent conversations share a clock, never buffers. A reply, permission
// prompt, stop or block boundary is a barrier and never waits for a timer.
const PERIOD = 30;
const MAX_BUFFERED = 128 * 1024;
const MAX_STREAMS = 64;
type Chunk = {
  sessionId: string;
  parent: unknown;
  index: number;
  field: 'text' | 'thinking';
  text: string;
  message: any;
};

function unpack(event: ServerEvent): Chunk | undefined {
  if (event.kind !== 'session.event') return;
  const m = event.message as any;
  const e = m?.event;
  if (m?.type !== 'stream_event' || e?.type !== 'content_block_delta' || !Number.isSafeInteger(e.index)) return;
  const d = e.delta;
  const field = d?.type === 'text_delta' ? 'text' : d?.type === 'thinking_delta' ? 'thinking' : undefined;
  if (!field || typeof d[field] !== 'string' || d[field].length >= MAX_BUFFERED) return;
  return {
    sessionId: event.sessionId,
    parent: m.parent_tool_use_id,
    index: e.index,
    field,
    text: d[field],
    message: m,
  };
}

export class DisplayStream {
  private pending = new Map<string, Chunk>();
  private active = new Map<string, Pick<Chunk, 'parent' | 'index' | 'field'> & { at: number }>();
  private timer?: ReturnType<typeof setTimeout>;
  private size = 0;
  private last = -Infinity;
  constructor(
    private emit: (event: ServerEvent) => void,
    private emitFrame?: (frame: DisplayFrame) => void,
  ) {}

  // Return true only if the chunk has been queued. Pass through the first
  // token of a block immediately, including the first token after a lull.
  enqueue(event: ServerEvent) {
    const part = unpack(event);
    if (!part) {
      // The boundary still drains ALL earlier text before it is sent. Only the
      // affected conversation needs a new first character after a local event.
      this.barrier(event.kind === 'session.event' ? event.sessionId : undefined);
      return false;
    }
    const id = part.sessionId;
    const stream = this.active.get(id);
    const now = performance.now();
    if (
      !stream ||
      part.parent !== stream.parent ||
      part.index !== stream.index ||
      part.field !== stream.field ||
      now - stream.at >= PERIOD ||
      now - this.last >= PERIOD ||
      this.size + part.text.length > MAX_BUFFERED
    ) {
      this.flush();
      if (this.active.size >= MAX_STREAMS) this.active.clear();
      // Keep only the identity, not model contents, between frames.
      this.active.set(id, { parent: part.parent, index: part.index, field: part.field, at: now });
      this.last = now;
      return false;
    }
    stream.at = now;
    const prev = this.pending.get(id);
    this.size += part.text.length;
    if (prev) part.text = prev.text + part.text;
    this.pending.set(id, part);
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), Math.max(1, PERIOD - (now - this.last)));
      this.timer.unref?.();
    }
    return true;
  }

  private flush() {
    if (!this.pending.size) return;
    this.cancelTimer();
    const batch = this.pending;
    this.pending = new Map();
    this.last = performance.now();
    this.size = 0;
    // Multiple sessions already share this timer. Never delay a single
    // conversation to wait for another or combine text across conversations.
    const frame: DisplayFrame | undefined = this.emitFrame && batch.size > 1 ? { type: 'display', events: [] } : undefined;
    for (const { sessionId, message: m, field, text } of batch.values()) {
      const event = { ...m.event, delta: { ...m.event.delta, [field]: text } };
      const out = { kind: 'session.event' as const, sessionId, message: { ...m, event } };
      if (frame) frame.events.push(out);
      else this.emit(out);
    }
    if (frame) this.emitFrame?.(frame);
  }

  barrier(id?: string) {
    this.flush();
    if (id === undefined) this.active.clear();
    else this.active.delete(id);
  }

  private cancelTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  dispose() {
    this.cancelTimer();
    this.active.clear();
    this.pending.clear();
    this.size = 0;
  }
}
