// A paired measurement: hold the same four chats past two minutes at the
// default, enable the saver in the disposable profile, wait for the real
// minute sweep, then verify all released chats can resume with their history.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');

function sample(pid) {
  // Numeric columns only. Do not read or log any process arguments.
  const win = process.platform === 'win32';
  const rows = win
    ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)" }'],
    { encoding: 'utf8', windowsHide: true })
    : execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' });
  const entries = rows.trim().split(/\r?\n/).map(row => row.trim().split(/\s+/).map(Number));
  const descendants = new Set([pid]);
  let size;
  do {
    size = descendants.size;
    for (const [child, parent] of entries) if (descendants.has(parent)) descendants.add(child);
  } while (descendants.size !== size);
  const children = entries.filter(([child]) => child !== pid && descendants.has(child));
  const rss = children.reduce((sum, row) => sum + row[2], 0);
  return { children: children.length, rssMiB: Math.round(rss / (win ? 1048576 : 1024)) };
}

module.exports = async function memory({ c, pid, project, marker, model, providerId, waitFor, reply }) {
  const ids = [];
  const state = id => c.events.findLast(e => e.kind === 'session.state' && e.sessionId === id)?.state;
  async function run(i, resume) {
    const initial = 'stored-lantern-' + i;
    const expected = resume ? 'continued-' + i : initial;
    let gotHistory = false;
    reply(body => {
      gotHistory = body.includes(initial) && body.includes('first-note-' + i);
      return expected;
    });
    const params = resume ? { sessionId: ids[i], cwd: project } :
      { cwd: project, providerId, model, permissionMode: 'default', effort: 'high' };
    const { sessionId } = await c.req({ kind: 'session.open', params });
    if (resume) assert.equal(sessionId, ids[i]);
    else ids.push(sessionId);
    await waitFor(() => state(sessionId) === 'idle', 'idle');
    const from = c.events.length;
    const text = marker + ' ' + (resume ? 'second-note-' : 'first-note-') + i;
    await c.req({ kind: 'session.send', params: { sessionId, text } });
    const events = () => c.events.slice(from).filter(e => e.sessionId === sessionId);
    const result = await waitFor(() => events().find(e => e.message?.type === 'result')?.message, 'result');
    assert.equal(result.is_error, false);
    assert.equal(result.result?.trim(), expected);
    await waitFor(() => state(sessionId) === 'idle', 'settle');
    if (resume) assert.ok(gotHistory, 'missing first question or answer after resume');
    const { info } = await c.req({ kind: 'session.info', sessionId });
    assert.equal(info.providerId, providerId);
  }
  for (let i = 0; i < 4; i++) await run(i, false);
  const idle = Date.now();
  console.log('Four completed conversations. Waiting for the unmodified idle timers.');
  await wait(125000);
  assert.ok(ids.every(id => state(id) === 'idle'), 'default should keep these chats');
  const before = sample(pid);
  console.log('Default', JSON.stringify(before));
  await c.req({ kind: 'settings.set', key: 'sessions.memorySaver', value: true });
  const until = Date.now() + 75000;
  while (Date.now() < until && !ids.slice(0, -1).every(id => state(id) === 'closed')) await wait(200);
  const age = Math.round((Date.now() - idle) / 1000);
  assert.deepEqual(ids.map(state), ['closed', 'closed', 'closed', 'idle']);
  await wait(2500);
  const after = sample(pid);
  console.log('Saver', JSON.stringify(after));
  assert.ok(before.children > after.children);
  // Stop measuring before the first resume can change the LRU order.
  await c.req({ kind: 'settings.set', key: 'sessions.memorySaver', value: false });
  for (let i = 0; i < 3; i++) await run(i, true);
  console.log(JSON.stringify({ platform: process.platform, before, after, age, resumed: 3, warm: 1 }));
};
