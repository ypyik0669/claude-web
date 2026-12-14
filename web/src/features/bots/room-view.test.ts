import { describe, expect, it } from 'vitest';
import type { BotRoomMessage } from '@shared';
import { discussionRounds, mentionAt, reviewDraft, roomLimit, roundCache, roundCost, roundTokens, speechLayers, speechMap, speechPreview } from './room-view';

describe('team composer', () => {
  it('counts cached input only across turns with complete measurements', () => {
    const row = (inputTokens:number,cacheRead?:number) => ({kind:'reply',usage:{durationMs:1,inputTokens,cacheRead}} as BotRoomMessage);
    expect(roundCache([row(20,0),row(980,980)])).toEqual({input:1000,read:980});
    expect(roundCache([row(20,0),row(980)])).toBeUndefined();
    expect(roundCache([row(32,33)])).toBeUndefined();
    expect(roundCache([])).toBeUndefined();
  });
  it('totals reported model tokens and suppresses partial or missing values', () => {
    const m = { kind:'reply', usage:{ durationMs:100,tokens:52 } } as BotRoomMessage;
    expect(roundTokens([m,m])).toBe(104);
    expect(roundTokens([m,{...m,usage:undefined}])).toBeUndefined();
    expect(roundTokens([])).toBeUndefined();
  });
  it('keeps issue numbers and code identifiers in a compact quote without showing formatting', () => {
    expect(speechPreview('### **结论**\n`thread_id` #12\n[复查](https://example.com)')).toBe('结论 thread_id #12 复查');
    expect(speechPreview('**先建基线。** 记录冷启动', 5)).toBe('先建基线。');
    expect(speechPreview('Keep _this_ and file_name_here')).toBe('Keep this and file_name_here');
  });
  it('detects only the mention being typed at the current caret, not email or pasted prose', () => {
    expect(mentionAt('＠阿砾 下文', 3)).toEqual({ index: 0, query: '阿砾' });
    expect(mentionAt('Hi\n@Lab!', 7)).toEqual({ index: 3, query: 'lab' });
    expect(mentionAt('hi@lab', 6)).toBeNull();
    expect(mentionAt('ask @Ada later', 14)).toBeNull();
    expect(mentionAt('@', -1)).toBeNull();
  });
  it('keeps an evidence follow-up local, preserves routing, and never truncates an existing draft', () => {
    const draft = { text: 'Review this. ', mode: 'direct' as const, to: ['East'], replyTo: 'earlier' };
    const next = reviewDraft(draft, 'decision', '12 ms > 8 ms');
    expect(next).toEqual({ ...draft, text: 'Review this. \n\n12 ms > 8 ms' });
    expect(reviewDraft(next, 'decision', '12 ms > 8 ms')).toEqual(next);
    expect(reviewDraft(undefined, 'decision', 'recheck')).toMatchObject({ text: 'recheck', replyTo: 'decision', to: [] });
    expect(reviewDraft({ ...draft, text: 'x'.repeat(11995) }, 'decision', 'recheck')).toBeUndefined();
    expect(draft.text).toBe('Review this. ');
  });
  it('shows the exact upper bound before the first call', () => {
    expect(roomLimit('direct', 0, 4)).toBe(1);
    expect(roomLimit('direct', 2, 4)).toBe(2);
    expect(roomLimit('roundtable', 1, 4)).toBe(1);
    expect(roomLimit('roundtable', 0, 4)).toBe(5);
    expect(roomLimit('roundtable', 2, 4)).toBe(3);
    expect(roomLimit('relay', 2, 4)).toBe(6);
  });
  it('lays out handoffs using parent IDs, including a failure, a join and a follow-up about another round', () => {
    const at = 0, round = 'r', text = '…';
    const m = (id: string, kind: BotRoomMessage['kind'], ...replyTo: string[]): BotRoomMessage => ({ id, kind, replyTo, at, round, text });
    const nodes = [m('u', 'user', 'old'), m('a', 'reply', 'u'), m('c', 'error', 'a'), m('b', 'reply', 'a'), m('d', 'reply', 'b'), m('s', 'summary', 'a', 'b', 'd'), m('n', 'notice')];
    expect(speechLayers(nodes).map((layer) => layer.map((r) => r.id))).toEqual([['u'], ['a'], ['c', 'b'], ['d'], ['s']]);
    const map = speechMap(nodes);
    expect(map.nodes).toHaveLength(6);
    expect(map.edges.map((e) => e.from + e.to)).toEqual(['ua', 'ac', 'ab', 'bd', 'as', 'bs', 'ds']);
    for (const viewport of [320, 360, 390, 430, 620, 768]) {
      const narrow = speechMap(nodes, viewport - 44);
      expect(narrow.w).toBeLessThanOrEqual(viewport - 44);
      expect(narrow.width).toBeGreaterThanOrEqual(44);
      expect(narrow.height).toBeGreaterThanOrEqual(44);
      expect(narrow.edges.map((e) => [e.from, e.to])).toEqual(map.edges.map((e) => [e.from, e.to]));
      expect(narrow.nodes.every((n) => n.x + narrow.width <= narrow.w)).toBe(true);
    }
    expect(speechMap(nodes, 180).width).toBe(44);
    expect(map.edges.some((e) => e.d.includes('H'))).toBe(true); // skips a column without crossing any node
    expect(map.nodes.every(({ x, y }) => x >= 0 && y >= 0 && x + map.width <= map.w && y + map.height <= map.h)).toBe(true);
  });
  it('keeps earlier rounds in order and leaves partial totals unknown, including failed calls', () => {
    const root: BotRoomMessage = { id: 'u', kind: 'user', at: 0, text: '', round: 'one' };
    const ans: BotRoomMessage = { ...root, id: 'a', kind: 'reply', usage: { durationMs: 250, costUsd: 0.012 } };
    const b: BotRoomMessage = { ...ans, id: 'b', usage: { durationMs: 90, costUsd: 0, costEstimated: true } };
    const later = { ...root, id: 'v', round: 'two' };
    expect(discussionRounds([root, ans, b, later])).toEqual([['one', [root, ans, b]], ['two', [later]]]);
    expect(roundCost([root])).toBeUndefined();
    expect(roundCost([root, ans, b])).toEqual({ costUsd: 0.012, costEstimated: true });
    expect(roundCost([ans, { ...b, kind: 'error', usage: undefined }])).toBeUndefined();
  });
});
