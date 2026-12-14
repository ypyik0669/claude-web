// The SDK's history reader omits toolUseResult. Keep only bounded, displayable counters for
// delegate tools. No result bodies, paths, prompts, or additional reads of a transcript.
const marker = Buffer.from('"toolUseResult"');
const maxLine = 1 << 20;
const counts = ['totalToolUseCount', 'totalTokens', 'totalDurationMs'] as const;
const indicators = [...counts, 'isAsync', 'async_launched', 'async_started'].map(s => Buffer.from('"' + s + '"'));
type Stats = Partial<Record<typeof counts[number], number>> & { isAsync?:true; status?:'async_launched' | 'async_started' };
type Row = { id:string; stats:Stats };
type Msg = {
  type?:string; uuid?:string; sessionId?:string; isSidechain?:boolean; parent_tool_use_id?:string | null;
  toolUseResult?:unknown; tool_use_result?:unknown; message?:{ content?:unknown };
};
const singleResult = (entry:Msg) => {
  const content = entry.message?.content;
  if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'tool_result') return;
  const id = content[0].tool_use_id;
  if (typeof id === 'string' && id.length > 0) return id;
};

export class DelegateStats {
  private byUuid = new Map<string, Row>();
  constructor(private readonly sessionId:string) {}

  add(entry:Msg) {
    if (entry?.type !== 'user' || entry.sessionId !== this.sessionId || entry.isSidechain || entry.parent_tool_use_id || !entry.uuid) return;
    const raw = entry.toolUseResult;
    if (!raw || typeof raw !== 'object') return;
    const id = singleResult(entry);
    if (!id) return;
    const r = raw as Record<string,unknown>;
    const stats:Stats = {};
    for (const key of counts) {
      const v = r[key];
      if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) stats[key] = v;
    }
    if (r.status === 'async_launched' || r.status === 'async_started') stats.status = r.status;
    if (r.isAsync === true) stats.isAsync = true;
    if (Object.keys(stats).length) this.byUuid.set(entry.uuid, { id, stats });
  }

  /** Read complete lines within an existing scan buffer. No decoding ordinary tool output. */
  scan(buf:Buffer) {
    let offset = buf.indexOf(marker);
    while (offset >= 0) {
      const from = buf.lastIndexOf(0x0a, offset) + 1;
      let end = buf.indexOf(0x0a, offset);
      if (end < 0) end = buf.length;
      const line = buf.subarray(from, end);
      if (line.length <= maxLine && indicators.some(i => line.includes(i))) {
        try { this.add(JSON.parse(line.toString('utf8'))); } catch { /* torn or overlong line */ }
      }
      offset = buf.indexOf(marker, end + 1);
    }
  }

  apply<T extends Msg>(messages:T[]):T[] {
    if (!this.byUuid.size) return messages;
    const delegates = new Set<string>();
    return messages.map(m => {
      if (m.parent_tool_use_id || m.isSidechain) return m;
      if (m.type === 'assistant' && Array.isArray(m.message?.content)) {
        for (const b of m.message.content) if (b?.type === 'tool_use' &&
          (b.name === 'Agent' || b.name === 'Task' || b.name === 'Workflow')) delegates.add(b.id);
      }
      if (m.type !== 'user' || !m.uuid || m.tool_use_result != null) return m;
      const row = this.byUuid.get(m.uuid);
      if (!row || !delegates.has(row.id) || singleResult(m) !== row.id) return m;
      return { ...m, tool_use_result:row.stats };
    });
  }
}
