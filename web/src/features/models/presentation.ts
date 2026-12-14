import { CATALOG } from '@catalog';

// Only format canonical wire IDs. A provider nickname, a gateway strategy, and a version-pinned
// build must remain distinguishable. Never feed the display label back into a switch request.
// Dynamic lists can include IDs outside the CLI fallback catalog. Label them only if
// the provider actually reports them. This never adds a model to a provider's menu.
const names = new Map<string, string>([
  ['gemini-4-neon', 'Gemini 4 Neon'],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
]);
for (const catalog of Object.values(CATALOG)) {
  for (const { id, label } of catalog?.models ?? []) {
    if (!/^(?:claude-|gemini-|gpt-)/.test(id) || /-\d{8}$/.test(id)) continue;
    names.set(id, id.startsWith('gpt-') && !/^GPT/i.test(label) ? `GPT-${label}` : label);
  }
}

export function displayModelId(id: string): string {
  return names.get(id) ?? id;
}

/** The routing label is also the tooltip. Split only a provider's actual separator. */
export function splitChipLabel(label: string, provider: boolean) {
  const sep = provider ? label.lastIndexOf(' / ') : -1;
  const title = label.slice(sep < 0 ? 0 : sep + 3);
  const suffix = title.indexOf(' · ');
  const id = suffix < 0 ? title : title.slice(0, suffix);
  return { source: sep < 0 ? '' : label.slice(0, sep), title: displayModelId(id) + title.slice(id.length) };
}
