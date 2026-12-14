import { isPrompt, type Item, type UserItem } from '@/model/conversation';
import { tr } from '@/i18n';

// Only the person's own visible prompts. The transcript also has user envelopes for tool replies,
// injected events, and messages sent via another agent's cross-conversation tool.
function question(it: Item): it is UserItem {
  return it.kind === 'user' && isPrompt(it) && !it.from;
}

/** Stay out of the way for short chats. No prompt text or search index is built until the menu opens. */
export function hasQuestionIndex(items: readonly Item[]): boolean {
  let n = 0;
  for (const it of items) if (question(it) && ++n === 3) return true;
  return false;
}

export interface QuestionRow { id: string; n: number; preview: string }

function preview(text: string, start: number) {
  // A pasted document can be much longer than a menu row. Show the match even deep inside it.
  const a = start <= 24 ? 0 : start - 14;
  const b = a + 140;
  const fragment = text.slice(a, b).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '').trim();
  return (a > 0 ? '…' : '') + fragment + (b < text.length ? '…' : '');
}

export function questionQuery(query: string) {
  return query.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function indexQuestions(items: readonly Item[], query: string) {
  const q = questionQuery(query);
  const rows: QuestionRow[] = [];
  let total = 0;
  for (const it of items) {
    if (!question(it)) continue;
    total++;
    const files = it.attachments?.map((a) => a.name).join(' · ') || '';
    const body = it.text.trim().replace(/\s+/g, ' ');
    let text = body || files || (it.images.length ? tr('图片') : tr('空消息'));
    let match = q ? text.toLowerCase().indexOf(q) : 0;
    if (match < 0 && body && files) {
      match = files.toLowerCase().indexOf(q);
      text = files;
    }
    if (match >= 0) rows.push({ id: it.id, n: total, preview: preview(text, match) });
  }
  return { rows: rows.reverse(), total };
}
