// Real server, real gated driver, disposable HOME and a loopback Anthropic-compatible fixture. No API key required.
// Run after npm run build:all: node scripts/teams-smoke.cjs (add --ui for the Electron checks)
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const demo = require('./lib/demo.cjs');

function reply(text, lang = 'en') {
  const tag = /Format: <(cw-team-[a-f0-9]+)>/.exec(text)?.[1];
  if (!tag) return 'OK';
  const closing = text.includes('Now chair the conclusion');
  const chair = !closing && text.includes('"lead":true,"you":true');
  const research = text.includes('"id":"P2"') && /"id":"P2"[^}]*"you":true/.test(text);
  const i = closing ? 3 : chair ? 0 : research ? 1 : 2;
  const words = lang === 'zh' ? [
    '小禾，找出最值得先测的地方。阿砾，看看怎么避免漏掉子进程。',
    '**先建基线。** 记录冷启动、空闲一分钟和连续对话时的 CPU 与内存，再逐个关掉背景和侧栏对比。',
    '**别只盯主进程。** 把渲染进程、模型进程和工具进程分组，记录每一组的峰值和空闲占用。',
    '**先量，再决定迁移范围。** 今天先跑一轮相同脚本，分别记录主窗口和子进程，明天按数据选一个热点做原型。',
  ] : [
    'Clover, propose a baseline. Flint, check what the measurements might miss.',
    '**Start with a baseline.** Record CPU and memory at startup, after one idle minute and during a conversation.',
    '**Include child processes.** Track the renderer, models and tools separately. Compare peak and idle usage.',
    '**Measure before migrating.** Run the same script twice, then prototype a fix for the largest measured cost.',
  ];
  return words[i] + '\n<' + tag + '>' + JSON.stringify({ to: chair ? ['P2', 'P3'] : [], note: 'member-only-' + i }) + '</' + tag + '>';
}
module.exports = { reply };
// Optional real renderer, separate from the WebSocket test so the latter can run without a display.
async function checkUi(home, url, id) {
  const { spawn } = require('node:child_process');
  const env = { ...process.env, HOME: home, USERPROFILE: home, TEAM_SMOKE_URL: url, TEAM_SMOKE_ID: id };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename, ...require('./lib/test-keychain.cjs').testElectronFlags], { env, windowsHide: true, stdio: 'inherit' });
  const deadline = setTimeout(() => child.kill(), 60_000);
  try {
    assert.equal((await once(child, 'exit'))[0], 0, 'group UI checks failed');
    // A GUI process can exit with code 0 on SIGTERM without running the final assertion.
    assert.equal(fs.readFileSync(path.join(home, 'ui-result'), 'utf8'), id);
  }
  finally { clearTimeout(deadline); }
}

async function renderer() {
  const { app, BrowserWindow } = require('electron');
  const { HOME, TEAM_SMOKE_URL: url, TEAM_SMOKE_ID: id } = process.env;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/\?token=[a-f0-9]+$/);
  assert.match(id, /^[a-f0-9]{24}$/);
  app.setPath('userData', path.join(HOME, 'team-ui'));
  app.dock?.hide();
  await app.whenReady();
  const win = new BrowserWindow({ width: 1300, height: 820, useContentSize: true, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true } });
  const wc = win.webContents;
  const js = code => wc.executeJavaScript(code, true);
  const until = async code => {
    const deadline = Date.now() + 8000;
    do {
      if (await js(code)) return;
      await demo.sleep(60);
    } while (Date.now() < deadline);
    const status = await js("(() => { const s = window.__cwBots?.state(); return [s?.view, s?.room?.messages.length, s?.phoneScreen, !!document.querySelector('.err-boundary')]; })()");
    assert.fail('Timed out waiting for ' + code + ' ' + JSON.stringify(status));
  };
  const click = async selector => {
    const el = `document.querySelector(${JSON.stringify(selector)})`;
    await until(`!!${el}`);
    await js(`${el}.click()`);
  };
  await win.loadURL(url);
  await until('window.__store?.getState().metaLoaded && !!window.__cwBots');
  await click('.sidebar .sb-nav [data-id="bots"]');
  await until("document.querySelector('.sidebar .sb-nav [data-id=bots]')?.getAttribute('aria-current') === 'page'");
  await click(`.br-room[data-room="${id}"]`);
  const escape = () => js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
  // A preset is a preview. Escape restores the group draft and the exact pencil, and an
  // explicit cross-room edit survives cancelling group membership changes.
  const pencil = '.team-identity-btn[aria-label^="Edit Clover"]';
  const voice = "document.querySelector('.team-member-editor .bot-voice')";
  const preset = '.team-member-editor .bot-voices button:nth-child(2)';
  await click('.team-head button[aria-label="Edit group"]');
  await click(pencil);
  await until(`${voice}?.value === 'voice-Clover' && !!document.activeElement.closest('.team-member-editor')`);
  await click(preset);
  await until(`${voice}.value !== 'voice-Clover'`);
  const preview = await js(`${voice}.value`);
  await js(`${voice}.focus()`);
  await escape();
  await until(`document.activeElement.matches('${pencil}') && !${voice} && document.querySelector('.team-editor input').value === 'Performance'`);
  await click(pencil);
  await until(`${voice}?.value === 'voice-Clover'`);
  await click(preset);
  await click('.team-member-editor [data-act=apply-identity]:enabled');
  await until(`document.activeElement.matches('${pencil}') && !${voice}`);
  await escape();
  await click('.team-head button[aria-label="Edit group"]');
  await click(pencil);
  await until(`${voice}?.value === ${JSON.stringify(preview)}`);
  // Narrowing the window keeps the active preview. The first Back goes to the group
  // form, the second returns to the conversation, not to the bot list.
  await click('.team-member-editor .bot-voices button:first-child');
  win.setContentSize(390, 610);
  await until(`innerWidth === 390 && ${voice} && ${voice}.value !== ${JSON.stringify(preview)}`);
  await click('[data-act=back-room-editor]');
  await until(`document.activeElement.matches('${pencil}') && !${voice}`);
  await click('[data-act=back-room-editor]');
  await until("!!document.querySelector('.team-head')");
  win.setContentSize(1300, 820);
  await until("innerWidth === 1300 && !!document.querySelector('.team-map:not([aria-haspopup])')");
  await click('.team-map');
  await until("document.querySelectorAll('.team-canvas [data-kind=reply]').length === 3");
  // Move back from the roundtable past the direct question to the first relay.
  await click('.team-pages button:not([disabled]):first-child');
  await until("document.querySelectorAll('.team-canvas [data-kind=reply]').length === 1");
  await click('.team-pages button:not([disabled]):first-child');
  await until("!!document.querySelector('.team-canvas [data-kind=summary]')");
  await js("document.querySelector('.team-input textarea').focus()");
  await wc.insertText('@Cl');
  await click('.team-mentions [role=option]');
  await until("document.querySelector('.team-invite [aria-pressed=true]')?.textContent.includes('Clover')");
  await js("document.querySelector('.team-input textarea').focus()");
  await wc.insertText('Keep this draft.');
  for (const width of [320, 390, 1300]) {
    win.setContentSize(width, 844);
    await until(`innerWidth === ${width} && !!document.querySelector('.team-flow')`);
    await until(`(() => {
      const flow = document.querySelector('.team-flow');
      const nodes = Array.from(flow.querySelectorAll('button'));
      return flow.scrollWidth <= flow.clientWidth && nodes.length === 5 &&
        nodes.every(b => b.offsetWidth >= 44 && b.offsetHeight >= 44) &&
        document.querySelector('.team-input textarea')?.value.includes('Keep this draft.');
    })()`);
  }
  await click('.team-canvas [data-kind=reply]');
  await until("document.activeElement?.matches('.team-message[data-kind=reply]')");
  const assign = '.team-message[data-kind=summary] .team-row-actions [aria-expanded]';
  // Quoted questions navigate to the source rather than losing the draft, even from another round.
  await click('.team-message button.team-quote');
  await until("document.activeElement?.matches('.team-message[data-kind=summary]') && document.querySelector('.team-return')?.title.includes('Back')");
  await escape();
  await until("document.activeElement?.matches('.team-message[data-kind=user]') && document.querySelectorAll('.team-canvas [data-kind=reply]').length === 1");
  await click('.team-pages button:first-child');
  await until("!!document.querySelector('.team-canvas [data-kind=summary]')");
  await click('.team-canvas [data-kind=user]');
  const calc = '.team-message .team-row-actions button[aria-haspopup=dialog]';
  await until("document.querySelector('.team-row-actions button[data-warn]')?.textContent.includes('3 ms')");
  await until("document.querySelector('.team-message[data-kind=summary] button[data-warn]')?.textContent.includes('3 ms')");
  await click(calc);
  await until("document.querySelector('.team-calc-row [data-warn]')?.textContent.includes('≤ 17 ms')");
  await until("document.querySelector('.team-calc')?.textContent.includes('-75%') && document.querySelector('.team-calc')?.textContent.includes('+40 MiB')");
  await escape();
  await until("document.activeElement?.matches('.team-row-actions button[aria-haspopup=dialog]') && !document.querySelector('.team-calc')");
  await click(assign);
  await until("document.activeElement.matches('.team-assign button[data-mi]:first-of-type')");
  await escape();
  await until("document.activeElement.matches('.team-message[data-kind=summary] .team-row-actions [aria-expanded=false]')");
  await click(assign);
  await click('.team-assign:not(.leaving) button[data-mi]:nth-of-type(2)');
  await until("document.querySelector('.bots-col-thread:not([hidden]) .composer-box textarea')?.value.includes('Measure before migrating')");
  await click('.bot-thread .bt-room-back');
  await until("document.activeElement.matches('.team-message[data-kind=summary]')");
  await until("document.querySelector('.team-input textarea')?.value.includes('Keep this draft.') && document.querySelector('.team-pages span')?.textContent.includes('1 / 3') && document.querySelector('.team-canvas [data-kind=summary]')");
  await click('.team-pages button:last-of-type:enabled');
  await until("document.querySelector('.team-pages span')?.textContent.includes('2 / 3')");
  await js("document.querySelector('.team-pages button:last-of-type').focus()");
  await click('.team-pages button:last-of-type:enabled');
  await until("document.querySelector('.team-pages span')?.textContent.includes('3 / 3') && document.activeElement.matches('.team-pages button:first-of-type:enabled')");
  const fits = "document.querySelector('.team-submit')?.getBoundingClientRect().bottom <= innerHeight && document.querySelector('.team-scroll')?.clientHeight >= 130";
  win.setContentSize(320, 567);
  await until("innerWidth === 320 && innerHeight === 567 && !document.querySelector('.team-flow') && document.querySelector('.team-scroll')?.clientHeight >= 196 && " + fits);
  await click('.team-map');
  await until("document.querySelectorAll('.team-path-sheet .team-canvas [data-kind=reply]').length === 3");
  await click('.team-path-sheet .team-canvas [data-kind=reply]');
  await until("!document.querySelector('.team-path-sheet') && document.activeElement.matches('.team-message[data-kind=reply]')");
  // A keyboard or landscape phone leaves less room. The path opens on demand without taking away writing space.
  win.setContentSize(390, 421);
  await until("innerWidth === 390 && innerHeight === 421 && !document.querySelector('.team-flow') && document.querySelector('.team-map[aria-haspopup=dialog]') && " + fits);
  await click('.team-map');
  await click('.team-path-sheet .team-canvas [data-kind=reply]');
  await until("!document.querySelector('.team-path-sheet') && document.activeElement.matches('.team-message[data-kind=reply]') && document.querySelector('.team-input textarea')?.value.includes('Keep this draft.') && " + fits);
  await click('.team-message[data-kind=reply] .team-row-actions [aria-expanded]');
  await until("!!document.querySelector('.as-sheet .team-assign button[data-mi]') && document.activeElement.closest('.as-sheet')");
  await escape();
  await until("!document.querySelector('.as-sheet .team-assign') && document.querySelector('.team-input textarea')?.value.includes('Keep this draft.') && " + fits);
  win.setContentSize(1300, 844);
  await until("innerWidth === 1300 && document.querySelector('.sidebar .sb-nav [data-id=bots]')?.getBoundingClientRect().width > 0 && document.querySelector('.team-pages span')?.textContent.includes('3 / 3')");
  // Only note ownership reaches the window. Clear a single member's note on the small screen.
  const editor = '.team-head button[aria-label="Edit group"]';
  const forget = '[data-act=forget-note][aria-label*="Clover"]';
  await click(editor);
  await click('.team-notes summary');
  win.setContentSize(320, 567);
  await until("innerWidth === 320 && document.querySelectorAll('.team-note').length === 3 && document.querySelector('.team-edit-scroll').scrollWidth <= 320");
  await click(forget);
  await until("document.querySelector('[data-act=forget-note][aria-pressed=true]')?.textContent.includes('Undo')");
  await click(forget);
  await until("!document.querySelector('[data-act=forget-note][aria-pressed=true]')");
  await click(forget);
  await click('.team-editor button[type=submit]');
  await until("document.querySelector('.dialog')?.textContent.includes('Clover') && document.activeElement.closest('.dialog') && !document.activeElement.matches('.danger')");
  await escape();
  await until("!document.querySelector('.dialog') && !!document.querySelector('.team-editor button[type=submit]:enabled')");
  await click('.team-editor button[type=submit]');
  await click('.dialog .danger');
  await until("document.querySelector('.team-input textarea')?.value.includes('Keep this draft.')");
  await click(editor);
  await click('.team-notes summary');
  // The API-only toggle uses the same layout as notes. Exercise the two
  // switches independently, including what cancelling the editor discards.
  const notes = 'details.team-notes[open]';
  const direct = '.team-editor .team-notes-body.team-notes [role=switch]';
  await until(`document.querySelectorAll('${notes} .team-note').length === 2 && !document.querySelector('${notes} .team-notes-body').textContent.includes('Clover')`);
  const checked = selector => js(`document.querySelector('${selector}').getAttribute('aria-checked')`);
  const beforeDirect = await checked(direct);
  assert.equal(await checked(notes + ' [role=switch]'), 'true');
  await click(direct);
  await until(`document.querySelector('${direct}').getAttribute('aria-checked') !== '${beforeDirect}' && document.querySelectorAll('${notes} [data-act=forget-note]').length === 2`);
  await click(notes + ' [role=switch]');
  await until(`!!document.querySelector('${notes} [role=switch][aria-checked=false]') && !document.querySelector('[data-act=forget-note]')`);
  assert.notEqual(await checked(direct), beforeDirect);
  await click('[data-act=back-room-editor]');
  await until("document.querySelector('.team-input textarea')?.value.includes('Keep this draft.')");
  // A direct answer has no closing speech. The independent check and a recheck draft
  // are still available on the phone. Neither action spends another model call.
  const review = '.team-message[data-kind=reply] button[data-warn]';
  await until("document.querySelector('.team-message[data-kind=reply] button[data-warn]')?.textContent.includes('55 MiB')");
  await click(review);
  await until("!!document.querySelector('.as-sheet .team-calc [data-act=review-checks]')");
  await click('.team-calc [data-act=review-checks]');
  await until(`(() => {
    const box = document.querySelector('.team-input textarea');
    return document.activeElement === box && box.value.startsWith('Keep this draft.') && box.value.includes('≤ 420 MiB') &&
      box.value.includes('55 MiB') && !box.value.includes('75%') && !document.querySelector('.team-calc') &&
      document.querySelector('.team-invite [aria-pressed=true]')?.textContent.includes('Clover') &&
      document.querySelector('.team-submit')?.getBoundingClientRect().bottom <= innerHeight;
  })()`);
  fs.writeFileSync(path.join(HOME, 'ui-result'), id);
  win.destroy();
}

async function main() {
  const home = demo.tmpHome('cw-discussion-');
  const calls = [];
  let greetings = 0, requests = 0;
  const up = await demo.startUpstream('en', { reply(text, request) {
    requests++;
    if (text.includes('cw-bot-kickoff')) greetings++;
    if (text.includes('cw-team-')) calls.push({ text, tools: request.tools?.length ?? 0 });
    return reply(text);
  } });
  let srv, c;
  try {
    // Seed the local fixture directly. Even an invented API key passed to providers.upsert would
    // write a new item to the user's macOS login keychain, which lives outside this disposable HOME.
    const data = path.join(home, '.claude-web');
    fs.mkdirSync(data, { recursive: true });
    const api = { id: 'loopback', createdAt: Date.now(), name: 'Loopback', type: 'anthropic',
      apiKey: 'sk-demo-not-real', baseUrl: up.url, defaultModel: 'claude-sonnet-5-5', models: ['claude-sonnet-5-5'] };
    fs.writeFileSync(path.join(data, 'meta.json'), JSON.stringify({ version: 1, providers: [api],
      settings: { 'network.proxy': 'off', 'ui.language': 'en', onboarded: true, 'ui.reduceMotion': true } }));
    srv = await demo.startServer(home, { lang: 'en' });
    c = demo.client(srv.port, srv.token);
    await c.ready;
    const members = [];
    for (const name of ['Lead', 'Clover', 'Flint']) {
      const b = await c.req({ kind: 'bots.create', bot: { name, providerId: api.id, persona: 'voice-' + name, charter: { role: name, sources: [] }, tier: 'balanced', policy: { rules: [] }, budget: {}, routines: [], outputs: [], cwd: home } });
      members.push(b.id);
    }
    const room = await c.req({ kind: 'bots.rooms.save', draft: { name: 'Performance', members, lead: members[0] } });
    const send = async (message) => {
      const until = Date.now() + 60_000;
      let next = await c.req({ kind: 'bots.rooms.send', id: room.id, message });
      while (next.active && Date.now() < until) { await demo.sleep(120); next = await c.req({ kind: 'bots.rooms.get', id: room.id }); }
      assert(!next.active, 'turn did not settle');
      for (const m of next.messages) if (m.kind === 'error') throw new Error(m.text);
      return next;
    };
    const done = await send({ text: 'Idle CPU from 8% to 2%, RAM from 500 MiB to 540 MiB, latency from 16 ms to 20 ms, target at most 17 ms. How should we measure this?', to: [], mode: 'relay' });
    assert.deepEqual(done.messages.map((m) => m.kind), ['user', 'reply', 'reply', 'reply', 'summary']);
    assert.equal(calls.length, 4);
    assert(calls.every((e) => e.text.includes('relative change -75%') && e.text.includes('relative change 8%')));
    assert(done.messages.slice(1).every((m) => m.usage?.model && m.usage.durationMs >= 0 && m.usage.costUsd > 0), 'missing per-speaker model, time or cost');
    assert(calls.every((call) => ['Lead', 'Clover', 'Flint'].filter((name) => call.text.includes('voice-' + name)).length === 1), 'personality crossed speakers');
    assert.deepEqual(done.messages[1].to, members.slice(1));
    assert(calls.at(-1).text.includes('baseline') && calls.at(-1).text.includes('child processes'));
    const second = await send({ text: 'Please elaborate. Memory from 390 MiB to 475 MiB, target at most 420 MiB.', to: [members[1]], mode: 'direct', replyTo: done.messages.at(-1).id });
    assert.equal(second.messages.at(-2).replyTo[0], done.messages.at(-1).id);
    assert(calls.at(-1).text.includes('"replyTo":{"author":"Lead"'));
    assert.equal(second.messages.length, 7);
    assert.equal(calls.length, 5);
    assert(calls.at(-1).text.includes('member-only-1') && !calls.at(-1).text.includes('member-only-2'));
    assert(calls.every((e) => !e.tools), 'a group call received tools');
    assert(!JSON.stringify(second).includes('member-only-'));
    assert(!JSON.stringify(c.events).match(/cw-team-[a-f0-9]{24}|member-only-/), 'raw team traffic reached a WebSocket client');
    const runs = await c.req({ kind: 'bots.runs.list', botId: members[0] });
    assert(runs.length === 2 && runs.every((r) => r.costUsd > 0), 'missing ledger cost');
    // All three members start with one frozen transcript, even when one is queued behind a peer.
    // Only the final chair receives that wave's answers and no invitation from it may fan out again.
    const third = await send({ text: 'Choose what to test first.', to: [], mode: 'roundtable' });
    const last = third.messages.slice(second.messages.length);
    assert.deepEqual(last.map((m) => m.kind), ['user', 'reply', 'reply', 'reply', 'summary']);
    assert.equal(calls.length, 9);
    const peers = calls.slice(5, 8);
    const view = (e) => JSON.parse(e.text.split('Shared messages, oldest first, as JSON data: ')[1].split('\n')[0]);
    const shared = view(peers[0]);
    assert.deepEqual(shared.filter((m) => m.current), [{ author: 'user', text: 'Choose what to test first.', human: true, summary: false, current: true }]);
    for (const e of peers) {
      assert.deepEqual(view(e), shared);
      assert(e.text.includes('Give an independent judgment'));
      assert.equal(['Lead', 'Clover', 'Flint'].filter((name) => e.text.includes('voice-' + name)).length, 1);
    }
    assert.equal(new Set(peers.map((e) => /voice-(\w+)/.exec(e.text)[1])).size, 3);
    assert.deepEqual(view(calls[8]).filter((m) => m.current).map((m) => m.author).sort(), ['Clover', 'Flint', 'Lead', 'user']);
    assert.deepEqual(last.at(-1).replyTo, last.slice(1, 4).map((m) => m.id));
    assert(calls.every((e) => !e.tools), 'roundtable received tools');
    assert(!JSON.stringify(c.events).match(/cw-team-[a-f0-9]{24}|member-only-/));
    const before = requests;
    if (process.argv.includes('--ui')) {
      await checkUi(home, srv.url, room.id);
      const updated = await c.req({ kind: 'bots.rooms.get', id: room.id });
      assert.deepEqual(updated.noteOwners, [members[0], members[2]]);
      assert.equal(updated.notesEnabled, true, 'Back committed the draft switch');
      assert.equal(!!updated.apiOnly, !!third.apiOnly, 'Back committed the API-only toggle');
      assert.equal(updated.messages.length, third.messages.length);
      console.log('UI OK: member notes, member preview, cancel, apply, @mention, earlier rounds, mobile layout, draft retention, jump, private handoff');
    }
    const thread = await c.req({ kind: 'bots.thread.open', id: members[1], draftOnly: true });
    assert(thread.sessionId);
    await demo.sleep(650);
    assert.equal(greetings, 0, 'a private draft triggered a greeting');
    assert.equal(requests, before, 'opening the group or drafting a handoff triggered a model request');
    await c.req({ kind: 'bots.rooms.delete', id: room.id });
    console.log('Teams OK: 3 members · relay + synthesis · direct follow-up · independent roundtable · 9 loopback replies · no tools');
  } finally {
    c?.ws.close();
    await demo.stopServer(srv?.server);
    up.server.close(); up.server.closeAllConnections();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
if (process.versions.electron && process.env.TEAM_SMOKE_ID) {
  renderer().then(() => require('electron').app.exit(0), (e) => { console.error(e); require('electron').app.exit(1); });
} else if (require.main === module) main().catch((e) => { console.error(e); process.exitCode = 1; });
