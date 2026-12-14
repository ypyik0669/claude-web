import type { NodeRunState } from '../orchestra/types.js';
import { tr } from '../i18n/index.js';
import { WASM } from './kernel.generated.js';

interface Policy {
  memory: WebAssembly.Memory;
  table(): number;
  dispatch(len: number, parallel: number): number;
  transition(event: number, edit: number, repairs: number, limit: number, repeated: number): number;
  admit(used: number, limit: number, tokens: number, cap: number, unknown: number, elapsed: number, ms: number): number;
}

const states = ['pending', 'running', 'waiting', 'done', 'failed', 'skipped', 'cancelled'] as const;
const access = ['normal', 'manual', 'exclusive'] as const;
const actions = ['hold', 'dispatch', 'ask', 'skip'] as const;
const results = ['running', 'waiting', 'done', 'failed'] as const;
const events = [
  'planned',
  'joined',
  'answered',
  'proposed',
  'applied',
  'passed',
  'failed',
  'accepted',
  'rejected',
  'revise',
  'clarified',
] as const;
const next = ['stop', 'expand', 'produce', 'gate', 'check', 'review', 'repair', 'investigate', 'deliver'] as const;
const reasons = ['allow', 'calls', 'unknown', 'tokens', 'timeout'] as const;
export type HostEvent = (typeof events)[number];
export type Transition = (typeof next)[number];
export interface GraphRow {
  id: string;
  dependsOn: readonly string[];
  state: NodeRunState;
  access: (typeof access)[number];
}
const ROW = 24;

let native: Policy | undefined;
function policy() {
  return (native ??= new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(WASM, 'base64')))
    .exports as unknown as Policy);
}

const invalid = (): never => {
  throw new Error(tr('任务图无效，请检查节点、依赖和执行状态'));
};
function u32(n: number) {
  return Number.isSafeInteger(n) && n >= 0 ? Math.min(n, 0xffff_ffff) : invalid();
}

/** Reuse the layout of an active graph, not its state, grants or decisions.
 * Keep a private copy of dependencies so even in-place edits invalidate it.
 * Weak keys let a closed workflow release its topology with its owner. */
interface Layout {
  ids: string[];
  deps: string[][];
  masks: Uint32Array;
}
const layouts = new WeakMap<object, Layout>();

function sameLayout(rows: readonly GraphRow[], layout: Layout) {
  if (rows.length !== layout.ids.length) return false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i],
      deps = layout.deps[i];
    if (row.id !== layout.ids[i] || row.dependsOn.length !== deps.length) return false;
    for (let j = 0; j < deps.length; j++) if (deps[j] !== row.dependsOn[j]) return false;
  }
  return true;
}

function layoutOf(rows: readonly GraphRow[], owner: object) {
  const known = layouts.get(owner);
  if (known && sameLayout(rows, known)) return known;
  const masks = new Uint32Array(rows.length * 2),
    index = new Map<string, number>();
  const ids: string[] = [],
    deps: string[][] = [];
  for (let i = 0; i < rows.length; i++) {
    const id = rows[i].id;
    if (!id || index.has(id)) invalid();
    ids.push(id);
    index.set(id, i);
  }
  for (let i = 0; i < rows.length; i++) {
    deps.push([...rows[i].dependsOn]);
    for (const dep of deps[i]) {
      const pos = index.get(dep) ?? invalid();
      const word = i * 2 + (pos >>> 5),
        bit = 1 << (pos & 31);
      if (masks[word] & bit) invalid();
      masks[word] |= bit;
    }
  }
  const layout = { ids, deps, masks };
  layouts.set(owner, layout);
  return layout;
}

let exchange: DataView | undefined;
/** All access to shared WebAssembly memory is synchronous. Copy back values, never views. */
export function schedule(rows: readonly GraphRow[], parallel: number, owner: object = rows) {
  const limit = u32(parallel);
  if (!rows.length || rows.length > 64 || !limit) invalid();
  const { masks } = layoutOf(rows, owner);
  const mod = policy();
  if (exchange?.buffer !== mod.memory.buffer) exchange = new DataView(mod.memory.buffer, mod.table(), 64 * ROW);
  const view = exchange;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    view.setUint32(i * ROW, masks[2 * i], true);
    view.setUint32(i * ROW + 4, masks[2 * i + 1], true);
    view.setUint32(i * ROW + 8, states.indexOf(row.state), true);
    view.setUint32(i * ROW + 12, access.indexOf(row.access), true);
  }
  const state = results[mod.dispatch(rows.length, limit)] ?? invalid();
  return {
    state,
    rows: rows.map(({ id }, i) => ({
      id,
      action: actions[view.getUint32(i * ROW + 16, true)] ?? invalid(),
      layer: view.getUint32(i * ROW + 20, true),
    })),
  };
}

export function transition(
  event: HostEvent,
  edit: boolean,
  repairs: number,
  limit: number,
  repeated = false,
): Transition {
  return (
    next[policy().transition(events.indexOf(event), Number(edit), u32(repairs), u32(limit), Number(repeated))] ??
    invalid()
  );
}

export function admit(
  used: number,
  limit: number,
  tokens: number,
  cap: number,
  unknown: boolean,
  elapsed: number,
  ms: number,
) {
  return (
    reasons[policy().admit(u32(used), u32(limit), u32(tokens), u32(cap), Number(unknown), u32(elapsed), u32(ms))] ??
    invalid()
  );
}
