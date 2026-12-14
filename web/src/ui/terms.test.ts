import { describe, expect, it } from 'vitest';
import type { EffortLevel, PermissionMode } from '@shared';
import { DISCONNECTED, EFFORT_DESC, EFFORT_LABEL, EMPTY, MODE_LABEL, PERMISSION_MODES, PERMISSION_MODE_ORDER, ULTRACODE, WORKBENCH_VIEW_LABEL, effortLabel, effortTitle, emptyText, panelToggleLabel } from './terms';
import { WORKBENCH_TABS } from '@/model/layout';

const EFFORTS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'];
// words that must not reach a default screen (tooltips keep them)
const IMPL = /effort|ultracode|窗格|停靠|引擎|ACP|档案/i;

describe('English Effort names', () => {
  it('maps every level to the spec wording', () => {
    expect(EFFORT_LABEL).toEqual({ low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' });
    for (const l of EFFORTS) expect(EFFORT_DESC[l]).toBeTruthy();
  });

  it('labels are unique and free of implementation words', () => {
    expect(new Set(Object.values(EFFORT_LABEL)).size).toBe(EFFORTS.length);
    for (const l of EFFORTS) expect(effortLabel(l)).not.toMatch(IMPL);
  });

  it('unknown / empty values fall back to the scale name', () => {
    expect(effortLabel(undefined)).toBe('Effort');
    expect(effortLabel(null)).toBe('Effort');
    expect(effortLabel('turbo')).toBe('Effort');
  });

  it('the tooltip keeps the raw value for old users', () => {
    expect(effortTitle('high')).toContain('effort: high');
    expect(effortTitle('high')).toContain('High');
    expect(effortTitle(undefined, 'note')).toMatch(/note$/);
  });
});

describe('permission modes', () => {
  it('every mode has a label and a one-line consequence', () => {
    expect(PERMISSION_MODE_ORDER.slice().sort()).toEqual(MODES.slice().sort());
    for (const m of MODES) {
      expect(PERMISSION_MODES[m].label).toBeTruthy();
      expect(PERMISSION_MODES[m].desc.length).toBeGreaterThan(6);
      expect(MODE_LABEL[m]).toBe(PERMISSION_MODES[m].label);
    }
  });

  it('uses the spec wording (§5.4) and marks the recommended / dangerous ones', () => {
    expect(MODE_LABEL).toEqual({ default: '每步询问', acceptEdits: '自动改文件', plan: '只做计划', auto: '自动判断', dontAsk: '只做已允许的', bypassPermissions: '完全放开' });
    expect(PERMISSION_MODES.default.recommended).toBe(true);
    expect(PERMISSION_MODES.bypassPermissions.danger).toBe(true);
    expect(new Set(Object.values(MODE_LABEL)).size).toBe(MODES.length);
  });
});

describe('ultracode → 深度编排', () => {
  it('the visible label is the new word, the tooltip keeps the old one', () => {
    expect(ULTRACODE.label).toBe('深度编排');
    expect(ULTRACODE.label).not.toMatch(IMPL);
    expect(ULTRACODE.title).toContain('ultracode');
  });
});

describe('workbench views', () => {
  it('every workbench tab has a user-facing name', () => {
    for (const t of WORKBENCH_TABS) expect(WORKBENCH_VIEW_LABEL[t]).toBeTruthy();
    expect(WORKBENCH_VIEW_LABEL.artifacts).toBe('生成的文件');
  });
});

describe('right-panel toggle labels say what the toggle does (I6)', () => {
  it('open / hide (terminal keeps running) / close', () => {
    expect(panelToggleLabel('show', '终端')).toBe('打开终端面板');
    expect(panelToggleLabel('hide', '终端')).toMatch(/^隐藏终端面板/);
    expect(panelToggleLabel('remove', '文件改动')).toBe('关闭文件改动面板');
  });
});

describe('empty states: one sentence (spec §5.8)', () => {
  it('「还没有 X。Y 之后会出现在这里。」 everywhere, in interface words', () => {
    for (const [k, e] of Object.entries(EMPTY)) {
      const t = emptyText(e);
      // stage E4: an entry with its own `line` says it as is (本对话的文件)
      if (!('line' in e)) expect(t, k).toMatch(/^还没有[^。]+。[^。]+之后(，[^。]+)?会出现在这里。$/);
      expect(t, k).not.toMatch(IMPL);
      expect(t, k).not.toMatch(/会话/);
    }
    expect(emptyText(EMPTY.schedules)).toBe('还没有定时任务。设好时间和提示词之后会出现在这里。');
    expect(emptyText(EMPTY.reviewNoChat)).toBe('还没有打开对话。打开一个对话之后，它的改动会出现在这里。');
  });
  it('the disconnect line', () => {
    expect(DISCONNECTED).toBe('连接断开，正在重连…');
  });
});
