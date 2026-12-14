import type { CheckId } from './types.js';

/** One source of truth for the command displayed at consent and the argv the
 * host actually executes. Neither the model nor the client supplies flags. */
export const presets = {
  node: ['node', '--test'],
  npm: ['npm', 'test'],
  typecheck: ['npm', 'run', 'typecheck'],
  cargo: ['cargo', 'test'],
  go: ['go', 'test', './...'],
  pytest: ['python', '-m', 'pytest'],
} as const satisfies Record<CheckId, readonly string[]>;

export const checkCommand = (id: CheckId) => presets[id].join(' ');
export const checks = (Object.keys(presets) as CheckId[]).map((id) => ({ id, command: checkCommand(id) }));
