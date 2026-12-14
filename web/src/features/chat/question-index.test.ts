import { describe, expect, it } from 'vitest';
import type { UserItem } from '@/model/conversation';
import { hasQuestionIndex, indexQuestions } from './question-index';

const prompt = (id: string, extra: Partial<UserItem> = {}): UserItem => ({ kind: 'user', id, text: id, images: [], ...extra });

describe('question navigation', () => {
  it('has no shortcut for a short chat and never lists internal events or messages from another agent', () => {
    const items = [
      prompt('one'), prompt('bot start', { hidden: true }), prompt('system', { meta: true }),
      prompt('delegated', { from: { sessionId: 'x', title: 'other' } }), prompt('two'),
    ];
    expect(hasQuestionIndex(items)).toBe(false);
    items.push(prompt('three'));
    expect(hasQuestionIndex(items)).toBe(true);
    expect(indexQuestions(items, '').rows.map((r) => r.id)).toEqual(['three', 'two', 'one']);
    expect(indexQuestions(items, 'bot')).toEqual({ rows: [], total: 3 });
  });
  it('filters without renumbering or mutating the conversation and leaves literal punctuation alone', () => {
    const items = [prompt('first'), prompt('a', { text: ' Check \r\n [GPU]   overhead ' }), prompt('last')];
    const result = indexQuestions(items, ' [gpu]  OVER ');
    expect(result).toEqual({ total: 3, rows: [{ id: 'a', n: 2, preview: 'Check [GPU] overhead' }] });
    expect(items[0].id).toBe('first');
  });
  it('keeps the start of a question when a short prefix would be cut off', () => {
    const text = 'What is our memory baseline?';
    expect(indexQuestions([prompt('p', { text })], 'baseline').rows[0]?.preview).toBe(text);
  });
  it('shows a match inside a long prompt and avoids splitting an emoji', () => {
    const text = 'x'.repeat(512) + '🌊' + 'y'.repeat(13) + '内存基线' + 'z'.repeat(512);
    const { rows: [row] } = indexQuestions([prompt('p', { text })], '内存');
    expect(row!.preview).toContain('内存基线');
    expect(row!.preview.length).toBeLessThan(144);
    expect(row!.preview).not.toMatch(/[\ud800-\udfff]/);
  });
  it('includes attachment-only turns, searches names even alongside text, and never indexes the image payload or file path', () => {
    const attachments = [{ kind: 'file' as const, name: 'RAM.TXT', path: '/hidden/ram.txt' }];
    const items = [prompt('first', { text: '', attachments }), prompt('second', { attachments }), prompt('photo', { text: '', images: ['data:private'] })];
    expect(indexQuestions(items, 'ram').rows.map((r) => r.preview)).toEqual(['RAM.TXT', 'RAM.TXT']);
    expect(indexQuestions(items, 'hidden').rows).toEqual([]);
    expect(indexQuestions(items, 'private').rows).toEqual([]);
    expect(indexQuestions(items, '').rows[0]?.preview).toBeTruthy();
  });
});
