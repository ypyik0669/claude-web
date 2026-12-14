import type { AgentKind, HostBranch, OrchNode, OrchTaskNode } from '@shared';
import { tr } from '@/i18n';
import type { WorkflowDraft } from '../orchestra/WorkflowEditor';

export interface Assignment { key: number; text: string; agent: AgentKind }

// Plan text is literal. Only the join that we construct below introduces workflow references.
const literal = (s: string) => s.trim().replace(/<session-ref/gi, '&lt;session-ref')
  .replace(/\{\{(?=\s*(?:input|nodes\.[\w-]+\.(?:output|approval))\s*\}\})/g, '{ {');
const line = (s: string) => Array.from(s.trim().replace(/\s+/g, ' ')).slice(0, 62).join('');

/** Transfer only the shared goal and assignments. Model selection stays on
 * the confirmation screen. Agent names and grants have no implicit mapping
 * to a provider, and no template expansion takes place on this path. */
export function nativePlan(goal:string, jobs:Assignment[], compare:boolean){
  const objective=goal.trim();
  if(!objective || objective.length>8000 || jobs.length<2 || jobs.length+(compare?1:0)>6)return null;
  const team:HostBranch[]=[];
  for(const job of jobs){
    const task=job.text.trim();
    if(!task || task.length>640)return null;
    const title=Array.from(task.replace(/\s+/g,' ')).slice(0,26).join('');
    team.push({title:(team.length+1)+' · '+title,task,after:[]});
  }
  if(compare)team.push({
    title:tr('交叉核对'),after:team.map((_,i)=>i+1),
    task:tr('交叉核对各个分支的证据，找出分歧、遗漏和反例。保留尚未证实的部分。')
  });
  return {objective,team};
}

export function planDraft(cwd: string, goal: string, jobs: Assignment[], review: boolean, lead: AgentKind, compactInputs = true): WorkflowDraft | null {
  if (!goal.trim() || jobs.length < 2 || jobs.some(t => !t.text.trim())) return null;
  const tasks: OrchTaskNode[] = jobs.map((job, i) => ({
    id: 'b' + (i + 1), kind: 'task', title: line(job.text), agent: job.agent,
    permissionMode: 'plan', workspace: 'shared', dependsOn: [],
    prompt: tr('共同目标\n{goal}\n\n你的分工\n{part}\n\n只分析分配给你的部分，列出结论、依据和未确定之处。', { goal: literal(goal), part: literal(job.text) }),
  }));
  const ids = tasks.map(t => t.id);
  const nodes: OrchNode[] = [...tasks];
  if (review) nodes.push({
    id:'check', kind:'approval', title:tr('核对分支结果'), dependsOn:ids,
    note:tr('检查各分支的结果。通过后，汇总代理会收到你的意见。'),
  });
  const results = tasks.map((t, i) => (i + 1) + '. ' + literal(t.title) + '\n{{nodes.' + t.id + '.output}}').join('\n\n');
  nodes.push({
    id:'join', kind:'task', compactInputs: compactInputs || undefined, title:tr('汇总结果'), agent:lead, workspace:'shared', permissionMode:'plan',
    dependsOn:review ? ['check'] : ids,
    prompt: tr('围绕共同目标汇总以下分支返回的资料。合并重复发现，列出差异、结论和下一步。\n\n{goal}\n\n{results}', { goal:literal(goal), results })
      + (review ? '\n\n' + tr('我的意见') + '\n{{nodes.check.approval}}' : ''),
  });
  return { name:line(goal), cwd:cwd.trim(), nodes };
}
