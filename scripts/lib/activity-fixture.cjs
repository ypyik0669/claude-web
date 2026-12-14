// Exercise the bundled UI via its normal display-frame listener. This is only installed on
// studio-smoke's throwaway loopback renderer and does not add a test hook to the app.
const assert = require('node:assert/strict');
const { sleep } = require('./demo.cjs');

async function install(wc) {
  await wc.loadURL('about:blank');
  wc.debugger.attach('1.3');
  await wc.debugger.sendCommand('Page.enable');
  await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: 'window.WebSocket = class extends WebSocket {' +
    'constructor(...args){ super(...args); if(new URL(this.url).pathname === "/ws") window.replayFrame = events =>' +
    'this.dispatchEvent(new MessageEvent("message",{data:JSON.stringify({type:"display",events})})); }};' });
}

async function replay({ sid, wc, js, tap, click, until, shot, size }) {
  assert.equal(await js('typeof window.replayFrame'), 'function');
  console.log('PASS disposable renderer ready for display frames');
  const model = 'gpt-5.4';
  const mid = 'msg_activity';
  const text = (type, content) => ({ type, [type]: content });
  const stream = event => ({ type: 'stream_event', event });
  const start = (index, type) => stream({ type: 'content_block_start', index, content_block: text(type, '') });
  const delta = (index, type, chunk) => stream({ type: 'content_block_delta', index, delta: { type: type + '_delta', [type]: chunk } });
  const stop = index => stream({ type: 'content_block_stop', index });
  const say = (index, words) => [start(index, 'text'), delta(index, 'text', words), stop(index)];
  const use = (id, name, input) => ({ type: 'assistant', message: { id: mid, role: 'assistant', model, content: [{ type: 'tool_use', id, name, input }] } });
  const shell = (id, command) => use(id, 'Bash', { command: "/bin/zsh -lc '" + command + "'" });
  const progress = (id, secs) => ({ type: 'tool_progress', tool_use_id: id, tool_name: 'Bash', elapsed_time_seconds: secs });
  const result = (id, content = 'ok', is_error = false) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
  const boundary = trigger => ({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger, pre_tokens: 245000 } });
  let serial = 0;
  const send = (...messages) => js('window.replayFrame(' + JSON.stringify(messages.map(m => m.kind ? { ...m, sessionId: sid } : {
    kind: 'session.event', sessionId: sid, message: { session_id: sid, uuid: 'event-' + serial++, ...m },
  })) + ')');
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const seen = selector => until('!!' + q(selector));
  const turn = '.turn:last-child';
  const last = turn + ' .activity:last-child';
  const root = turn + ' .msg.assistant';
  const scroll = async selector => {
    await js(q(selector) + '.scrollIntoView({block:"center"})');
    await sleep(310);
  };
  const setting = (key, value) => js('window.__store.getState().setSetting(' + JSON.stringify(key) + ',' + JSON.stringify(value) + ')');
  const checkFit = async selector => {
    const bad = await js('Array.from(document.querySelectorAll(' + JSON.stringify(selector) + ')).filter(n => n.clientWidth && n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.clientWidth,n.scrollWidth])');
    assert.deepEqual(bad, []);
  };
  await js('window.__store.getState().loadHistory(' + JSON.stringify(sid) + ')');
  await seen('.turn-sum');
  await send({ kind: 'session.state', state: 'running' },
    { type: 'user', message: { role: 'user', content: '检查任务执行流程，把测试结果和需要修复的地方告诉我。' } },
    stream({ type: 'message_start', message: { id: mid, model, role: 'assistant', content: [] } }),
    start(0, 'thinking'), delta(0, 'thinking', '**确认测试范围**\n\n先检查任务状态变化，再核对工具事件和最终结果。'));
  await seen(turn + ' .thinking.running');
  await send(delta(0, 'thinking', '\n\n**核对任务依赖**\n\n并行检查可以独立执行的模块，发现异常时保留具体的错误输出。'));
  await until(q(turn + ' .th-now') + '?.textContent === "核对任务依赖"');
  await shot('thinking-live', turn + ' .thinking', 10);
  await tap(turn + ' .thinking .tl-head');
  await seen(turn + ' .thinking-body');
  await shot('thinking-open', turn + ' .thinking', 12);
  await click(turn + ' .thinking .tl-head');
  await send(stop(0), ...say(1, '我会先核对调度逻辑，再并行跑两组测试。'),
    shell('read-one', 'cat backend/internal/agent/runner.go'), progress('read-one', 0.4), result('read-one', 'package agent'),
    use('edit', 'Edit', { file_path: 'backend/internal/agent/runner_test.go', old_string: 'const retries = 2', new_string: 'const retries = 3' }), result('edit'),
    shell('build', 'TOOL_ROOT="$HOME/Library/Application Support/Test Folder"; npm run test:ui'), progress('build', 8),
    shell('test', 'go test ./internal/agent/...'), progress('test', 3));
  await seen(last + '[data-state=active]');
  await until('!' + q(turn + ' .thinking.running'));
  await until(q(last) + '.textContent.includes("runner.go")');
  assert.ok(!await js(q(last) + '.textContent.includes("/bin/zsh")'));
  await scroll(root);
  await shot('activity', root, 16);
  await send(boundary('auto'), boundary('auto'), { type: 'system', subtype: 'cw_context', context_usage: { totalTokens: 120000, rawMaxTokens: 260000 } });
  await until("window.__store.getState().toasts.filter(t=>t.key==='auto-compact').length === 1");
  assert.equal(await js('document.querySelectorAll(".sysline.compact").length'), 0);
  await send(result('test', 'ok'), result('build', '14 tests passed'), ...say(2, '两组测试都通过了。我会再检查一次边界情况。'));
  await seen(turn + ' .activity[data-state=done]:not(.expanded)');
  await until('!' + q(turn + ' .tl-rows'));
  await shot('settled', root, 16);
  await tap(turn + ' .activity-toggle');
  await seen('[data-step=read-one] .tool-head');
  await click('[data-step=read-one] .tool-head');
  await until(q('[data-step=read-one] .tool-out') + '?.textContent.includes("package agent")');
  assert.ok(await js(q('[data-step=read-one] .tool-out') + '.textContent.includes("/bin/zsh")'));
  await shot('details', turn + ' .activity', 12);
  await click('[data-step=read-one] .tool-head');
  await click(turn + ' .activity-toggle');
  await setting('ui.inlineDiffs', true);
  // A user-closed disclosure keeps that choice. Reopen to inspect the setting's changed row.
  await click(turn + ' .activity-toggle');
  await seen('[data-step=edit].open .tool-out');
  await setting('ui.inlineDiffs', false);
  await until('!' + q('[data-step=edit].open'));
  await click(turn + ' .tl-all');
  await until(q(turn + ' .activity') + '.querySelectorAll(".tool-out").length === 4');
  await click(turn + ' .tl-all');
  await until('!' + q(turn + ' .activity .tool-out'));
  await click(turn + ' .activity-toggle');
  await setting('ui.showThinking', 'hidden');
  await until('!' + q(turn + ' .thinking'));
  await setting('ui.showThinking', false);
  await seen(turn + ' .thinking');
  await until("!window.__store.getState().toasts.some(t=>t.key==='auto-compact')");
  await click('.composer .ctx-meter');
  await seen('.ctx-card .ctx-compact');
  assert.equal(await js(q('.ctx-card .ctx-compact') + '.textContent'), '上下文已自动压缩（245K tok）');
  await shot('context', '.ctx-card', 10);
  await click('.composer .ctx-meter');
  console.log('PASS streaming heading, expanded thinking, two active branches, auto-fold, original command, transient receipt and last compaction in usage');
  await send(shell('check', 'npm run check:types'), progress('check', 1.8), result('check', 'Missing test fixture', true),
    shell('inspect', 'cat web/src/features/chat/ChatView.tsx'), progress('inspect', 1));
  await seen(last + '[data-state=failed] .tl.failed');
  await scroll(last);
  await shot('failure', last, 10);
  await send(result('inspect'), ...say(3, '我会复查失败的用例和对应的测试数据。'));
  await seen('[data-step=check].failed');
  const batch = [];
  for (let i = 0; i < 549; i++) {
    const id = 's' + i;
    batch.push(i % 2 ? use(id, 'Read', { file_path: 'src/task-' + i + '.ts' }) : shell(id, 'npm run check -- --case=' + i), result(id));
  }
  await send(...batch, shell('x', 'npm run test:ui'), progress('x', 9),
    shell('y', 'npm run test:unit'), progress('y', 2));
  await seen(last + ' .tl.prior');
  assert.equal(await js(q(last + ' .tl.prior') + '.textContent'), '查看前 547 步');
  assert.equal(await js(q(last) + '.querySelectorAll("[data-step]").length'), 4);
  assert.equal(await js('document.querySelectorAll(".sysline.compact").length'), 0);
  await scroll(last);
  await shot('long-run', last, 14);
  await click('[data-step=x] .tool-head');
  await seen('[data-step=x] .tool-out');
  assert.equal(await js(q(last) + '.querySelectorAll("[data-step]").length'), 4, 'opening a detail must not unroll hundreds of previous calls');
  await click('[data-step=x] .tool-head');
  await js(q('[data-step=x] .tool-head') + '.focus()');
  const key = keyCode => {
    wc.sendInputEvent({ type:'keyDown', keyCode });
    wc.sendInputEvent({ type:'keyUp', keyCode });
  };
  key('Enter');
  await seen('[data-step=x].open');
  key('Space');
  await until('!' + q('[data-step=x].open'));
  await send({kind:'permission.request', request:{ sessionId:sid, requestId:'gate', toolUseId:'x', toolName:'Bash',
    input:{command:"/bin/zsh -lc 'npm run test:ui'"} }});
  await seen(last + '[data-state=waiting] .tl.waiting .st.wait');
  assert.ok(await js(q('[data-step=x] .tool-head') + '.textContent.includes("/bin/zsh")'));
  await shot('permission', last, 12);
  await send({kind:'permission.resolved', requestId:'gate'});
  await seen(last + '[data-state=active] .tl.active');
  await setting('ui.reduceMotion', true);
  await until("document.documentElement.dataset.reduceMotion === '1'");
  assert.equal(await js('getComputedStyle(' + q(last + ' .sgw .spin') + ').animationName'), 'none');
  await setting('ui.reduceMotion', false);
  await js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true,cancelable:true}))");
  await seen('.find-bar input');
  assert.equal(await js(q(last) + '.querySelectorAll("[data-step]").length'), 4, 'an empty search should keep the compact list');
  await js(q('.find-bar input') + '.focus()');
  await wc.insertText('task-105.ts');
  await until(q('.find-bar .cnt') + '?.textContent === "1 / 1"');
  await seen('[data-step=s105]');
  await until('(() => {const r=' + q('[data-step=s105]') + '.getBoundingClientRect(); const c=' + q(last) +
    '.closest(".chat").getBoundingClientRect(); return r.top>=c.top && r.bottom<=c.bottom})()');
  key('Escape');
  await until('!' + q('.find-bar') + ' && !' + q('[data-step=s105]'));
  await scroll(last);
  console.log('PASS inline edits, expand/collapse all, hidden thinking, keyboard, permissions, reduced motion and find in a folded prefix');
  await setting('ui.theme', 'light');
  await until("document.documentElement.dataset.theme === 'light'");
  await shot('light', last, 14);
  await setting('ui.theme', 'dark');
  for (const width of [320, 390, 768]) {
    await size(width, 840);
    await seen(last + ' .tl.prior');
    await scroll(last);
    await checkFit('.activity, .activity-head, .activity-toggle, .tl-rows, .tl > .tool-head, .thinking, .thinking .tl-head');
    if (width === 390) {
      await shot('mobile', last, 9);
      await tap('[data-step=x] .tool-head');
      await seen('.inspector');
      assert.ok(await js(q('.inspector') + '.textContent.includes("/bin/zsh")'));
      await shot('mobile-detail', '.inspector', 4);
      await click('.inspector button[aria-label="关闭"]');
      await until('!' + q('.inspector'));
    }
  }
  await size(1410, 940);
  await scroll(last);
  const head = q(last + ' .activity-toggle');
  const topBefore = await js(head + '.getBoundingClientRect().top');
  await tap(last + ' .tl.prior button');
  await seen('[data-step=s1]');
  await sleep(360);
  const topAfter = await js(head + '.getBoundingClientRect().top');
  console.log('Expanded branch header:', topBefore, '→', topAfter);
  assert.ok(Math.abs(topAfter - topBefore) < 4, 'the expanded branch must stay in view: ' + topBefore + ' → ' + topAfter);
  assert.equal(await js(q(last) + '.querySelectorAll("[data-step]").length'), 551);
  await send(result('x'), result('y'), ...say(4, '检查结束。'));
  await seen('[data-step=s1]');
  await send(boundary('manual'), { type:'system', subtype:'status', compact_result:'failed', compact_error:'fixture error' });
  await seen('.sysline.compact');
  await seen('.sysline.err');
  assert.equal(await js('document.querySelectorAll(".sysline.compact").length'), 1);
  assert.ok(await js(q('.sysline.err') + '.textContent.includes("fixture error")'));
  console.log('PASS 551 steps → 4 visible, all retrievable, failed row stays open, no stuck automatic dividers, manual and failed receipts visible, 320/390/768 fit');
  wc.debugger.detach();
}

module.exports = { install, replay };
