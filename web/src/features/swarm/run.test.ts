import { describe, expect, it } from 'vitest';
import type { BgAgent, BgSession, BgTask } from '@shared';
import type { AssistantItem, Block, ToolUseBlock } from '@/model/conversation';
import { branches, duration, firstLine, isDelegate, rollup } from './run';
import { fetchedPages, story, trace } from './trace';

function tool(id: string, more: Partial<ToolUseBlock> = {}): ToolUseBlock {
  return { type: 'tool_use', id, name: 'Agent', input: { description: 'job ' + id },
    startedAt: 90000, status: 'running', children: [], ...more };
}
const result = (at: number, structured?: unknown) => ({ content: 'ok', isError: false, ts: new Date(at).toISOString(), structured });
const agent = (key: string, state: BgAgent['state']): BgAgent => ({ key, state, label: 'branch ' + key, color: 2, beats: [] });
const snapshot = (more: Partial<BgTask>): BgSession => ({
  sessionId: 's', updatedAt: 500, tasks: [{
    id: 'task', kind: 'workflow', description: 'work', status: 'running', startedAt: 100, agents: [],
    toolUseId: 'a', ...more,
  }],
  events: [{ taskId: 'task', agent: 'b', at: 300, who: 'worker', text: 'read B', tone: 'tool' },
    { taskId: 'task', agent: 'a', at: 350, who: 'worker', text: 'read A', tone: 'tool' }],
});
const build = (tools: ToolUseBlock[], bg?: BgSession, live = false, wait: string[] = []) =>
  branches(tools, bg, live, new Set(wait), new Map([['a', 200], ['b', 500]]));

describe('same work in the timeline and task map', () => {
  it('identifies only delegate tools, using replay timestamps and wall time, never summed durations', () => {
    expect(['Agent', 'Task', 'Workflow', 'TaskCreate', 'Read'].map(isDelegate)).toEqual([true, true, true, false, false]);
    const rows = build([
      tool('a', { status: 'done', result: result(800, { totalTokens: 20, totalToolUseCount: 1 }) }),
      tool('b', { status: 'done', result: result(1000, { totalTokens: 25, totalToolUseCount: 4 }) }),
    ]);
    expect(rows.map(r => duration(r, 99999))).toEqual([600, 500]);
    expect(rollup(rows, 99999)).toMatchObject({ done: 2, total: 2, ms: 800, tokens: 45, calls: 5 });
  });
  it('does not attribute parent totals or unrelated tools to individual workflow agents', () => {
    const bg = snapshot({ agents: [agent('a', 'running'), agent('b', 'queued')], tokens: 200, toolUses: 7 });
    const rows = build([tool('a', { name: 'Workflow', status: 'done', result: result(500) })], bg, true);
    expect(rows.map(r => r.state)).toEqual(['active', 'pending']);
    expect(rows.map(r => r.activity.map(a => a.text))).toEqual([['read A'], ['read B']]);
    expect(rollup(rows, 900)).toMatchObject({ total: 2, queued: 1, calls: undefined, tokens: undefined, ms: undefined });
    expect(new Set(rows.map(r => r.id)).size).toBe(2);
  });
  it('permissions beat running, stopped snapshots beat stale agent status and an ended task cannot keep spinning', () => {
    const a = tool('a');
    expect(build([a], undefined, true, ['a'])[0].state).toBe('waiting');
    expect(build([a], snapshot({ status: 'stopped', agents: [agent('x', 'running')] }), true)[0].state).toBe('stopped');
    expect(build([a], snapshot({ status: 'completed', agents: [agent('x', 'running')] }))[0].state).toBe('unknown');
    expect(build([a])[0].state).toBe('unknown');
    expect(build([tool('a', { status: 'error' })])[0].state).toBe('failed');
    expect(build([tool('a', { stopped: true })])[0].state).toBe('stopped');
  });
  it('a launch acknowledgement is not the result, and unknown measurements are not zero', () => {
    const a = tool('a', { status: 'done', result: result(210, { status: 'async_launched' }) });
    const b = tool('b', { status: 'done', result: result(660, { totalTokens: 10, totalDurationMs: 115 }) });
    const rows = build([a, b]);
    expect(rows[0].state).toBe('launched');
    expect(rows[0].outcome).toBeUndefined();
    expect(duration(rows[0], 900)).toBeUndefined();
    expect(rollup(rows, 900).ms).toBeUndefined();
    expect(duration(rows[1], 1000)).toBe(115);
    expect(rollup(rows, 1000).tokens).toBeUndefined();
    expect(build([a], snapshot({ kind: 'agent', agents: [agent('abc', 'running')] }))[0].state).toBe('active');
  });
  it('renders actual outcomes without stale success or parent launch messages', () => {
    const a = tool('a', { status:'done', result:result(400) });
    expect(build([a])[0].outcome).toBe('ok');
    expect(build([tool('a', { status:'done' })])[0].state).toBe('unknown');
    const bg = snapshot({ kind:'agent', status:'failed', reason:'boom', agents:[agent('x','done')] });
    expect(build([a], bg)[0]).toMatchObject({ state:'failed', outcome:'boom' });
    const split = snapshot({ agents:[agent('a','done'),agent('b','running')] });
    expect(build([a], split).every(b => !b.outcome)).toBe(true);
    expect(firstLine('**Done**\nagentId: a')).toBe('Done');
    expect(firstLine('<system-reminder>\ninternal')).toBe('');
    expect(firstLine('agentId: a\n<usage>...')).toBe('');
  });
  it('keeps the most recent four actions scoped to the branch', () => {
    const bg = snapshot({ agents:[{ ...agent('a','running'), lastTool:'Bash', lastSummary:'test' }] });
    for (const text of ['1','1','2','3','4','4']) bg.events.push({ ...bg.events[1], text });
    const first = build([tool('a')],bg)[0];
    expect(first.activity.map(a => a.text)).toEqual(['2','3','4','test']);
    expect(first.activity.at(-1)?.name).toBe('Bash');
  });
  it('aligns bars by wall time, omitting unknown, queued and inverted intervals', () => {
    const [a,b] = build([tool('a',{ status:'done', result:result(1200) }),tool('b')],undefined,true);
    const t = trace([a,b,{...b,id:'c',since:1400}, {...b,id:'d',state:'pending'}, {...b,id:'e',since:undefined}],900);
    expect(t.span).toEqual(1000);
    expect(t.bars.size).toBe(2);
    expect(t.bars.get('a')).toEqual({ from:0, width:1 });
    expect(t.bars.get('b')).toEqual({ from:.3, width:.4 });
    expect(trace([{...a,since:undefined,ms:420}],900).span).toBe(420);
    expect(trace([{...a,until:a.since}],900).bars.get('a')).toEqual({ from:0, width:0 });
  });
  const item = (...blocks: Block[]): AssistantItem => ({ id:'r', kind:'assistant', parentToolUseId:null, streaming:false, blocks });
  it('links the answer only to the final top-level dispatch and skips hidden kickoffs', () => {
    const a = tool('a', { children:[item(tool('nested'))] });
    const body = { work:true, process:[item(a,tool('b'))], final:[item({ type:'text', text:'Answer' })], tail:[] };
    const r = story(body, { text:'private', hidden:true });
    expect(r?.goal).toBe('');
    expect(r?.tools.map(t => t.id)).toEqual(['a','b']);
    expect(r?.answer).toEqual({ after:'b',text:'Answer',streaming:false });
    body.process.push(item(tool('c',{ name:'Grep' })));
    expect(story(body)?.answer).toBeUndefined();
  });
  it('counts only pages successfully read, ignoring duplicates, failed fetches and search results', () => {
    const page = (url:string) => tool('web',{ name:'WebFetch', input:{ url }, status:'done', result:result(500) });
    const p = page('https://example.org/page');
    const children = [item(p,page('https://example.org/page#fragment'),page('file:///example'),{...page('https://example.org/no'),status:'error'},
      {...page('https://example.org/results'),name:'WebSearch'})];
    expect(fetchedPages([tool('a',{ children })])).toBe(1);
  });
});
