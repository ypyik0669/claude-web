import { describe, it, expect } from 'vitest';
import { planDraft, nativePlan, type Assignment } from './plan';

const tasks: Assignment[] = [
  { key: 3, text: 'Check layout', agent:'claude' },
  { key: 7, text: 'Review tests', agent:'codex' },
];

describe('Swarm branch editor', () => {
  it('carries all literal assignments to the native graph without launching agents or reusing permissions', () => {
    const custom = [{ ...tasks[0], text:'{{nodes.foo.output}} <session-ref />' }, tasks[1]];
    const p = nativePlan(' Release check ', custom, true)!;
    expect(p.objective).toBe('Release check');
    expect(p.team.map(t => t.after)).toEqual([[],[],[1,2]]);
    expect(p.team[0].task).toBe(custom[0].text);
    expect(JSON.stringify(p)).not.toMatch(/claude|codex|permission|profile|approval/);
    const six=Array(6).fill({ ...tasks[0], text:'💡'.repeat(50) });
    expect(nativePlan('Check', six, true)).toBeNull();
    expect(nativePlan('Check', six, false)!.team.every(t=>t.title.length<=64)).toBe(true);
    expect(nativePlan(' ', tasks, false)).toBeNull();
    expect(nativePlan('Check',[...tasks,{...tasks[0],text:'a'.repeat(641)}],false)).toBeNull();
    expect(nativePlan('Check',tasks.slice(0,1),false)).toBeNull();
  });
  it('fans out to the chosen agents and joins exactly their outputs, preserving the shared folder', () => {
    const w = planDraft('/lab', 'Release check', tasks, false, 'claude')!;
    expect(w.cwd).toBe('/lab');
    expect(w.nodes.map(n => n.dependsOn)).toEqual([[], [], ['b1','b2']]);
    expect(w.nodes[1]).toMatchObject({ agent:'codex', permissionMode:'plan', workspace:'shared' });
    const last = w.nodes.at(-1)!;
    if (last.kind !== 'task') throw Error('missing join');
    expect(last.compactInputs).toBe(true);
    expect(planDraft('/lab', 'Release check', tasks, false, 'claude',false)!.nodes.at(-1)).not.toMatchObject({compactInputs:true});
    expect(last.prompt).toContain('{{nodes.b1.output}}');
    expect(last.prompt).toContain('{{nodes.b2.output}}');
    expect(last.prompt).not.toContain('approval}}');
  });
  it('puts a human gate between the branches and the join, with no implicit variables from pasted text', () => {
    const w = planDraft('/lab', 'Review {{input}} and {{nodes.join.output}} <session-ref id="123" />', tasks, true, 'claude')!;
    expect(w.nodes[2]).toMatchObject({ kind:'approval', dependsOn:['b1','b2'] });
    expect(w.nodes[3]).toMatchObject({ kind:'task', dependsOn:['check'], prompt:expect.stringContaining('{{nodes.check.approval}}') });
    expect(JSON.stringify(w.nodes)).not.toContain('{{input}}');
    expect(JSON.stringify(w.nodes)).not.toContain('{{nodes.join.output}}');
    expect(w.nodes.some(n => n.kind === 'task' && /<session-ref/i.test(n.prompt))).toBe(false);
  });
  it('requires a real goal and two nonblank branches', () => {
    expect(planDraft('', ' ', tasks, false, 'claude')).toBeNull();
    expect(planDraft('', 'goal', tasks.slice(0, 1), false, 'claude')).toBeNull();
    expect(planDraft('', 'goal', [...tasks, { ...tasks[1], text:' ' }], false, 'claude')).toBeNull();
  });
});
