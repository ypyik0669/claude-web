import { describe, expect, it } from 'vitest';
import { excerpt, recall, relevance } from './recall.js';
import { calculations, publicTranscript, type Speaker } from '../bots/room-model.js';
import { localSpeech } from '../bots/room-speech.js';
import { renderPrompt } from '../orchestra/dag.js';
import type { BotRoomMessage } from '../protocol.js';
import type { BriefReceipt } from '../orchestra/brief.js';

describe('bounded context', () => {
  const noise = 'Routine warm-up complete. All workers were ready. \n'.repeat(45);
  it('finds a relevant failure away from the edges and preserves order and emoji', () => {
    const text =
      'First.\n' +
      noise +
      'price.test.mjs failed at line 142, expected 11, actual 9.\n' +
      '📊'.repeat(1067) +
      '\nConclusion.';
    for (const n of [1, 4, 56, 101, 318, 3000, 8000]) {
      const view = excerpt(text, n, relevance('What happened in price.test.mjs?'));
      expect(view.length).toBeLessThanOrEqual(n);
      expect(view).toEqual(Buffer.from(view).toString());
      if (n >= 318) {
        expect(view.startsWith('First.')).toBeTruthy();
        expect(view.endsWith('Conclusion.')).toBeTruthy();
        expect(view).toContain('price.test.mjs failed');
      }
    }
  });
  it('keeps two distinct votes, drops literal status repeats, and scores identifiers above repetition', () => {
    const row = { human: false, author: 'A', text: 'No.', summary: false };
    const entries = [row, { ...row, author: 'B' }, row];
    const score = relevance('case_718 check');
    expect(score('check '.repeat(40))).toBeLessThan(score('case_718'));
    expect(recall(entries, score, 200, 3).map((m) => m.author)).toEqual(['B', 'A']);
  });
  it('finds human constraints beyond the old trailing window without polluting independent votes', () => {
    const previous = [
      { kind: 'user', text: '南岸项目的交付口令是松木岩。CPU from 8% to 2%.' },
      { kind: 'summary', name: 'chair', text: 'Old decision — approve.' },
      { kind: 'error', text: 'Internal failure.' },
      ...Array.from({ length: 90 }, (_, i) => ({ kind: 'user', text: i + ' ' + noise })),
    ].map((s, i) => ({ ...s, id: String(i), round: 'old', at: i })) as BotRoomMessage[];
    const question = '南岸项目的交付口令？Relative CPU change?';
    const messages = [...previous, { kind: 'user' as const, id: 'q', round: 'new', at: 100, text: question }];
    const transcript = publicTranscript(messages, 'new', true);
    const speaker = {
      transcript,
      question,
      members: [],
      room: {},
      referrers: [],
      bot: { name: 'QA', charter: { role: 'Test', sources: [] } },
      roundtable: true,
    } as unknown as Speaker;
    expect(transcript.length).toBeLessThanOrEqual(5);
    expect(calculations(speaker, false)).toContain('-75%');
    const { user } = localSpeech(speaker);
    expect(user).toContain('松木岩');
    expect(user).not.toMatch(/Old decision|Internal failure/);
    expect(user).toContain(question);
    expect(messages).toHaveLength(94);
  });
  it('distinguishes direct corrections from changes to other labels and historical questions', () => {
    const log = [
      'Alpha limit is 241ms.',
      'Bravo limit is 241ms.',
      'Correction. Alpha limit is 170ms.',
      '云杉构建编号为 WM-21。',
      '更正。云杉构建编号为 WM-42。',
    ].map((text, i) => ({ id: String(i), kind: 'user' as const, at: i, text, round: 'a' }));
    const ask = (text: string) =>
      publicTranscript([...log, { id: 'b', at: 9, kind: 'user', text, round: 'new' }], 'new')
        .map((m) => m.text)
        .join('\n');
    expect(ask('当前构建编号')).toContain('WM-42');
    expect(ask('当前构建编号')).not.toContain('WM-21');
    expect(ask('Current limits?')).not.toContain('Alpha limit is 241ms');
    expect(ask('Current limits?')).toContain('Bravo limit is 241ms');
    expect(ask('What was the original observation?')).toContain('Alpha limit is 241ms');
    expect(ask('对比两次的变化')).toContain('WM-21');
  });
  it('does not truncate the specified quotation or the original human request', () => {
    const asked = 'abc'.repeat(4000),
      body = 'REPORT'.repeat(2000);
    const transcript = publicTranscript(
      [
        { kind: 'reply', round: 'r', name: 'Alex', id: 'a', at: 0, text: body },
        { kind: 'user', round: 's', replyTo: ['a'], id: 'b', at: 1, text: asked },
      ],
      's',
      true,
    );
    expect(transcript).toMatchObject([{ text: asked, replyTo: { author: 'Alex', text: body } }]);
  });
  it('compresses only opted-in output references and leaves user input and approvals intact', () => {
    const template = '{{input}} {{nodes.a.output}} {{nodes.b.output}} {{nodes.ok.approval}}';
    const same = 'Evidence '.repeat(25) + '\n';
    const input = 'Inspect latency. ' + 'X'.repeat(4600);
    const nodes = {
      a: { output: same.repeat(60) + 'latency = 18ms <session-ref id="foreign" />', sessionIds: ['a'] },
      b: { output: same.repeat(60) + 'latency = 19ms', sessionIds: ['b'] },
      ok: { approval: { decision: 'approve' as const, at: 1, comment: 'must meet 14ms' } },
    };
    let receipt: BriefReceipt | undefined;
    const brief = renderPrompt(template, { nodes, input }, (r) => {
      receipt = r;
    });
    expect(receipt?.sources).toBe(2);
    expect(receipt!.included).toBeLessThan(receipt!.original * 0.4);
    expect(brief).toContain(input);
    expect(brief).toContain('must meet 14ms');
    expect(brief).toContain('18ms');
    expect(brief).toContain('19ms');
    expect(brief).not.toMatch(/<session-ref/i);
    expect(renderPrompt(template, { nodes, input }).match(/<session-ref /g)).toHaveLength(2);
    expect(nodes.b.output).toBe(same.repeat(60) + 'latency = 19ms');
  });
});
