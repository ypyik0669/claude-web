import { it, expect } from 'vitest';
import { RunStream, difference } from './stream.js';
import { mergeHostUpdate, runSummary } from './live.js';
import type { OrchRun, OrchestraEvent } from './types.js';

const visible = (r: unknown) => JSON.parse(JSON.stringify(r));
function fixture() {
  return {
    id: 'f',
    state: 'running',
    workflowId: 'host',
    name: 'Job',
    cwd: '/root',
    startedAt: 1,
    input: 'original prompt',
    workflow: [{ id: 'a', kind: 'host', role: 'produce', title: 'Proposal', dependsOn: [] }],
    nodes: { a: { state: 'done', sessionIds: [], output: 'private draft' } },
    host: {
      version: 1,
      revision: 1,
      draft: 'private draft',
      calls: [],
      events: [],
      checks: [],
      patches: [],
      tools: [],
    },
  } as unknown as OrchRun;
}

it('applies exact committed revisions including deleted fields, rotations and updates in place', () => {
  const a = fixture(),
    h = a.host!;
  h.calls.push({ id: 'one', nodeId: 'a', at: 2, pin: 'p', status: 'started' });
  h.events.push({ seq: 1, at: 2, kind: 'start', message: 'hi' });
  h.patches.push({ id: 'key', nodeId: 'a', changes: [] });
  const advance = (b: OrchRun) => {
    b.host!.revision++;
    const event = visible({ summary: runSummary(b), delta: difference(a, b) });
    expect(mergeHostUpdate(undefined, event)).toBeUndefined();
    expect(mergeHostUpdate({ ...a, id: 'other' }, event)).toBeUndefined();
    expect(mergeHostUpdate(b, event)).toBeUndefined();
    expect(visible(mergeHostUpdate(a, event))).toEqual(visible(b));
    Object.assign(a, visible(b));
  };
  let b = visible(a);
  b.host.calls[0].status = 'ok';
  b.host.events = [{ seq: 2, at: 4, kind: 'waiting', message: 'Approval' }];
  b.host.gate = 'key';
  b.state = 'waiting';
  b.workflow.push({ kind: 'host', id: 'b', role: 'gate', title: 'Confirm', dependsOn: ['a'] });
  b.nodes.b = { state: 'waiting', sessionIds: [], startedAt: 5 };
  advance(b);
  b = visible(a);
  delete b.host.gate;
  b.host.patches[0].choice = 'reject';
  b.state = 'cancelled';
  b.finishedAt = 6;
  b.nodes.b.state = 'done';
  advance(b);
});
it('publishes a gate notification without capability or content, and drops closed subscriptions', () => {
  const stream = new RunStream<object>(),
    viewer = {},
    idle = {};
  const events = new Map<object, OrchestraEvent[]>();
  const send = (client: object, raw: string) =>
    events.set(client, [...(events.get(client) ?? []), JSON.parse(raw).event]);
  const r = fixture();
  stream.watch(viewer, r.id, true);
  stream.publish(visible(r), false, [viewer, idle], send);
  r.state = 'waiting';
  r.host!.revision = 2;
  r.host!.gate = 'private-token';
  r.workflow.push({ kind: 'host', id: 'b', role: 'gate', title: 'Confirm', dependsOn: ['a'] });
  r.nodes.b = { state: 'waiting', sessionIds: [], startedAt: 5 };
  stream.publish(visible(r), false, [viewer, idle], send);
  expect(events.get(viewer)![0].kind).toBe('orchestra.changed');
  expect(events.get(viewer)![1]).toMatchObject({ delta: { from: 1, values: { gate: 'private-token' } } });
  expect(events.get(idle)![1]).toMatchObject({ summary: { attention: { id: 'b', title: 'Confirm', at: 5 } } });
  expect(JSON.stringify(events.get(idle))).not.toMatch(/private|original prompt/);
  stream.watch(viewer, r.id, false);
  stream.publish(visible(r), true, [viewer, idle], send);
  expect(events.get(viewer)![2]).toEqual(events.get(idle)![2]);
  expect(JSON.stringify(events.get(viewer)![2])).not.toMatch(/private|original prompt/);
});
