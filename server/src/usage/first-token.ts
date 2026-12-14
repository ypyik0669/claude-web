/** Elapsed time seen by this runner from accepting a send to the first non-empty model delta. Includes
 * startup and queue time. Never infer a value from message timestamps, a history replay or a non-streaming reply. */
type Pending = { at: number; uuid?: string; ms?: number };
export class FirstTokenClock {
  private pending: Pending[] = [];
  constructor(private now = () => performance.now()) {}

  sent(m: { uuid?: string; priority?: string }) {
    if (m.priority === 'now' && this.pending.length) return; // steering the current turn
    this.pending.push({ at: this.now(), uuid: m.uuid });
    if (this.pending.length > 256) this.pending.shift();
  }

  observe(m: any) {
    if (!this.pending.length || !m || m.parent_tool_use_id) return m;
    const head = this.pending[0];
    if (m.type === 'stream_event' && head.ms === undefined && m.event?.type === 'content_block_delta') {
      const d = m.event.delta;
      if (d?.text || d?.thinking || d?.partial_json) head.ms = Math.max(0, Math.round(this.now() - head.at));
    }
    if (m.type !== 'result') return m;
    const index = m.user_message_uuid ? this.pending.findIndex((p) => p.uuid === m.user_message_uuid) : 0;
    const start = this.pending.shift()!;
    // Some engines coalesce several pending sends. Don't attribute a timing to another prompt.
    if (index > 0) this.pending.splice(0, index);
    if (m.queued_turn_count === 0) this.pending.length = 0;
    if (start.ms === undefined || (start.uuid && m.user_message_uuid && index !== 0) || m.is_error || m.cw_history) return m;
    // Send-to-first and send-to-finish must share a clock. The CLI's own duration
    // excludes startup and queuing and remains the source for model throughput.
    return { ...m, cw_first_token_ms: start.ms, cw_elapsed_ms: Math.round(this.now() - start.at) };
  }
}
