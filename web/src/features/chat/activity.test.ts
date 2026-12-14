import { expect, it } from 'vitest';
import type { ToolUseBlock } from '@/model/conversation';
import { activityPlan, activityRows } from './activity';

const calls = (length: number) => Array.from({ length }, (_, i): ToolUseBlock => ({
  type: 'tool_use', id: String(i), name: 'Bash', children: [], input: {}, status: 'done',
}));

it('keeps the tail of a long run, including concurrent steps and their real outcomes', () => {
  const tools = calls(551);
  const waiting = new Set<string>();
  const visible = () => activityRows(tools, waiting, true, {}).flatMap<string | number>(r => 'hidden' in r ? r.hidden : r.steps.map(t => t.id));
  expect(activityPlan(tools, waiting)).toMatchObject({ state: 'done', done: 551 });
  expect(visible()).toEqual([547, '547', '548', '549', '550']);
  tools[545].status = 'running';
  tools[550].status = 'running';
  expect(activityPlan(tools, waiting)).toMatchObject({ state: 'active', done: 549, active: 2 });
  tools[12].result = { content: 'denied', isError: true };
  expect(activityPlan(tools, waiting)).toMatchObject({ state: 'failed', failed: 1 });
  expect(visible()).toEqual([12, '12', 532, '545', '546', '547', '548', '549', '550']);
  waiting.add('550');
  expect(activityPlan(tools, waiting)).toMatchObject({ state: 'waiting', active: 1, busy: 2, failed: 1 });
});

it('never rolls a stopped, open or child step into successful history', () => {
  const tools = calls(20);
  tools[4].stopped = true;
  tools[0].children.push({ kind: 'system', id: 'notice', text: 'status', subtype: 'notice' });
  expect(activityPlan(tools, new Set())).toMatchObject({ state: 'stopped', failed: 0 });
  const visible = activityRows(tools, new Set(), true, { '8': true }).flatMap(r => 'hidden' in r ? [] : r.steps.map(t => t.id));
  expect(visible).toEqual(['0', '4', '8', '16', '17', '18', '19']);
  const expanded = activityRows(tools, new Set(), false, {});
  expect(expanded.filter(r => 'steps' in r && r.steps.length === 1).map(r => r.key)).toEqual(['0', '4']);
});

it('groups literal shell reads separately from other commands when the full run is open', () => {
  const tools = calls(5);
  tools[0].input = { command: "/bin/zsh -lc 'cat foo.ts'" };
  const rows = activityRows(tools, new Set(), false, {});
  expect(rows.map(r => r.key)).toEqual(['0', '1']);
});
