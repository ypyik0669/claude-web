// The own login through a relay that names its own models (models/relay-setup.ts; magpie's 「接入」 in
// ~/.claude/settings.json), as the composer's chips show it — the same rules the runner applies (session-runner start).
import { bareModel, relayModelList, relayModelName, relayOffers, type RelayModel, type RelaySetup } from '../../../../server/src/models/relay-setup';
import { subagentTarget } from '../../../../server/src/models/subagent';
import { OWN_PROVIDER } from './menu';

export type { RelayModel, RelaySetup };

/** The setup when the relay has models of its own (the menus list those, not Claude's catalog); else undefined. */
export const ownCatalogRelay = (s: RelaySetup | null | undefined): RelaySetup | undefined => (s?.ownCatalog ? s : undefined);

/** The relay's models for a menu before a conversation reported the engine's own list (welcome, not running). */
export const relayMenuList = (s: RelaySetup | null | undefined): RelayModel[] | undefined => (s?.ownCatalog ? relayModelList(s) : undefined);

/**
 * The subagent pick a conversation on `providerId` really gets: on the own login through a relay with models of its
 * own, a model of Claude's catalog it does not offer is not applied ('' — the relay's own setting holds).
 */
export function effectiveSubagent(value: string, providerId: string, relay: RelaySetup | null | undefined): string {
  if (!value || !relay?.ownCatalog || providerId !== OWN_PROVIDER) return value;
  const t = subagentTarget(value, providerId);
  return t?.kind === 'same' && !relayOffers(relay, t.model) ? '' : value;
}

/**
 * A running conversation's list (what the engine reported) with the relay's own models it left out: Claude Code does
 * not list the model its settings start on (magpie's `model`), so the chip had no name for it and showed the raw id.
 */
export function withRelayModels<T extends { value: string; displayName: string; description?: string }>(list: T[] | undefined, relay: RelaySetup | null | undefined): (T | RelayModel)[] | undefined {
  if (!list?.length || !relay?.ownCatalog) return list;
  const have = new Set(list.map((m) => bareModel(m.value).toLowerCase()));
  const extra = relay.options.filter((o) => !have.has(bareModel(o.value).toLowerCase()));
  return extra.length ? [...list, ...extra] : list;
}

/** What Claude Code starts on there with no model asked for, by the relay's name for it (the chip's 「默认」). */
export const relayDefaultName = (relay: RelaySetup | null | undefined): string | undefined => (relay?.ownCatalog && relay.main ? relayModelName(relay, relay.main) : undefined);

/**
 * What the subagents run on with no pick of ours over the relay, by the relay's name for it: the model its settings
 * give them (`reported`: what the running conversation's runner read; else the setup's), when it gives one.
 */
export function relayFollow(relay: RelaySetup | null | undefined, reported?: string): string | undefined {
  const m = reported ?? (relay?.ownCatalog ? relay.subagent : undefined);
  if (!m) return undefined;
  return relay ? relayModelName(relay, m) : m;
}
