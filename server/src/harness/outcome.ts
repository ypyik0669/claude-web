import { tr } from '../i18n/index.js';

/** Preserve the driver's stop signal even if it returned text or a success envelope. */
export function turnStop(m: { is_error?: boolean; subtype?: string; terminal_reason?: string; stop_reason?: string }) {
  const reason =
    m.terminal_reason?.startsWith('abort') || m.terminal_reason === 'cancelled'
      ? m.terminal_reason
      : m.stop_reason || m.terminal_reason;
  if (reason && /^(cancelled|canceled|interrupted|abort(ed)?(_.*)?)$/i.test(reason)) return 'cancelled';
  if (reason && /^(max_tokens|max_turn_requests|max_turns|length|incomplete|budget_exhausted)$/i.test(reason))
    return 'limit';
  if (reason === 'refusal' || reason === 'refused') return 'refused';
  if (
    m.is_error ||
    m.terminal_reason === 'api_error' ||
    m.subtype?.startsWith('error') ||
    reason === 'failed' ||
    reason === 'error'
  )
    return 'failed';
  return 'done';
}

export function stopMessage(reason: ReturnType<typeof turnStop>) {
  if (reason === 'cancelled') return tr('本轮已中断，未完成验收');
  if (reason === 'limit') return tr('本轮达到输出或请求上限');
  if (reason === 'refused') return tr('模型拒绝了本轮请求');
  return tr('对话报错');
}

/** Only a standalone final protocol line counts. In particular, don't complete on
 * examples quoted inside prompts or on status lines inside Markdown code blocks. */
export function finalStatus(text: string) {
  const lines = text.trimEnd().split(/\r?\n/);
  const tail = lines.pop() ?? '';
  const marker = /^\s*GOAL_STATUS:[ \t]*(complete|blocked|continue)(?:[ \t]*[—-]+[ \t]*(.*))?[ \t]*$/i.exec(tail);
  if (!marker) return;
  let fence: string | undefined;
  for (const line of lines) {
    const tok = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (tok && (!fence || tok.startsWith(fence))) fence = fence ? undefined : tok;
  }
  if (fence) return;
  return { state: marker[1].toLowerCase(), note: marker[2]?.trim() };
}
