/**
 * The own login through a relay that sets its models up itself in the user's settings files. Magpie's 「接入」 writes
 * into ~/.claude/settings.json the model Claude Code starts on (`model`), what each family stands for
 * (`ANTHROPIC_DEFAULT_<FAMILY>_MODEL`), what subagents run on (`CLAUDE_CODE_SUBAGENT_MODEL`) and its whole model list for
 * the CLI's own picker (`modelPicker.options`) — ids of its own (`oneapi/claude-opus-5-5[1m]`, `group/opus5-5[1m]`).
 *
 * Why claude-web reads it (2026-12-04, community user StickerWu, magpie in front of a OneApi relay): the 子代理 chip's
 * Sonnet 5.5 — picked from Claude's catalog, the default for new conversations — was forced over magpie's own subagent
 * model; the subagents asked magpie for a bare `claude-sonnet-5-5`, which magpie sent down its Sonnet tier (a routing
 * group whose upstream reported no cache), while the CLI, reading the same settings, asked for the subagent model set
 * there and was cached. The menus of such a conversation listed magpie's models (what the engine reported) with
 * nothing of that pick in them. A model Claude's catalog names is not one of such a relay's models: it does not mean
 * what its label says there.
 *
 * Shared by the server (runtime/user-env.ts reads the files; the runner) and the web (config.auth carries it); pure.
 */

export interface RelayModel {
  value: string;
  displayName: string;
  description?: string;
}

export type RelayFamily = 'opus' | 'sonnet' | 'haiku' | 'fable';

export interface RelaySetup {
  /** what Claude Code starts on with no model asked for: `ANTHROPIC_MODEL`, else the settings' `model` */
  main?: string;
  /** `CLAUDE_CODE_SUBAGENT_MODEL`: what its subagents run on */
  subagent?: string;
  /** `ANTHROPIC_DEFAULT_<FAMILY>_MODEL`: what `opus` / `sonnet` / `haiku` / `fable` stand for there */
  families: Partial<Record<RelayFamily, string>>;
  /** the settings' `modelPicker.options`: the models it lists for the CLI's own picker */
  options: RelayModel[];
  /** it names models that are not Claude's: a model picked from Claude's catalog is foreign there */
  ownCatalog: boolean;
}

export const RELAY_FAMILIES: readonly RelayFamily[] = ['opus', 'sonnet', 'haiku', 'fable'];
const ALIAS = /^(default|best|opusplan|opus|sonnet|haiku|fable)$/i;
const FAMILY_VAR = (f: RelayFamily) => `ANTHROPIC_DEFAULT_${f.toUpperCase()}_MODEL`;
const VARS = ['ANTHROPIC_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', ...RELAY_FAMILIES.map(FAMILY_VAR)];

/** The id without the `[1m]` the CLI takes off before sending (the window is not part of the model). */
export const bareModel = (m: string): string => m.trim().replace(/\[1m\]$/i, '').trim();
const sameModel = (a: string, b: string) => bareModel(a).toLowerCase() === bareModel(b).toLowerCase();

/** A name Claude Code resolves itself (an alias) or one of Claude's own ids. */
export function isClaudeName(m: string): boolean {
  const b = bareModel(m);
  return ALIAS.test(b) || /^claude-/i.test(b);
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The setup as the CLI sees it: `docs` are the settings files in the order the CLI layers them (user, project, local:
 * the later wins), `env` the environment it starts with (the files' `env` goes over it; '' counts as unset).
 * The picker lists of several files add up (a later label wins).
 */
export function relaySetupOf(docs: readonly unknown[], env: Record<string, string | undefined> = {}): RelaySetup {
  const vars: Record<string, string | undefined> = {};
  for (const k of VARS) vars[k] = text(env[k]);
  let model: string | undefined;
  const options = new Map<string, RelayModel>();
  for (const doc of docs) {
    if (!isObj(doc)) continue;
    if (isObj(doc.env)) for (const k of VARS) if (k in doc.env) vars[k] = text(doc.env[k]);
    if ('model' in doc) model = text(doc.model);
    const list = isObj(doc.modelPicker) ? doc.modelPicker.options : undefined;
    if (!Array.isArray(list)) continue;
    for (const o of list) {
      const value = isObj(o) ? text(o.model) : undefined;
      if (!value) continue;
      const description = text((o as Record<string, unknown>).description);
      options.set(value, { value, displayName: text((o as Record<string, unknown>).label) ?? value, ...(description ? { description } : {}) });
    }
  }
  const families: Partial<Record<RelayFamily, string>> = {};
  for (const f of RELAY_FAMILIES) { const v = vars[FAMILY_VAR(f)]; if (v) families[f] = v; }
  const main = vars.ANTHROPIC_MODEL ?? model;
  const subagent = vars.CLAUDE_CODE_SUBAGENT_MODEL;
  const out: RelaySetup = { families, options: [...options.values()], ownCatalog: false };
  if (main) out.main = main;
  if (subagent) out.subagent = subagent;
  out.ownCatalog = namedModels(out).some((m) => !isClaudeName(m));
  return out;
}

/** Every model the setup names. */
function namedModels(s: RelaySetup): string[] {
  return [s.main, s.subagent, ...RELAY_FAMILIES.map((f) => s.families[f]), ...s.options.map((o) => o.value)].filter((m): m is string => !!m);
}

/**
 * Whether `model` is one of the relay's: an alias (the CLI maps it through the setup), or a model the setup names.
 * A relay with no models of its own takes Claude's ids as they are.
 */
export function relayOffers(s: RelaySetup, model: string): boolean {
  if (!s.ownCatalog) return true;
  if (ALIAS.test(bareModel(model))) return true;
  return namedModels(s).some((m) => sameModel(m, model));
}

/** What the relay calls `model` (its picker label; an alias by the model it stands for), else the id itself. */
export function relayModelName(s: RelaySetup, model: string): string {
  const fam = RELAY_FAMILIES.find((f) => f === bareModel(model).toLowerCase());
  const target = (fam && s.families[fam]) || model;
  return s.options.find((o) => sameModel(o.value, target))?.displayName ?? target;
}

/**
 * The relay's models as the menus list them before a conversation has reported the engine's own list (a new
 * conversation, one that is not running): each family it maps (picked by its alias, as `/model opus` would be), then
 * its picker's models.
 */
export function relayModelList(s: RelaySetup): RelayModel[] {
  const fams = RELAY_FAMILIES.filter((f) => s.families[f]).map((f) => ({ value: f, displayName: relayModelName(s, f), description: `/model ${f}` }));
  return [...fams, ...s.options];
}
