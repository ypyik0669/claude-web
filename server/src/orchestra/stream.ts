import { isDeepStrictEqual as equal } from 'node:util';
import type { HostState, HostStep, OrchestraEvent, OrchRun } from './types.js';
import { runSummary, type HostDelta, type HostUpdate } from './live.js';

const channels = ['events', 'calls', 'tools', 'checks', 'patches'] as const;
const skip = new Set<string>(channels);
function slice<T>(a: T[], b: T[]) {
  let at = 0;
  while (at < a.length && at < b.length && equal(a[at], b[at])) at++;
  return { at, tail: b.slice(at) };
}

export function difference(previous: OrchRun, current: OrchRun): HostDelta | undefined {
  const a = previous.host,
    b = current.host;
  if (!a || !b || previous.id !== current.id || a.revision >= b.revision) return;
  const delta: HostDelta = {
    from: a.revision,
    values: { revision: b.revision },
    unset: [],
    lanes: {},
    nodes: {},
    state: { state: current.state, error: current.error, finishedAt: current.finishedAt },
    steps: slice(previous.workflow as HostStep[], current.workflow as HostStep[]),
  };
  for (const [id, node] of Object.entries(current.nodes)) if (!equal(node, previous.nodes[id])) delta.nodes[id] = node;
  type Value = keyof Omit<HostState, (typeof channels)[number]>;
  for (const key of Object.keys(a) as Value[]) if (!skip.has(key) && !Object.hasOwn(b, key)) delta.unset.push(key);
  for (const key of Object.keys(b) as Value[])
    if (!skip.has(key) && !equal(a[key], b[key])) Object.assign(delta.values, { [key]: b[key] });
  for (const key of channels) {
    const part = slice<unknown>(a[key], b[key]);
    if (part.at !== a[key].length || part.tail.length) Object.assign(delta.lanes, { [key]: part });
  }
  return delta;
}

/** Serialize at most twice per checkpoint, regardless of the number of
 * windows. The idle list is small. Only an open run gets its incremental log. */
export class RunStream<Client extends object> {
  private watching = new WeakMap<Client, Set<string>>();
  private last = new Map<string, OrchRun>();
  watch(client: Client, id: string, observe: boolean) {
    const ids = this.watching.get(client) ?? new Set<string>();
    if (observe) ids.add(id);
    else ids.delete(id);
    this.watching.set(client, ids);
  }
  publish(
    run: OrchRun,
    removed: boolean | undefined,
    clients: Iterable<Client>,
    send: (client: Client, text: string) => void,
  ) {
    const encode = (event: OrchestraEvent) => JSON.stringify({ type: 'event', event });
    const summary = runSummary(run);
    const entry: HostUpdate = { kind: 'orchestra.host.update', summary, removed };
    let index: string | undefined, full: string | undefined;
    const previous = this.last.get(run.id);
    for (const client of clients) {
      const watched = this.watching.get(client);
      if (removed) watched?.delete(run.id);
      if (!watched?.has(run.id)) {
        send(client, (index ??= encode(entry)));
        continue;
      }
      if (!full) {
        const delta = previous && difference(previous, run);
        full = encode(delta ? { ...entry, delta } : { kind: 'orchestra.changed', run });
      }
      send(client, full);
      if (run.state === 'cancelled' || run.state === 'failed' || run.state === 'done') watched.delete(run.id);
    }
    if (full && run.state === 'running' && !removed) this.last.set(run.id, run);
    else this.last.delete(run.id);
  }
}
