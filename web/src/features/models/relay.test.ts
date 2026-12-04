import { describe, expect, it } from 'vitest';
import { relaySetupOf } from '../../../../server/src/models/relay-setup';
import { effectiveSubagent, ownCatalogRelay, relayDefaultName, relayFollow, relayMenuList, withRelayModels } from './relay';

// what magpie's 「接入」 writes into ~/.claude/settings.json (models/relay-setup.ts)
const MAGPIE = relaySetupOf([{
  model: 'oneapi/claude-opus-5-5[1m]',
  modelPicker: { options: [{ model: 'oneapi/claude-opus-5-5[1m]', label: 'Claude Opus 5.5 · OneApi' }, { model: 'group/opus5-5[1m]', label: 'opus5-5 · routing group' }] },
  env: { CLAUDE_CODE_SUBAGENT_MODEL: 'oneapi/claude-opus-5-5[1m]', ANTHROPIC_DEFAULT_SONNET_MODEL: 'group/opus5-5[1m]' },
}]);
const PLAIN = relaySetupOf([{ env: { ANTHROPIC_BASE_URL: 'https://relay.example', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-sonnet-4-6' } }]);

describe('the composer’s view of a relay with models of its own (StickerWu 2026-12-04)', () => {
  it('a subagent pick from Claude’s catalog is not what such a relay runs: shown as following the relay', () => {
    expect(effectiveSubagent('cw-x:claude:claude-sonnet-5-5', 'claude', MAGPIE)).toBe('');
    expect(effectiveSubagent('claude-sonnet-5-5', 'claude', MAGPIE)).toBe('');
    // the relay's own models and the aliases it maps are applied
    expect(effectiveSubagent('cw-x:claude:group/opus5-5[1m]', 'claude', MAGPIE)).toBe('cw-x:claude:group/opus5-5[1m]');
    expect(effectiveSubagent('cw-x:claude:haiku', 'claude', MAGPIE)).toBe('cw-x:claude:haiku');
    // another provider's model goes through the split route, whatever the relay is
    expect(effectiveSubagent('cw-x:p1:gpt-mini', 'claude', MAGPIE)).toBe('cw-x:p1:gpt-mini');
    // a provider conversation, a relay of Claude ids only, claude.ai itself: as picked
    expect(effectiveSubagent('cw-x:claude:claude-sonnet-5-5', 'p1', MAGPIE)).toBe('cw-x:claude:claude-sonnet-5-5');
    expect(effectiveSubagent('cw-x:claude:claude-sonnet-5-5', 'claude', PLAIN)).toBe('cw-x:claude:claude-sonnet-5-5');
    expect(effectiveSubagent('cw-x:claude:claude-sonnet-5-5', 'claude', undefined)).toBe('cw-x:claude:claude-sonnet-5-5');
  });
  it('names the relay’s subagent model and default as the relay does; nothing for a relay of Claude ids only', () => {
    expect(relayFollow(MAGPIE)).toBe('Claude Opus 5.5 · OneApi');
    expect(relayFollow(MAGPIE, 'group/opus5-5[1m]')).toBe('opus5-5 · routing group');
    expect(relayFollow(undefined, 'x/sub')).toBe('x/sub');
    expect(relayFollow(PLAIN)).toBeUndefined();
    expect(relayDefaultName(MAGPIE)).toBe('Claude Opus 5.5 · OneApi');
    expect(relayDefaultName(PLAIN)).toBeUndefined();
  });
  it('a running conversation’s list gets the relay’s models the engine left out (the one its settings start on)', () => {
    const reported = [{ value: 'default', displayName: 'Default (recommended)' }, { value: 'group/opus5-5[1m]', displayName: 'opus5-5 · routing group' }];
    expect(withRelayModels(reported, MAGPIE)?.map((m) => m.value)).toEqual(['default', 'group/opus5-5[1m]', 'oneapi/claude-opus-5-5[1m]']);
    // one the engine listed without its [1m] is not added twice; nothing for a relay of Claude ids only / no list yet
    expect(withRelayModels([{ value: 'oneapi/claude-opus-5-5', displayName: 'x' }, { value: 'group/opus5-5', displayName: 'y' }], MAGPIE)).toHaveLength(2);
    expect(withRelayModels(reported, PLAIN)).toBe(reported);
    expect(withRelayModels(undefined, MAGPIE)).toBeUndefined();
  });
  it('the menu list before the engine reports one: the relay’s, never for a relay of Claude ids only', () => {
    expect(relayMenuList(MAGPIE)?.map((m) => m.value)).toEqual(['sonnet', 'oneapi/claude-opus-5-5[1m]', 'group/opus5-5[1m]']);
    expect(relayMenuList(PLAIN)).toBeUndefined();
    expect(ownCatalogRelay(PLAIN)).toBeUndefined();
    expect(ownCatalogRelay(MAGPIE)).toBe(MAGPIE);
  });
});
