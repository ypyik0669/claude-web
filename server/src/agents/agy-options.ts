import type { EffortLevel, PermissionMode, ReportedModel } from '../protocol.js';

/** agy owns auth. Do not let inherited developer credentials select a metered API/ADC login. */
export function agyEnvironment(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...extra };
  for (const key of Object.keys({ ...process.env, ...extra })) {
    if (/^(?:AGY_ADC_AUTH|GEMINI_API_KEY|GOOGLE_(?:API_KEY|GEMINI_API_KEY|AI_ULTRA_API_KEY|APPLICATION_CREDENTIALS|GENAI_USE_VERTEXAI|CLOUD_(?:PROJECT|QUOTA_PROJECT|LOCATION))|CLAUDE_WEB_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_(?:API_KEY|AUTH_TOKEN)|OPENAI_API_KEY)$/i.test(key)) env[key] = undefined;
  }
  return env;
}

interface Choice { value: string; name?: string; description?: string }
interface Option { id: string; type?: string; currentValue?: string; options?: (Choice | { options: Choice[] })[] }
interface Reply {
  configOptions?: Option[];
  models?: { availableModels?: { modelId: string; name?: string; description?: string }[]; currentModelId?: string };
  modes?: { availableModes?: { id: string }[]; currentModeId?: string };
}

function choices(option?: Option): Choice[] {
  if (!Array.isArray(option?.options)) return [];
  return option.options.flatMap((o) => o && 'options' in o ? o.options : [o as Choice])
    .filter((o) => typeof o?.value === 'string' && !!o.value);
}

const efforts: Partial<Record<string, EffortLevel>> = {
  low: 'low', medium: 'medium', high: 'high', extra: 'xhigh', xhigh: 'xhigh', extrahigh: 'xhigh', max: 'max',
};
const modes: Partial<Record<string, PermissionMode>> = {
  default: 'default', acceptedits: 'acceptEdits', plan: 'plan', auto: 'auto',
};
function lookup<T extends string>(map: Partial<Record<string, T>>, s: string): T | undefined {
  const key = s.toLowerCase().replace(/[^a-z]/g, '');
  return Object.hasOwn(map, key) ? map[key] : undefined;
}
function parseChoices<T extends string>(option: Option | undefined, map: Partial<Record<string, T>>) {
  const values = new Map<T, string>();
  let current: T | undefined;
  for (const o of choices(option)) {
    const level = lookup(map, o.value) ?? (typeof o.name === 'string' ? lookup(map, o.name) : undefined);
    if (!level) continue;
    values.set(level, o.value);
    if (o.value === option?.currentValue) current = level;
  }
  return { values, current };
}

/** Config options are complete snapshots. A model change can replace the entire thinking ladder. */
export function agyOptions(reply: Reply) {
  const option = (id: string) => Array.isArray(reply?.configOptions)
    ? reply.configOptions.find((o) => o?.id === id && (!o.type || o.type === 'select')) : undefined;
  const model = option('model');
  const current = model?.currentValue ?? reply?.models?.currentModelId;
  const list = choices(model);
  const legacy = reply?.models?.availableModels;
  const models: ReportedModel[] = (list.length || !Array.isArray(legacy) ? list
    : legacy.map((m) => ({ value: m.modelId, name: m.name, description: m.description }))).map((o) => ({
    value: o.value, displayName: o.name || o.value, description: o.description,
  }));
  const mode = option('mode');
  const oldModes = reply?.modes?.availableModes;
  const permissions = parseChoices(mode ?? (Array.isArray(oldModes) ? { id: 'mode', currentValue: reply.modes?.currentModeId,
    options: oldModes.map((m) => ({ value: m.id })) } : undefined), modes);
  return {
    models, current, modelConfig: !!model, modeConfig: !!mode,
    permissions, effort: parseChoices(option('thought_level'), efforts),
  };
}
