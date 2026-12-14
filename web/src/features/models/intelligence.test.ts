import { describe, expect, it } from 'vitest';
import type { Provider } from '@shared';
import { EFFORT_PROMPT_TITLE, accountDefaultName, claudeEffortView, effortCaption, effortSegments, modelChipText } from './intelligence';

describe('智能程度 segmented control (effort → words)', () => {
  it('one segment per level the model supports, in order, with the spec words', () => {
    const s = effortSegments(['low', 'medium', 'high', 'xhigh', 'max'], 'high', 'high');
    expect(s.map((x) => x.label)).toEqual(['Low', 'Medium', 'High', 'XHigh', 'Max']);
    expect(s.filter((x) => x.on).map((x) => x.level)).toEqual(['high']);
  });
  it('a model without xhigh has four segments; Codex has Ultra', () => {
    expect(effortSegments(['low', 'medium', 'high', 'max'], null, 'high').map((x) => x.label)).toEqual(['Low', 'Medium', 'High', 'Max']);
    expect(effortSegments(['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], 'ultra').at(-1)).toMatchObject({ label: 'Ultra', on: true });
  });
  it('nothing chosen = the default level is the one lit', () => {
    expect(effortSegments(['low', 'medium', 'high'], undefined, 'medium').find((x) => x.on)?.level).toBe('medium');
    expect(effortSegments(['low', 'medium', 'high'], undefined).some((x) => x.on)).toBe(false);
  });
  it('the tooltip keeps the raw value (effort: high) for long-time users', () => {
    const s = effortSegments(['high'], 'high', 'high');
    expect(s[0].title).toContain('effort: high');
  });
  it('no levels (Gemini) = no control', () => expect(effortSegments([], null)).toEqual([]));

  it('caption: the current level, whether it is the default, and what it means', () => {
    expect(effortCaption('high', 'high')).toBe('High（默认）：复杂改动更稳，速度适中');
    expect(effortCaption('low', 'high')).toBe('Low：最快，适合简单问答和小改动');
    expect(effortCaption(undefined, 'medium')).toBe('Medium（默认）：速度与质量兼顾');
    expect(effortCaption(undefined, undefined)).toBe('');
  });
});

const prov = (id: string, o: Partial<Provider> = {}): Provider => ({ id, name: id, type: 'anthropic', baseUrl: 'https://x', apiKey: '…', createdAt: 0, ...o });

describe('Persistent on GPT and Codex', () => {
  const model = 'gpt-6.3-astra';
  const agent = 'codex' as const;
  it('follows the actual default before a chat opens, including older caches and older binaries', () => {
    const base = { agent, providers: [], reported: [{ value: model, displayName: model, isDefault: true }] };
    expect(claudeEffortView(base).levels.slice(-2)).toEqual(['ultra', 'persistent']);
    expect(claudeEffortView({ ...base, reported: [{ ...base.reported[0], supportedEffortLevels: ['high', 'ultra'] }] }).levels).toEqual(['high', 'ultra']);
    expect(claudeEffortView({ ...base, model: 'gpt-6.2-astra' }).levels).not.toContain('persistent');
    expect(claudeEffortView({ ...base, reported: [{ ...base.reported[0], supportedEffortLevels: ['persistent'] }] })).toMatchObject({ levels: [], defaultLevel: undefined });
  });
  it('distinguishes the relay workflow from OpenAI hosted reasoning and a non-GPT profile', () => {
    const view = (baseUrl: string, defaultModel = model) => claudeEffortView({
      agent: 'claude', providerId: 'x', providers: [prov('x', { type: 'openai', baseUrl, defaultModel })],
    });
    expect(view('https://relay.example/v1')).toMatchObject({ persistence: 'local', levels: ['low', 'medium', 'high', 'xhigh', 'max', 'persistent'] });
    expect(view('https://api.openai.com/v1').persistence).toBe('hosted');
    expect(view('https://api.openai.com.invalid/v1').persistence).toBe('local');
    expect(view('https://relay.example', 'deepseek-v4').levels).not.toContain('persistent');
  });
});

describe('model chip text: `模型 · 档位`', () => {
  const base = { providers: [prov('super-nb', { defaultModel: 'claude-opus-5' })], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] as const };
  it('Claude login: model name · level (the default level when none is set)', () => {
    expect(modelChipText({ ...base, efforts: [...base.efforts], agent: 'claude', model: 'claude-sonnet-5', defaultEffort: 'high' })).toEqual({ main: 'Sonnet 5', suffix: 'High' });
    // the account's default by name (final review §9 #2): 「默认」 is only in the tooltip (isDefault) and the menu's tick
    expect(modelChipText({ ...base, efforts: [...base.efforts], agent: 'claude', model: '', effort: 'low', defaultEffort: 'high', accountDefault: 'Sonnet 5' })).toEqual({ main: 'Sonnet 5', suffix: 'Low', isDefault: true });
    expect(modelChipText({ ...base, efforts: [...base.efforts], agent: 'claude', model: '', defaultEffort: 'high' })).toEqual({ main: 'Claude', suffix: 'High', isDefault: true });
    expect(modelChipText({ ...base, efforts: [...base.efforts], agent: 'claude', providerId: 'super-nb', model: '', defaultEffort: 'high' })).toEqual({ main: 'super-nb / claude-opus-5', suffix: 'High', isDefault: true });
  });
  it('the account default comes from the own 「Default (recommended)」 entry of the CLI: the model it names first', () => {
    expect(accountDefaultName([{ value: 'default', displayName: 'Default (recommended)', description: 'Use the default model (currently Sonnet 5) · $3/$15 per Mtok' }, { value: 'claude-opus-5', displayName: 'Opus 5' }])).toBe('Sonnet 5');
    expect(accountDefaultName([{ value: 'default', displayName: 'Default (recommended)', description: 'Opus 5 for up to 50% of usage limits, then use Sonnet 5' }])).toBe('Opus 5');
    // ccb's entry has no value; an unknown model still reads from 「currently …」
    expect(accountDefaultName([{ value: null, displayName: 'Default (recommended)', description: 'Use the default model (currently Nova 7)' }])).toBe('Nova 7');
    expect(accountDefaultName([{ value: 'claude-opus-5', displayName: 'Opus 5', description: 'Opus 5 · 复杂任务' }])).toBeUndefined();
    expect(accountDefaultName(undefined)).toBeUndefined();
  });
  it('a provider profile is prefixed: `super-nb / Opus 5`-style (the model id as the profile lists it)', () => {
    expect(modelChipText({ ...base, efforts: [...base.efforts], agent: 'claude', providerId: 'super-nb', model: 'claude-opus-5', effort: 'high' })).toEqual({ main: 'super-nb / claude-opus-5', suffix: 'High' });
  });
  it('another agent on its own login: `Codex 5.6 Sol · 均衡`', () => {
    expect(modelChipText({ ...base, efforts: ['low', 'medium', 'high'], agent: 'codex', agentName: 'Codex', model: 'gpt-5.6-sol', defaultEffort: 'medium' })).toEqual({ main: 'Codex 5.6 Sol', suffix: 'Medium' });
    expect(modelChipText({ ...base, efforts: ['low', 'medium'], agent: 'codex', agentName: 'Codex', model: '', agentDefault: 'gpt-5.6-luna' })).toEqual({ main: 'Codex 5.6 Luna', suffix: undefined, isDefault: true });
    expect(modelChipText({ ...base, efforts: [], agent: 'gemini', agentName: 'Gemini CLI', model: '' })).toEqual({ main: 'Gemini CLI', suffix: undefined, isDefault: true });
  });
  it('深度编排 replaces the level; no effort levels → no suffix', () => {
    expect(modelChipText({ ...base, efforts: [...base.efforts], agent: 'claude', model: 'claude-opus-5', effort: 'high', ultracode: true }).suffix).toBe('深度编排');
    // the agent's name is not repeated when the model name already says it
    expect(modelChipText({ ...base, efforts: [], agent: 'gemini', agentName: 'Gemini CLI', model: 'gemini-3-pro' })).toEqual({ main: 'Gemini 3 Pro', suffix: undefined });
  });
  it('no implementation words on the chip', () => {
    const t = modelChipText({ ...base, efforts: [...base.efforts], agent: 'claude', model: 'claude-opus-5', effort: 'xhigh', ultracode: false });
    expect(`${t.main} ${t.suffix}`).not.toMatch(/effort|ultracode|档案|引擎/i);
  });
});

describe('智能程度 on every provider and model (claude-web-engine)', () => {
  const ds = { id: 'ds', name: 'DeepSeek', type: 'openai', baseUrl: '', apiKey: '', createdAt: 0, models: ['deepseek-flash', 'gpt-4o'], modelEfforts: { 'deepseek-flash': { levels: ['low', 'high', 'max'], default: 'high' } } } as Provider;
  const gem = { id: 'gem', name: 'Gemini', type: 'gemini', baseUrl: '', apiKey: '', createdAt: 0, models: ['gemini-3-pro', 'gemini-1.5-pro'] } as Provider;
  const view = (providerId: string, model: string, runtime?: 'ccb' | 'claude') => claudeEffortView({ agent: 'claude', providers: [ds, gem], providerId, model, runtime });

  it('the list says DeepSeek has low / high / max: three segments, 深入 lit by default, native', () => {
    const v = view('ds', 'deepseek-flash');
    expect(v.levels).toEqual(['low', 'high', 'max']);
    expect(v.defaultLevel).toBe('high');
    expect(v.mode).toBe('native');
    expect(effortSegments(v.levels, null, v.defaultLevel).filter((x) => x.on).map((x) => x.label)).toEqual(['High']);
    expect(effortCaption(null, v.defaultLevel, v.mode)).toContain('（原生）');
  });

  it('2026-10-26: every OpenAI-format model gets the parameter (three standard levels); one recorded as refusing goes through the prompt', () => {
    const v = view('ds', 'gpt-4o');
    expect(v.levels).toEqual(['low', 'medium', 'high']);
    expect(v.mode).toBe('native');
    const refused = claudeEffortView({ agent: 'claude', providers: [{ ...ds, promptEffortModels: ['gpt-4o'] } as Provider], providerId: 'ds', model: 'gpt-4o' });
    expect(refused.mode).toBe('prompt');
    expect(effortCaption('high', refused.defaultLevel, refused.mode)).toContain('（通过提示词）');
    expect(EFFORT_PROMPT_TITLE).toBe('这个模型通过提示词调整 Effort');
  });

  it('Gemini provider models have the control too (they used to have none)', () => {
    expect(view('gem', 'gemini-3-pro').levels).toEqual(['low', 'high']);
    expect(view('gem', 'gemini-1.5-pro')).toMatchObject({ levels: ['low', 'medium', 'high', 'xhigh', 'max'], mode: 'prompt' });
  });

  it('深度编排 is offered for an OpenAI-format provider model', () => {
    expect(view('ds', 'gpt-4o').ultracode).toBe(true);
  });

  it('on the official binary only models with the parameter offer it (it has no prompt way)', () => {
    const relay = { ...ds, id: 'relay', type: 'anthropic' } as Provider;
    const v = claudeEffortView({ agent: 'claude', providers: [relay], providerId: 'relay', model: 'glm-4.6', runtime: 'claude' });
    expect(v.levels).toEqual([]);
    expect(claudeEffortView({ agent: 'claude', providers: [relay], providerId: 'relay', model: 'claude-opus-5-5', runtime: 'claude' }).levels.length).toBe(5);
  });

  it('the account keeps the catalog levels per Claude model; other agents keep theirs', () => {
    expect(claudeEffortView({ agent: 'claude', providers: [], providerId: 'claude', model: 'claude-opus-4-6' }).levels).toEqual(['low', 'medium', 'high', 'max']);
    expect(claudeEffortView({ agent: 'gemini', providers: [], providerId: 'claude', model: 'gemini-3-pro' }).levels).toEqual([]);
  });
});
