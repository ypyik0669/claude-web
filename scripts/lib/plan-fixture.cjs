// A loopback-only model for the interactive plan. Every branch returns a different
// fact. The final answer is emitted only after all three facts and the review arrived.
const assert = require('node:assert/strict');
const demo = require('./demo.cjs');

const jobs = [
  ['梳理现状和约束', '核对了配置，当前有 3 个项目。'],
  ['比较可行方案', '建议先验证 390 像素宽度下的侧栏。'],
  ['找出风险和验证方法', '需要覆盖上传同名文件时的取消操作。'],
];
const comment = '把窄屏检查放在第一项';
const conclusion = '首先检查 390 像素宽的侧栏。再核对三个项目的配置和同名上传取消操作。';

function planFixture() {
  const seen = new Set();
  const joins = [];
  const reply = text => {
    if (text.includes('围绕共同目标汇总以下分支')) {
      joins.push(text);
      return jobs.every(([,v]) => text.includes(v)) && text.includes(comment) ? conclusion : '缺少分支结果或意见';
    }
    if (text.includes('你的分工')) for (const [job, output] of jobs) if (text.includes(job)) {
      seen.add(job);
      return output;
    }
    return '测试工作区';
  };
  const verify = async (client, workflow, providerId, home) => {
    assert.ok(workflow.cwd.startsWith(home + require('node:path').sep));
    assert.ok(workflow.nodes.filter(n => n.kind === 'task').every(n => n.agent === 'claude' && n.permissionMode === 'plan'));
    await client.req({ kind:'settings.set', key:'defaultProviderId', value:providerId });
    assert.equal((await client.req({ kind:'settings.get' })).defaultProviderId, providerId);
    const { id } = await client.req({ kind:'orchestra.run.start', workflowId:workflow.id, input:'' });
    const wait = async want => {
      const end = Date.now() + 70_000;
      let last;
      while (Date.now() < end) {
        last = await client.req({ kind:'orchestra.run.get', runId:id });
        if (last.state === want) return last;
        if (['failed','done','cancelled'].includes(last.state)) break;
        await demo.sleep(180);
      }
      assert.fail('Expected ' + want + ' ' + JSON.stringify(Object.entries(last?.nodes ?? {}).map(([n,t]) => [n,t.state,t.error?.slice(0,170)])));
    };
    const pending = await wait('waiting');
    assert.equal(seen.size,3);
    assert.equal(joins.length,0);
    assert.equal(pending.nodes.check.state,'waiting');
    assert.equal(pending.nodes.join.state,'pending');
    const branches = ['b1','b2','b3'].map(k => pending.nodes[k]);
    assert.ok(new Set(branches.map(b => b.sessionIds[0])).size === jobs.length);
    assert.ok(branches.every((b,i) => b.state === 'done' && b.output.includes(jobs[i][1])));
    assert.ok(Math.min(...branches.map(b => b.finishedAt)) > Math.max(...branches.map(b => b.startedAt)), 'the branches actually overlapped');
    await client.req({ kind:'orchestra.node.approve', runId:id, nodeId:'check', decision:'approve', comment });
    const done = await wait('done');
    assert.ok(joins.length > 0);
    assert.ok(done.nodes.join.output.includes(conclusion));
    console.log('PASS three concurrent local sessions, waiting for review, three independent outputs and the comment reached the summary session');
  };
  return { seen, joins, reply, verify };
}
module.exports = { planFixture, comment, conclusion };
