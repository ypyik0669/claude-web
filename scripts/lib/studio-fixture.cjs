// Synthetic conversation used only by the isolated studio renderer tests. No provider calls.
const fs = require('node:fs');
const path = require('node:path');
const sid = 'e82c98c1-9cc8-4cac-90f5-c7610887647a';
const jobs = [
  ['Explore', '检查项目目录与配置', '检查目录结构与运行环境', '配置和目录结构已核对。', 'Read', '读取项目配置'],
  ['Plan', '梳理移动端交互', '按屏幕尺寸整理交互状态', '整理了三处窄屏下的布局调整。', 'Grep', '检索断点与触控区域'],
  ['Review', '验证数据与边界条件', '复核时间线上的状态变化', '已核对取消、重试与完成状态。', 'Bash', '运行界面测试'],
];

function seedStudio(home, cwd) {
  if (!cwd.startsWith(home + path.sep)) throw Error('fixtures must run in a temporary HOME');
  const dir = path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now() - 60000;
  const data = [];
  const write = (at, role, content, more = {}) => {
    const uuid = 'ca84d901-cd08-4da9-84d9-' + String(data.length + 1).padStart(12, '0');
    data.push({ parentUuid: data.at(-1)?.uuid ?? null, uuid, sessionId: sid, version: '2.1.281', cwd,
      type: role, gitBranch: 'main', isSidechain: false, userType: 'external', timestamp: new Date(t0 + at * 1000).toISOString(),
      message: role === 'user' ? { role, content } : { role, id: 'msg_studio_' + data.length, type: 'message',
        model: 'claude-sonnet-5-5', content, stop_reason: 'end_turn', usage: { input_tokens: 3400, output_tokens: 920 } }, ...more });
  };
  write(0, 'user', '并行检查工作台的发布准备情况');
  const notes = [
    ['确认检查范围', '本次发布涉及三个项目。先梳理各项目的目录和运行环境，再检查移动端交互与数据一致性。'],
    ['安排分工', '三个分支可以同时检查，分别记录发现、依据和没有验证的项目。汇总时优先标明会影响现有对话的改动。'],
    ['检查项目配置', '核对工作目录、当前分支与启动脚本。项目资料保存在单独的目录里，检查前后都要记录文件数量。'],
    ['检查窄屏布局', '在手机尺寸下依次打开项目侧栏、模型菜单和任务面板。确认每个按钮都能点到，再把展开的文件夹收回去。'],
    ['核对取消操作', '上传第二份同名文件，在确认替换时取消。重新打开第一份资料，检查原文件的内容是否保持不变。'],
    ['整理检查结果', '把各分支的结论按影响范围排序，列出重现步骤。尚未在实际设备上验证的细节单列，留待下一步核对。'],
  ].map(([title, body]) => '**' + title + '**\n\n' + body).join('\n\n');
  write(8, 'assistant', [{ type:'thinking', thinking:notes, signature:'demo' }]);
  jobs.forEach(([subagent_type, description, prompt], i) => write(9 + i, 'assistant',
    [{ type: 'tool_use', id: 'studio-' + i, name: 'Agent', input: { subagent_type, description, prompt } }]));
  jobs.forEach((job, i) => write(26 + i * 5, 'user',
    [{ type: 'tool_result', tool_use_id: 'studio-' + i, content: job[3] }],
    { toolUseResult: { status: 'completed', totalTokens: (i + 2) * 1234, totalToolUseCount: i + 2, totalDurationMs: (17 + i * 4) * 1000 } }));
  write(39, 'assistant', [{ type: 'text', text: '已汇总三个分支的结果。移动端建议优先验证窄屏布局。' }]);
  fs.writeFileSync(path.join(dir, sid + '.jsonl'), data.map(row => JSON.stringify(row)).join('\n') + '\n');
  return sid;
}

function activeRun(now = Date.now()) {
  const tasks = jobs.map((job, i) => {
    const start = now - (24 - i * 3) * 1000;
    const agent = { key: 'studio-agent-' + i, label: job[1], color: i + 2, agentType: job[0], state: 'running',
      startedAt: start, beats: [start], tokens: 3100 + 124 * i, toolCalls: i + 2, lastSummary: job[5], lastTool: job[4] };
    return { id: agent.key, kind: 'agent', toolUseId: 'studio-' + i, description: job[1], status: 'running', startedAt: start, agents: [agent] };
  });
  const events = tasks.map((task, i) => ({ at: task.startedAt, taskId: task.id, agent: task.id, who: jobs[i][0],
    text: ['列出源文件', '读取组件样式', '检查测试配置'][i], tone: 'tool' }));
  return { sessionId: sid, updatedAt: now, tasks, events };
}

function workflowPulse(id, title, done, total, status = 'running') {
  const startedAt = Date.now() - 35000;
  const agents = Array.from({ length:total }, (_,i) => ({
    key:id + '-' + i, label:title + ' · ' + (i + 1), state:i < done ? 'done' : status,
    color:i + 1, beats:[], startedAt,
  }));
  return { sessionId:id, updatedAt:Date.now(), events:[], tasks:[{
    id, description:title, kind:'workflow', startedAt, agents, status,
  }] };
}

module.exports = { sid, seedStudio, activeRun, workflowPulse };
