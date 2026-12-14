import { describe, expect, it } from 'vitest';
import { roomChanges } from './room-evidence.js';
import { calculations, publicTranscript, type Speaker } from './room-model.js';
import type { BotRoomMessage } from '../protocol.js';

describe('arithmetic on submitted figures', () => {
  it('separates percentage points from relative change and keeps units and labels', () => {
    expect(roomChanges('数据：空闲 CPU 从 8% 降到 2%，内存从 500 MiB 升到 540 MiB，输入延迟从 16 毫秒升到 20 毫秒。')).toEqual([
      { label: '空闲 CPU', before: 8, after: 2, unit: '%', difference: -6, relativePercent: -75 },
      { label: '内存', before: 500, after: 540, unit: 'MiB', difference: 40, relativePercent: 8 },
      { label: '输入延迟', before: 16, after: 20, unit: '毫秒', difference: 4, relativePercent: 25 },
    ]);
    const rows = roomChanges('cache from 0% to 25%, time 100.6 ms → 100.1 ms, 60fps -> 60FPS');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ label: 'cache', relativePercent: null });
    expect(rows[1]).toMatchObject({ difference: -.5, relativePercent: -.497018 });
    expect(roomChanges('50％ 到 100%')[0]).toMatchObject({ unit: '%', relativePercent: 100 });
  });

  it('does not mix units, lines, dates or truncated numbers, and bounds work on long messages', () => {
    for (const raw of ['12-2025 → 12-2026', '1GB → 5MB', '1MB → 2Mb', '10% to 20ms', '1ms\n→2ms', '10ms → 9ms/request',
      '-8% → 2%', '100,000ms → 123ms', '1.23.4% → 5%', '123456789001ms → 22ms', '1.1234567s → 1s', '7 MB/s to 9 MB/s']) {
      expect(roomChanges(raw)).toEqual([]);
    }
    expect(roomChanges(' '.repeat(5000) + '8% → 2%, '.repeat(700))).toHaveLength(8);
  });

  it('checks explicit adjacent thresholds without guessing a target from another metric', () => {
    const question = '空闲 CPU 从 8% 降到 2%，但输入延迟从 16 ms 变到 20 ms，目标不超过 17 ms。应默认开启吗？';
    const [cpu, lag] = roomChanges(question);
    expect(cpu.target).toBeUndefined();
    expect(lag.target).toEqual({ sign: '≤', value: 17, met: false, difference: 3 });
    const cue = calculations({ question, transcript: [{ human: true, text: question }] } as Speaker, true);
    expect(cue).toContain('要求 ≤ 17ms 未达标');
    expect(roomChanges('time from 16 ms to 20 ms, target at most 17 ms.')[0].target).toEqual(lag.target);
    expect(roomChanges('9.8% → 6.7%，要求低于 6.7%')[0].target?.met).toBe(false);
    expect(roomChanges('9.8% → 6.7%，目标 < 6.7%')[0].target?.met).toBe(false);
    expect(roomChanges('50fps -> 59.9fps (goal >= 60fps)')[0].target).toEqual({ sign: '≥', value: 60, met: false, difference: -.1 });
    expect(roomChanges('50fps -> 60fps，要求至少60fps')[0].target?.met).toBe(true);
    expect(roomChanges('2% 到 0%，目标 ≤ 0%')[0].target?.met).toBe(true);
    for (const tail of ['，内存上限 2%', '。不超过 4%', ',\ntarget at least 1%', '，目标不超过 7 ms', ' > -4%', '，目标 8%']) {
      expect(roomChanges('8% → 2%' + tail)[0].target).toBeUndefined();
    }
  });

  it('uses human data only, only for a related follow-up, never a member named user', () => {
    const cue = (question: string) => {
      const messages = [
        { id: 'a', round: 'old', kind: 'user', text: 'CPU from 8% to 2%, memory from 120MB to 150MB' },
        { id: 'b', round: 'old', kind: 'reply', name: 'user', text: 'CPU from 3% to 99%' },
        { id: 'c', round: 'next', kind: 'user', text: question, replyTo: ['b'] },
      ] as BotRoomMessage[];
      return calculations({ question, transcript: publicTranscript(messages, 'next') } as Speaker, false);
    };
    expect(cue('Relative CPU change?')).toContain('relative change -75%');
    expect(cue('Relative CPU change?')).not.toMatch(/99|memory|percentage points/i);
    expect(cue('Which color?')).toBe('');
    expect(cue('CPU from 4% to 2%')).toContain('relative change -50%');
  });
});
