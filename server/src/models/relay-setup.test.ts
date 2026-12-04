import { describe, expect, it } from 'vitest';
import { bareModel, isClaudeName, relayModelList, relayModelName, relayOffers, relaySetupOf } from './relay-setup.js';

// what magpie 0.1.1803's 「接入」 writes into ~/.claude/settings.json (captured from the real binary, 2026-12-04)
const MAGPIE = {
  modelPicker: {
    options: [
      { description: 'via magpie', label: 'opus5-5 · routing group', model: 'group/opus5-5[1m]' },
      { description: 'via magpie', label: 'Claude Opus 5.5 · OneApi', model: 'oneapi/claude-opus-5-5[1m]' },
      { description: 'via magpie', label: 'DeepSeek V4.1 Flash · OneApi', model: 'oneapi/deepseek-v4.1-flash[1m]' },
    ],
  },
  model: 'oneapi/claude-opus-5-5[1m]',
  env: {
    CLAUDE_CODE_SUBAGENT_MODEL: 'oneapi/claude-opus-5-5[1m]',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'oneapi/deepseek-v4.1-flash[1m]',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'group/opus5-5[1m]',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'oneapi/claude-opus-5-5[1m]',
    ANTHROPIC_AUTH_TOKEN: 'magpie',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:3425',
  },
};

describe('relay setup (the own login through a relay that names its own models)', () => {
  it('reads what magpie writes: the model it starts on, the subagents’, each family, the picker list', () => {
    const s = relaySetupOf([MAGPIE]);
    expect(s.main).toBe('oneapi/claude-opus-5-5[1m]');
    expect(s.subagent).toBe('oneapi/claude-opus-5-5[1m]');
    expect(s.families).toEqual({ opus: 'oneapi/claude-opus-5-5[1m]', sonnet: 'group/opus5-5[1m]', haiku: 'oneapi/deepseek-v4.1-flash[1m]' });
    expect(s.options.map((o) => o.value)).toEqual(['group/opus5-5[1m]', 'oneapi/claude-opus-5-5[1m]', 'oneapi/deepseek-v4.1-flash[1m]']);
    expect(s.options[1]).toEqual({ value: 'oneapi/claude-opus-5-5[1m]', displayName: 'Claude Opus 5.5 · OneApi', description: 'via magpie' });
    expect(s.ownCatalog).toBe(true);
    // the token and the address are not part of it (config.auth carries this to the windows)
    const secret = relaySetupOf([{ ...MAGPIE, env: { ...MAGPIE.env, ANTHROPIC_AUTH_TOKEN: 'tok-SECRET-1', ANTHROPIC_API_KEY: 'key-SECRET-2' } }]);
    expect(JSON.stringify(secret)).not.toMatch(/SECRET|127\.0\.0\.1/);
  });

  it('layers like the CLI: the environment, then user / project / local files (the later wins, blank unsets); ANTHROPIC_MODEL over `model`', () => {
    const s = relaySetupOf(
      [{ env: { CLAUDE_CODE_SUBAGENT_MODEL: 'a/one' }, model: 'a/main' }, { env: { CLAUDE_CODE_SUBAGENT_MODEL: '' } }, { model: 'b/main' }],
      { CLAUDE_CODE_SUBAGENT_MODEL: 'env/sub', ANTHROPIC_DEFAULT_OPUS_MODEL: 'env/opus' },
    );
    expect(s.subagent).toBeUndefined();
    expect(s.main).toBe('b/main');
    expect(s.families.opus).toBe('env/opus');
    expect(relaySetupOf([{ model: 'a/main', env: { ANTHROPIC_MODEL: 'a/env' } }]).main).toBe('a/env');
    // picker lists of several files add up
    expect(relaySetupOf([{ modelPicker: { options: [{ model: 'x/1' }] } }, { modelPicker: { options: [{ model: 'x/2', label: 'Two' }] } }]).options).toEqual([{ value: 'x/1', displayName: 'x/1' }, { value: 'x/2', displayName: 'Two' }]);
    // garbage is ignored, not thrown on
    expect(relaySetupOf([null, 3, [], { modelPicker: { options: [null, { label: 'no id' }, { model: 7 }] }, env: [] }]).options).toEqual([]);
  });

  it('a relay that only routes Claude’s own ids has no catalog of its own: every model is offered as it is', () => {
    const plain = relaySetupOf([{ env: { ANTHROPIC_BASE_URL: 'https://relay.example', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-sonnet-4-6', ANTHROPIC_MODEL: 'opus[1m]' } }]);
    expect(plain.ownCatalog).toBe(false);
    expect(relayOffers(plain, 'claude-sonnet-5-5')).toBe(true);
    expect(relayOffers(relaySetupOf([]), 'anything')).toBe(true);
    // one model of its own is enough (a DeepSeek relay mapped onto the families)
    expect(relaySetupOf([{ env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-v4.1-flash' } }]).ownCatalog).toBe(true);
  });

  it('a Claude catalog id is foreign to a relay with its own models; aliases and its own ids (with or without [1m]) are not', () => {
    const s = relaySetupOf([MAGPIE]);
    expect(relayOffers(s, 'claude-sonnet-5-5')).toBe(false);
    expect(relayOffers(s, 'claude-opus-5-5[1m]')).toBe(false);
    expect(relayOffers(s, 'sonnet')).toBe(true);
    expect(relayOffers(s, 'opus[1m]')).toBe(true);
    expect(relayOffers(s, 'oneapi/claude-opus-5-5')).toBe(true);
    expect(relayOffers(s, 'ONEAPI/claude-opus-5-5[1m]')).toBe(true);
    expect(relayOffers(s, 'group/opus5-5[1m]')).toBe(true);
    expect(relayOffers(s, 'woyao/claude-opus-5-5')).toBe(false);
  });

  it('names a model as the relay does: its picker label, an alias by the model it stands for, else the id', () => {
    const s = relaySetupOf([MAGPIE]);
    expect(relayModelName(s, 'oneapi/claude-opus-5-5')).toBe('Claude Opus 5.5 · OneApi');
    expect(relayModelName(s, 'sonnet')).toBe('opus5-5 · routing group');
    expect(relayModelName(s, 'fable')).toBe('fable');
    expect(relayModelName(s, 'x/unknown')).toBe('x/unknown');
  });

  it('lists each family it maps (by alias), then its picker models', () => {
    const list = relayModelList(relaySetupOf([MAGPIE]));
    expect(list.map((m) => m.value)).toEqual(['opus', 'sonnet', 'haiku', 'group/opus5-5[1m]', 'oneapi/claude-opus-5-5[1m]', 'oneapi/deepseek-v4.1-flash[1m]']);
    expect(list[1]).toEqual({ value: 'sonnet', displayName: 'opus5-5 · routing group', description: '/model sonnet' });
  });

  it('helpers: the bare id, Claude names', () => {
    expect(bareModel(' oneapi/x[1m] ')).toBe('oneapi/x');
    expect(isClaudeName('claude-haiku-5-5')).toBe(true);
    expect(isClaudeName('Sonnet[1m]')).toBe(true);
    expect(isClaudeName('default')).toBe(true);
    expect(isClaudeName('oneapi/claude-opus-5-5')).toBe(false);
    expect(isClaudeName('deepseek-chat')).toBe(false);
  });
});
