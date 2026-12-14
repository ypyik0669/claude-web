// npm run build:all && node scripts/studio-smoke.cjs [--out <screenshots>]
// Real local WebSocket server, disposable HOME, offscreen Electron. No account.
// --exercise-plan also runs the saved plan against the loopback fixture, including human review.
// --activity replays long turns, thinking, tools and compaction receipts in the offscreen client.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const demo = require('./lib/demo.cjs');
const { sid, seedStudio, activeRun, workflowPulse } = require('./lib/studio-fixture.cjs');
const { auditJs, problems } = require('./lib/phone-audit.cjs');

async function run() {
  // Keep the seed and the CCB process on the same canonical path (/var vs /private/var on macOS).
  if (process.platform === 'darwin') process.env.TMPDIR = fs.realpathSync(require('node:os').tmpdir());
  const home = demo.tmpHome('cw-studio-');
  const out = process.argv.indexOf('--out');
  let server, up, c, child, timer;
  try {
    const seed = demo.seedDemo(home, 'zh');
    seedStudio(home, seed.blog);
    const workflowTest = require('./lib/plan-fixture.cjs').planFixture();
    up = await demo.startUpstream('zh', { reply:workflowTest.reply });
    const srv = await demo.startServer(home, { lang: 'zh', shop: seed.shop, dist: process.env.STUDIO_DIST, fromSource: !!process.env.STUDIO_DIST,
      settings: { onboarded: true, 'ui.sidebarFolded': undefined, 'ui.hint.longPress': true, 'ui.movedNoticeSeen': true } });
    server = srv.server;
    c = demo.client(srv.port, srv.token);
    await c.ready;
    if (process.platform === 'darwin') {
      const { scheme } = await c.req({ kind: 'secrets.status' });
      assert.equal(scheme, 'plain', 'Rebuild the server before running a test with fake keys');
      console.log('PASS disposable server credentials, OS keychain disabled');
    }
    await c.req({ kind: 'settings.set', key: 'network.proxy', value: 'off' });
    await c.req({ kind: 'library.dismiss', kind_: 'codex' });
    const provider = await c.req({ kind: 'providers.upsert', provider: { name: 'Studio', type: 'anthropic',
      baseUrl: up.url, apiKey: 'sk-demo-not-real', defaultModel: 'claude-sonnet-5-5',
      models: ['claude-opus-5-5', 'claude-sonnet-5-5'], runtime: 'ccb' } });
    for (const sessionId of [sid, seed.sid, ...seed.ids]) {
      await c.req({ kind: 'session.setMeta', sessionId, patch: { providerId: provider.id } });
    }
    // Add in creation order, then deliberately reorder. Their original covers should follow them.
    const ids = [];
    for (const dir of [seed.blog, seed.notes, seed.shop]) {
      ids.push((await c.req({ kind: 'workspaces.add', path: dir })).id);
      await demo.sleep(2);
    }
    await c.req({ kind: 'workspaces.reorder', ids });
    const env = { ...process.env, HOME: home, USERPROFILE: home, STUDIO_URL: srv.url,
      STUDIO_ACTIVITY: process.argv.includes('--activity') ? '1' : '',
      STUDIO_OUT: out < 0 ? '' : path.resolve(process.argv[out + 1]) };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(require('electron'), [__filename, ...require('./lib/test-keychain.cjs').testElectronFlags], { env, stdio: 'inherit', windowsHide: true });
    timer = setTimeout(() => child.kill(), 140_000);
    assert.equal((await once(child, 'exit'))[0], 0);
    assert.equal(fs.readFileSync(path.join(home, 'studio-passed'), 'utf8'), sid);
    if (env.STUDIO_ACTIVITY) return;
    const { dir, files } = await c.req({ kind: 'projects.files.list', workspaceId: ids[0] });
    assert.equal(files.length, 1);
    assert.equal(fs.readFileSync(path.join(dir, 'checklist.md'), 'utf8'), 'first draft');
    assert.equal(fs.existsSync(path.join(seed.blog, 'checklist.md')), false, 'uploads stay out of the working tree');
    assert.ok(fs.statSync(path.join(seed.blog, '笔记')).isDirectory());
    const extra = (await c.req({ kind: 'workspaces.list' })).find(w => w.name === 'shelf-12');
    const late = await c.req({ kind: 'projects.files.list', workspaceId: extra.id });
    assert.equal(fs.readFileSync(path.join(late.dir, 'checklist.md'), 'utf8'), 'background upload');
    assert.equal((await c.req({ kind: 'projects.files.list', workspaceId: ids[1] })).files.length, 0, 'no upload in the newly selected project');
    const plans = await c.req({ kind: 'orchestra.workflows.list' });
    assert.equal(plans.length, 1);
    const [plan] = plans;
    assert.equal(plan.name, '一起检查工作台发布准备情况');
    assert.deepEqual(plan.nodes.map(n => n.dependsOn), [[], [], [], ['b1','b2','b3'], ['check']]);
    assert.ok(plan.nodes.filter(n => n.kind === 'task').every(n => n.permissionMode === 'plan'));
    assert.ok(plan.nodes.at(-1).prompt.includes('{{nodes.check.approval}}'));
    assert.deepEqual(await c.req({ kind: 'orchestra.runs.list' }), []);
    console.log('PASS server accepted all 5 nodes with a review gate, no agents started');
    if (process.argv.includes('--exercise-plan')) await workflowTest.verify(c, plan, provider.id, home);
    console.log('PASS real upload, duplicate cancellation, isolated project material and working directory');
  } finally {
    clearTimeout(timer);
    c?.ws.terminate();
    await demo.stopServer(server);
    up?.server.closeAllConnections();
    up?.server.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 4 });
  }
}

async function render() {
  const { app, BrowserWindow } = require('electron');
  const { HOME: home, STUDIO_URL: url, STUDIO_OUT: out } = process.env;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/\?token=[a-f0-9]+$/);
  assert.match(path.basename(home), process.env.STUDIO_EFFORT ? /^cw-persistent-/ : /^cw-studio-/);
  app.setPath('userData', path.join(home, 'ui'));
  app.dock?.hide();
  await app.whenReady();
  const win = new BrowserWindow({ width: 1410, height: 940, useContentSize: true, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true } });
  const wc = win.webContents;
  const failures = [];
  wc.on('console-message', ({ level, message }) => {
    if (level === 'error') failures.push(message.slice(0, 240));
  });
  wc.on('render-process-gone', (_e, info) => failures.push(info.reason));
  const js = code => wc.executeJavaScript(code, true);
  const find = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const until = async (code, limit = 8000) => {
    const until = Date.now() + limit;
    do {
      if (await js(code)) return;
      await demo.sleep(50);
    } while (Date.now() < until);
    assert.fail('Timed out waiting for ' + code + ' ' + failures.join(' ') +
      ' ' + await js("window.__store?.getState().toasts?.map(t=>t.text || t.message).join(' ')"));
  };
  const click = async selector => {
    await until('!!' + find(selector));
    await js(find(selector) + '.click()');
  };
  const size = async (w, h) => {
    win.setContentSize(w, h);
    await until('innerWidth === ' + w + ' && innerHeight === ' + h);
    await demo.sleep(390);
  };
  const audit = async (area, scope, opts) => {
    const r = await js(auditJs(scope));
    for (const problem of problems(r, opts)) failures.push(area + ' – ' + problem);
  };
  const shot = async (name, selector, pad = 10) => {
    if (!out) return;
    await demo.sleep(450);
    const rect = selector && await js('(() => { const r=' + find(selector) +
      '.getBoundingClientRect(); const p=' + pad + ';const x=Math.max(0,Math.floor(r.x-p)),y=Math.max(0,Math.floor(r.y-p));' +
      'return {x,y,width: Math.min(innerWidth-x, Math.ceil(r.width+2*p)), height: Math.min(innerHeight-y,Math.ceil(r.height+2*p))}; })()');
    const img = await wc.capturePage(rect);
    assert(!img.isEmpty(), name);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, name + '.png'), img.toPNG());
  };
  const hover = async selector => {
    const pt = await js('(() => {const r = ' + find(selector) +
      '.getBoundingClientRect();return { x: Math.round(r.left+r.width*.33), y: Math.round(r.top+r.height*.65) };})()');
    wc.sendInputEvent({ type: 'mouseMove', ...pt });
    await demo.sleep(450);
  };
  const moveAway = () => wc.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 });
  const pointAt = selector => js('(() => {const r=' + find(selector) + '.getBoundingClientRect();' +
    'return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()');
  const pointer = async (type, at, modifiers = [], button = 'left') => {
    wc.sendInputEvent({ type, button, modifiers, clickCount:1, ...at });
    await demo.sleep(33);
  };
  const tap = async (selector, modifiers = [], button = 'left', hold = 0) => {
    const at = await pointAt(selector);
    await pointer('mouseMove',at);
    await pointer('mouseDown',at,modifiers,button);
    if (hold) await demo.sleep(hold);
    await pointer('mouseUp',at,modifiers,button);
  };
  const activity = process.env.STUDIO_ACTIVITY ? require('./lib/activity-fixture.cjs') : null;
  if (activity) await activity.install(wc);
  await win.loadURL(url);
  await until('!!window.__cwBackground && window.__store.getState().connected && window.__store.getState().sessionsListed');
  if (activity) {
    await activity.replay({ sid, wc, js, tap, click, until, shot, size });
    assert.deepEqual(failures, []);
    fs.writeFileSync(path.join(home, 'studio-passed'), sid);
    return;
  }
  if (process.env.STUDIO_EFFORT) {
    await require('./lib/effort-fixture.cjs')({
      wc, js, find, click, until, shot, size, codex: process.env.STUDIO_EFFORT === 'codex',
    });
    assert.deepEqual(failures, []);
    return;
  }
  const three = "document.querySelectorAll('.sidebar .pocket').length === 3";
  const art = "document.querySelectorAll('.sidebar .pocket .pocket-art').length === 2 && [...document.querySelectorAll('.sidebar .pocket .pocket-art')].every(i => i.naturalWidth > 340)";
  await until(three + ' && ' + art);
  await until("!window.__store.getState().toasts.length", 15000);
  await until("document.querySelectorAll('.pocket-meta[title*=\"资料\"]').length === 3");
  const blog = '.sb-group-head[aria-label="blog-site"]';
  await until('!!' + find(blog));
  const palette = "Array.from(document.querySelectorAll('.pocket'),p=>p.dataset.cover)";
  assert.deepEqual(await js(palette), ['aurora', 'none', 'ember']);
  await demo.sleep(1150);
  await shot('sidebar', '.sidebar', 0);
  await until("document.querySelectorAll('.sidebar .pocket-visitor').length === 3");
  assert.deepEqual(await js("Array.from(document.querySelectorAll('.pocket-visitor'),el=>el.dataset.guest)"), ['chan', 'dragon', 'cowboy']);
  await hover(blog);
  await shot('hover', '.sidebar .sb-sec[data-id=projects]');
  await until("getComputedStyle(document.querySelector('.pocket-visitor')).opacity === '1'");
  assert.equal(await js("document.querySelector('.pocket-paper button').getBoundingClientRect().right < document.querySelector('.pocket-visitor').getBoundingClientRect().left + 5"), true);
  moveAway();
  await click(blog);
  await until(find(blog) + '.getAttribute("aria-expanded")==="true"');
  await until("!!document.querySelector('.sb-group.has-pocket .sb-row')");
  await shot('unfolded', '.sidebar', 0);
  const exposed = `(() => {
    const buttons = [...document.querySelectorAll('.has-pocket:not(.collapsed) [data-sheet] .sb-row')].slice(0,3);
    return buttons.map(b => {
      const r = b.getBoundingClientRect();
      return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
  })()`;
  assert.deepEqual(await js(exposed), [true, true, true], 'each fanned page has a real, unobstructed target');
  await click(blog);
  await until(find(blog) + '.getAttribute("aria-expanded")==="false"');
  const arrow = key => js(find(blog) + '.dispatchEvent(new KeyboardEvent("keydown",{key:"' + key + '",bubbles:true,cancelable:true}))');
  await arrow('ArrowRight');
  await until(find(blog) + '.getAttribute("aria-expanded")==="true"');
  await arrow('ArrowLeft');
  await until(find(blog) + '.getAttribute("aria-expanded")==="false"');
  await click('.shelf-style');
  await until("!document.querySelector('.pocket')");
  await click('.shelf-style');
  await until(three + ' && ' + art);
  await click(blog + ' .pocket-options');
  await click('.menu [data-id=cover]');
  await click('.menu [role=menuitemradio]:has([data-cover=glacier])');
  await until("document.querySelector('.pocket').dataset.cover === 'glacier'");
  await click('button[data-id=project-shelf]');
  await until("document.querySelector('.shelf .gf-art')?.src === document.querySelector('.sidebar img.pocket-art')?.src");
  await click('.shelf-head button[aria-label="关闭"]');
  await click(blog + ' .pocket-options');
  await click('.menu [data-id=cover]');
  await click('.menu [role=menuitemradio]:has([data-cover=aurora])');
  await until("document.querySelector('.pocket').dataset.cover === 'aurora'");
  await click('button[data-id=project-shelf]');
  await until("document.querySelectorAll('.shelf .gf-root').length === 3");
  await demo.sleep(1050);
  await shot('folders', '.shelf', 20);
  await click('.shelf .gf-hit[title="notes-app"]');
  await until("document.querySelectorAll('.gf-root[data-open] .gf-sheet').length === 2 && document.querySelectorAll('.shelf .shelf-row').length === 2");
  await demo.sleep(550);
  await shot('sheets', '.shelf', 20);
  await click('.shelf-head button[aria-label="关闭"]');
  await until("!document.querySelector('.shelf')");
  console.log('PASS glass covers, visitors, preview, folded chats, compact view, gallery and papers');
  // Drop onto the actual sidebar card and refuse to replace the file on the next drop.
  const drop = (contents, target = '.pocket') => js(`(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([${JSON.stringify(contents)}], 'checklist.md', {type:'text/markdown'}));
    const el=document.querySelector(${JSON.stringify(target)});
    for (const type of ['dragover','drop']) el.dispatchEvent(new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true}));
  })()`);
  await drop('first draft');
  await until("!!document.querySelector('.dialog-items') && document.querySelector('.dialog-items').textContent.includes('checklist.md')");
  await click('.dialog .btn.primary');
  await until("document.querySelector('.pocket-meta').textContent.includes('1 资料')");
  await drop('do not overwrite');
  await until("!!document.querySelector('.dialog .btn.danger')");
  await click('.dialog .actions .btn:first-child');
  await until("!document.querySelector('.dialog-bg') && !document.querySelector('.pocket[data-over]')");
  await click(blog + ' .pocket-options');
  await click('.menu [data-id=edit]');
  await click('.project-dialog [data-tab=files]');
  await until('!!document.querySelector(\'.pj-files .pj-folder[title="checklist.md"]\')');
  await drop('do not overwrite from the editor', '.pj-files .pj-drop');
  const replacement = '.dialog[aria-label="替换同名资料？"]';
  await until('!!' + find(replacement + ' .btn.danger'));
  await until(find(replacement + ' .actions .btn:first-child') + ' === document.activeElement');
  await click(replacement + ' .actions .btn:first-child');
  await until('!' + find(replacement));
  await click('.project-dialog > .actions .btn');
  await until('!' + find('.project-dialog'));
  await click(blog + ' .pocket-options');
  await click('.menu [data-id=browse]');
  await until("document.querySelector('.shelf-detail .shelf-path')?.textContent.endsWith('blog-site')");
  await until("!!document.querySelector('.shelf-items .shelf-row')");
  await until("document.querySelector('.shelf-detail .shelf-tools button.btn')?.textContent.includes('新建文件夹')");
  await click('.shelf-detail .shelf-tools button.btn');
  await until("!!document.querySelector('.dialog input')");
  await js('document.querySelector(".dialog input").focus()');
  await wc.insertText('笔记');
  await click('.dialog .btn.primary');
  await until("document.querySelector('.shelf-detail .shelf-path')?.textContent.endsWith('笔记')");
  await click('.shelf-detail [aria-label="上一级"]');
  await until("!!document.querySelector('.shelf-items .shelf-row[title$=笔记]')");
  await click('.shelf-head button[aria-label="关闭"]');
  await until("!document.querySelector('.shelf')");
  await until("window.__store.getState().toasts.length === 0");
  console.log('PASS working directory entry, create folder, go up and upload confirmation');
  const effort = '.welcome .depth-chip';
  await click(effort);
  const range = '.depth-menu input[type=range]';
  await until('!!' + find(range));
  await shot('effort', '.depth-menu', 20);
  // Real pointer capture. Moving across notches must preview, without changing the
  // conversation's setting until the button comes up.
  const slider = await js(find(range) + '.getBoundingClientRect().toJSON()');
  const at = fraction => ({ x: Math.round(slider.left + slider.width * fraction), y: Math.round(slider.top + slider.height / 2) });
  const actual = find(effort) + '.getAttribute("aria-label")';
  const original = await js(actual);
  wc.sendInputEvent({ type: 'mouseMove', ...at(.5) });
  wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...at(.5) });
  for (const fraction of [.25, .03, .55, .97]) {
    wc.sendInputEvent({ type: 'mouseMove', button: 'left', modifiers: ['leftButtonDown'], ...at(fraction) });
    await demo.sleep(54);
    assert.equal(await js(actual), original);
    if (fraction === .03) await until(find(range) + '.valueAsNumber === 0');
  }
  await until(find(range) + '.value === ' + find(range) + '.max');
  const maximum = await js(find(range) + '.getAttribute("aria-valuetext")');
  wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...at(.97) });
  await until(actual + '.endsWith(' + JSON.stringify(maximum) + ')');
  assert.notEqual(await js(actual), original);
  await shot('effort-max', '.depth-menu', 20);
  // A cancelled drag must leave the committed maximum in place. A double click resets.
  wc.sendInputEvent({ type:'mouseDown', button:'left', clickCount:1, ...at(.97) });
  wc.sendInputEvent({ type:'mouseMove', button:'left', modifiers:['leftButtonDown'], ...at(.07) });
  await until(find(range) + '.valueAsNumber === 0');
  // An offscreen BrowserWindow never has OS focus, so blur() does not dispatch
  // focusout. Release actual capture and verify the next mouseup cannot commit.
  await js(find(range) + '.releasePointerCapture(1)');
  wc.sendInputEvent({ type:'mouseMove', button:'left', modifiers:['leftButtonDown'], ...at(.09) });
  wc.sendInputEvent({ type:'mouseUp', button:'left', clickCount:1, ...at(.07) });
  await until(find(range) + '.value === ' + find(range) + '.max');
  assert.ok((await js(actual)).endsWith(maximum));
  for (const clickCount of [1,2]) {
    wc.sendInputEvent({ type:'mouseDown', button:'left', clickCount, ...at(.08) });
    wc.sendInputEvent({ type:'mouseUp', button:'left', clickCount, ...at(.08) });
    await demo.sleep(50);
  }
  await until(actual + ' === ' + JSON.stringify(original));
  await js(find(range) + '.focus()');
  wc.sendInputEvent({ type:'keyDown', keyCode:'Right' });
  wc.sendInputEvent({ type:'keyUp', keyCode:'Right' });
  await until(actual + ' !== ' + JSON.stringify(original));
  await click('.depth-menu .depth-reset');
  await until(actual + ' === ' + JSON.stringify(original));
  moveAway();
  await click('.depth-menu .depth-swarm');
  await until("!!document.querySelector('.sw-ready') && !!document.querySelector('.depth-menu [data-swarm] .depth-rail')");
  await shot('effort-infinity', '.depth-menu', 20);
  await click('.depth-menu .depth-swarm');
  await until("!document.querySelector('.sw-ready')");
  assert.equal(await js(actual), original);
  await click('.depth-menu .depth-swarm');
  await until("!!document.querySelector('.sw-ready')");
  await click(effort);
  await until("!document.querySelector('.depth-menu')");
  await click('.sw-ready .sw-name');
  await until("!!document.querySelector('.sw-pop')");
  await shot('swarm-mode', '.sw-pop', 17);
  await js('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await click('.sw-ready .sw-plan');
  await until("!!document.querySelector('.sp-seed textarea')");
  await js('document.querySelector(".sp-seed textarea").focus()');
  await wc.insertText('一起检查工作台发布准备情况');
  await until("!!document.querySelector('.sp-review:enabled')");
  await click('.sp-add');
  await until("!!document.querySelector('.sp-review:disabled') && document.querySelectorAll('.sp-job').length === 4");
  await click('.sp-job:last-child .icon-btn');
  await until("!!document.querySelector('.sp-review:enabled')");
  await click('.sp-join [role=switch]');
  await until("document.querySelector('.sp-join [role=switch]').getAttribute('aria-checked') === 'false'");
  await click('.sp-join [role=switch]');
  await shot('plan', '.sp-plan', 18);
  await click('.sp-review');
  await until("document.querySelector('.orch-editor .orch-meta .name')?.value === '一起检查工作台发布准备情况'");
  await until("document.querySelectorAll('.orch-nodes [id^=orch-edit-]').length === 5");
  assert.equal(await js("document.querySelectorAll('.orch-side .orch-row').length"), 0);
  await click('.sw-ready .sw-plan');
  await until("!!document.querySelector('.sp-seed textarea')");
  await js('document.querySelector(".sp-seed textarea").focus()');
  await wc.insertText('一张不同的分工图');
  await click('.sp-target button:last-child');
  await until("document.querySelectorAll('.sp-probe').length===3 && !document.querySelector('.sp-job .field')");
  await click('.sp-verify [role=switch]');
  await shot('native-plan','.sp-plan',18);
  await click('.sp-review:enabled');
  await until("!!document.querySelector('.dialog .btn.danger')");
  await click('.dialog .actions .btn:first-child');
  await until("!document.querySelector('.dialog-bg') && document.querySelector('.sp-seed textarea')?.value==='一张不同的分工图'");
  assert.equal(await js("document.querySelector('.orch-editor .name').value"), '一起检查工作台发布准备情况');
  await click('.sp-target button:first-child');
  await until("document.querySelectorAll('.sp-job .field').length===3");
  await click('.sp-review:enabled');
  await until("!!document.querySelector('.dialog .btn.danger')");
  await click('.dialog .actions .btn:first-child');
  await until("!document.querySelector('.dialog-bg') && document.querySelector('.sp-seed textarea')?.value==='一张不同的分工图'");
  assert.equal(await js("document.querySelector('.orch-editor .name').value"), '一起检查工作台发布准备情况');
  await click('.sp-plan header .icon-btn');
  await click('.dialog .btn.danger');
  await until("!document.querySelector('.sp-plan') && !document.querySelector('.dialog-bg')");
  console.log('PASS cancelling handoff preserves the original workflow and the new sketch');
  const saveOnly = '.orch-foot .btn:not(.ghost,.primary)';
  if (await js(find(saveOnly) + '.disabled')) {
    await click('.orch-meta .select-trigger');
    await click('.select-popover .select-option:nth-child(2)');
  }
  await click(saveOnly + ':enabled');
  await until("!!document.querySelector('.orch-side .orch-row') || !!document.querySelector('.orch-err')");
  assert.equal(await js("document.querySelector('.orch-err')?.textContent || ''"), '');
  const graphRoot = '.orch-editor .orch-graph';
  const zoom = find(graphRoot + ' .ng-zoom-pct') + '?.textContent';
  await until(zoom + " === '100%' && document.querySelectorAll('.orch-editor .ng-edge').length === 4");
  await until("!document.querySelector('.orch-editor .ng-in')");
  assert.ok(await js(`(() => {
    const canvas = document.querySelector('.orch-editor .ng-viewport').getBoundingClientRect();
    return [...document.querySelectorAll('.orch-editor .ng-card')].every(card => {
      const r = card.getBoundingClientRect(), title = card.querySelector('.ng-t');
      return r.x >= canvas.x && r.right <= canvas.right && r.width >= 100 &&
        title.clientHeight + 1 >= title.scrollHeight && title.clientWidth + 1 >= title.scrollWidth;
    });
  })()`), 'the three branches, approval and join fit without hiding any title');
  await shot('review', '.orch', 10);
  await tap(graphRoot + ' .ng-zoom-in');
  await until(zoom + " !== '100%'");
  await tap(graphRoot + ' .ng-fit');
  await until(zoom + " === '100%'");
  await tap(graphRoot + ' .ng-card[data-node="b3"]');
  await until("document.activeElement.matches('.orch-editor #orch-edit-b3[open] summary')");
  await demo.sleep(520);
  await tap('.orch-editor #orch-edit-b3 summary');
  await until("!document.querySelector('.orch-editor .orch-node-edit[open]')");
  assert.ok(await js("document.querySelector('.orch-main').clientWidth >= document.querySelector('.orch').clientWidth - 16"));
  await click('.orch-browse');
  await until("document.querySelector('.orch-side .orch-row')?.clientWidth > 200");
  await click('.orch-browse');
  await until("!!document.querySelector('.orch-editor .orch-meta .name')?.clientWidth");
  await js("window.__store.getState().dispatchLayout({t:'dock.close', panel:'orchestra'})");
  await until("!document.querySelector('.orch-editor')");
  console.log('PASS editable split, blank task prevention, review and save');
  const checkDirect=async mobile=>{
    await click('.sw-ready .sw-plan');
    await until("!!document.querySelector('.sp-seed textarea')");
    await js('document.querySelector(".sp-seed textarea").focus()');
    await wc.insertText('核对价格计算与原有约束');
    await click('.sp-target button:last-child');
    await until("document.querySelectorAll('.sp-probe').length===3");
    await click('.sp-verify [role=switch]');
    if(mobile){
      for(const w of [430,390,320]){
        await size(w,844);
        await audit('native plan '+w, '.sp-plan');
      }
    }
    await click('.sp-review:enabled');
    const root=mobile?'.auto-page:not([hidden]) .host-form':'.host-form';
    const findRole=selector=>find(root+' '+selector);
    await until(findRole('.host-role[data-row="4"]')+'?.offsetWidth>0');
    assert.equal(await js(findRole('.host-brief textarea')+'.value'), '核对价格计算与原有约束');
    assert.equal(await js("document.querySelectorAll('"+root+" .host-role[data-row=\"4\"] .host-links button[aria-pressed=true]').length"),3);
    assert.equal(await js(findRole('.host-go')+'.disabled'),true);
    if(mobile){
      await shot('native-mobile');
      for(const w of [320,390,430]){
        await size(w,w===430?932:844);
        await audit('native preview '+w,root);
        for(const target of ['.host-role[data-row="2"]','.host-role[data-row="4"] .host-links','.host-go']){
          await js(findRole(target)+'.scrollIntoView({block:"center",behavior:"instant"})');
          await demo.sleep(80);
          await audit('native '+target+' '+w,root);
        }
        if(w===390)await shot('native-links');
        await click(root+' .host-budget summary');
        await js(findRole('.host-budget')+'.scrollIntoView({block:"center",behavior:"instant"})');
        await demo.sleep(120);
        await audit('native limits '+w,root);
        await click(root+' .host-budget summary');
        await js(findRole('.host-heading')+'.scrollIntoView({block:"start",behavior:"instant"})');
      }
    }
    await click(root+' .host-heading button');
    await until('!'+find(root));
    if(mobile)await click('.auto-page .over-close');
    else await js("window.__store.getState().dispatchLayout({t:'dock.close', panel:'orchestra'})");
    await until("!!document.querySelector('.welcome .sw-off')");
    console.log('PASS native 3-way split, dependent cross-check, no auto-run, '+(mobile?'phone':'desktop'));
  };
  await checkDirect(false);
  // Exercise the composer-to-automation handoff on a phone. A second sketch
  // stays unsaved, so the parent can verify only the desktop draft persisted.
  await size(390, 844);
  await until("!!document.querySelector('.app.mobile .sw-plan')");
  await click('.sw-ready .sw-plan');
  await until("!!document.querySelector('.sp-seed textarea')");
  await js('document.querySelector(".sp-seed textarea").focus()');
  await wc.insertText('检查窄屏布局');
  for (const w of [430, 390, 320]) {
    await size(w, w === 430 ? 932 : 844);
    await audit('plan ' + w, '.sp-plan');
    if (w === 390) await shot('mobile-plan');
    await js('document.querySelector(".sp-board").scrollTop = 1000');
    await demo.sleep(180);
    await audit('plan gate ' + w, '.sp-plan');
    await js('document.querySelector(".sp-board").scrollTop = 0');
  }
  await click('.sp-review');
  const inPage = '.auto-page:not([hidden]) .orch-editor';
  await until(find(inPage + ' .name') + '?.value === "检查窄屏布局"');
  await until(find(inPage + ' .orch-steps') + '?.clientWidth > 160');
  for (const w of [320, 390, 430]) {
    await size(w, w === 430 ? 932 : 844);
    await audit('review ' + w, '.auto-page .orch');
    assert.ok(await js("(() => { const r=document.querySelector('.auto-page .fam-tabs [aria-selected=true]').getBoundingClientRect();return r.x>=0 && r.right<=innerWidth; })()"), 'the selected tab scrolls into view');
    assert.deepEqual(await js("Array.from(document.querySelectorAll('.auto-page .orch-steps li'),el=>el.querySelectorAll('button').length)"), [3, 1, 1]);
    assert.equal(await js(find(inPage + ' .orch-form') + '.scrollWidth === ' + find(inPage + ' .orch-form') + '.clientWidth'), true);
    if (w === 390) await shot('mobile-review');
    await tap(inPage + ' .orch-steps [data-node="b1"]');
    await until(find(inPage + ' .orch-node-edit[open] .grid') + '?.clientWidth > 150');
    await demo.sleep(620);
    await audit('edit node ' + w, '.auto-page .orch');
    assert.equal(await js(find(inPage + ' .orch-node-edit[open] [aria-label="权限"]') + '.textContent.trim()'), '只规划');
    if (w === 390) await shot('mobile-node');
    await click(inPage + ' .orch-node-edit[open] summary');
    await js(find(inPage + ' .orch-form') + '.scrollTop = 0');
    await demo.sleep(220);
  }
  await click(inPage + ' .orch-view');
  await until(find(inPage + ' .ng-zoom') + '?.clientWidth > 0');
  await click(inPage + ' .ng-zoom-in');
  await click(inPage + ' .orch-view');
  await until('!!' + find(inPage + ' .orch-steps'));
  await click(inPage + ' .orch-foot .btn.ghost');
  await click('.dialog .btn.danger');
  await until('!' + find(inPage));
  await click('.auto-page .over-close');
  await until("!!document.querySelector('.welcome .sw-off')");
  await checkDirect(true);
  await size(1410, 940);
  await until("!!document.querySelector('.welcome .sw-off')");
  console.log('PASS phone plan, approval toggle, stacked execution steps, full graph, editable details and discard');
  await click('.sw-ready .sw-off');
  await until("!document.querySelector('.sw-ready')");
  const hero = '.welcome .cw-friend[data-friend=chan]';
  const lineup = "Array.from(document.querySelectorAll('.welcome .cw-friend'),p=>p.dataset.friend)";
  assert.deepEqual(await js(lineup), ['ember','sprout','pixel','chan','cat','chick']);
  await click('.welcome .cw-shelf');
  await until("!!document.querySelector('.cw-lineup')");
  await shot('lineup', '.cw-gallery', 14);
  await click('.cw-lineup button:last-child');
  await until("document.querySelector('.welcome .cw-friends').dataset.crew==='classic'");
  assert.equal((await js(lineup)).length, 7);
  await click('.cw-lineup button:first-child');
  await until("document.querySelector('.welcome .cw-friends').dataset.crew==='studio'");
  await click('.welcome .cw-shelf');
  await until("!document.querySelector('.cw-gallery')");
  await tap(hero, ['alt']);
  await until(find(hero) + '.dataset.pose==="coffee"');
  await tap(hero, [], 'right');
  await until(find(hero) + '.dataset.pose==="donut"');
  await tap(hero, [], 'left', 550);
  await until(find(hero) + '.dataset.pose==="heart"');
  await tap(hero);
  await tap(hero);
  await until("document.querySelectorAll('.welcome .cw-friend[data-on]').length === 5");
  await demo.sleep(800);
  await shot('companions');
  await size(920, 846);
  await demo.sleep(420);
  assert.ok(await js(`(() => {
    const top = Math.min(...[...document.querySelectorAll('.welcome .cw-friend[data-on]')].map(p => p.querySelector('.cw-body').getBoundingClientRect().top));
    return [...document.querySelectorAll('.welcome :is(.ha-open, .greet, .ha-board)')].every(el => !el.clientHeight || el.getBoundingClientRect().bottom <= top);
  })()`), 'the tower leaves space for the greeting and the usage button after resize');
  await size(1410, 940);
  const riders = await js("Array.from(document.querySelectorAll('.welcome .cw-friend[data-on]'),p=>({id:p.dataset.friend,y:p.getBoundingClientRect().y})).sort((a,b)=>a.y-b.y)");
  const middle = '.welcome .cw-friend[data-friend=' + riders[2].id + ']';
  const from = await pointAt(middle);
  const lift = { x:from.x - 125, y:from.y - 48 };
  await pointer('mouseMove',from);
  await pointer('mouseDown',from);
  await pointer('mouseMove',lift,['leftButtonDown']);
  await until(find(middle) + '.hasAttribute("data-held")');
  await until("document.querySelectorAll('.welcome .cw-friend[data-on]').length === 4 && !document.querySelector('.cw-friend[data-on][data-air]')");
  await shot('support', '.welcome .cw-friends', 213);
  await pointer('mouseMove',{ x:lift.x-63, y:lift.y-4 },['leftButtonDown']);
  await pointer('mouseUp',{ x:lift.x-63, y:lift.y-4 });
  await until("!document.querySelector('.cw-friend[data-air], .cw-friend[data-held]')");
  await tap(hero);
  await until("!document.querySelector('.welcome .cw-friend[data-on]')");
  await demo.sleep(950);
  await shot('workspace');
  console.log('PASS effort drag, cancel, double-click, keyboard, Swarm toggle, coffee, donut, long press, tower, removing a support, landing and scatter');

  await js('window.__store.getState().loadHistory(' + JSON.stringify(sid) + ')');
  await until("!!document.querySelector('.turn-sum')");
  // The isolated test composer receives an external draft, then a local
  // keystroke. Neither a mounted panel nor switching tabs may drop either.
  {
    const id = JSON.stringify(sid);
    const store = 'window.__store.getState()';
    const box = find('.pane.focused .composer textarea');
    await until(box + '?.value === ""');
    await js(store + '.setDraft(' + id + ', "待确认 ")');
    await until(box + '.value === "待确认 "');
    await js('(() => { const b = ' + box + '; b.focus(); b.setSelectionRange(b.value.length,b.value.length); })()');
    await wc.insertText('A1');
    await until(store + '.open[' + id + '].draft === "待确认 A1"');
    await until(store + '.loadDraft(' + id + ').then(d => d === "待确认 A1")');
    await js(store + '.setActive(null)');
    await until('!!' + find('.welcome textarea'));
    await js(store + '.setActive(' + id + ')');
    await until(box + '?.value === "待确认 A1"');
    await js('(() => { const b = ' + box + '; b.focus(); b.select(); })()');
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
    await until(store + '.open[' + id + '].draft === ""');
    await until(store + '.loadDraft(' + id + ').then(d => d === "")');
    console.log('PASS conversation draft restored after switching tabs, including inserted text, then cleared');
  }
  await click('.turn-sum-row .sw-hint');
  await until("document.querySelectorAll('.sw-arm').length === 3");
  await until("document.querySelector('.sw-foot time')?.textContent === '0:27'");
  await until("document.querySelector('.sw-foot')?.textContent.includes('9 次工具调用') && document.querySelector('.sw-foot')?.textContent.includes('Token')");
  await until("!document.querySelector('.turn-body.moving')");
  await demo.sleep(360);
  await tap('.thinking .tl-head');
  await demo.sleep(420);
  await until("document.querySelector('.thinking-body')?.textContent.includes('安排分工')");
  await until("document.querySelector('.th-jump b')?.textContent==='确认检查范围'");
  const chatTop = await js("document.querySelector('.thinking').closest('.chat').scrollTop");
  await tap('.th-jump button:last-child');
  await until("document.querySelector('.th-jump b').textContent==='安排分工' && document.querySelector('.thinking-body').scrollTop>0");
  assert.equal(await js("document.querySelector('.thinking-body [data-reading]')?.textContent"), '安排分工');
  await shot('reasoning', '.thinking', 8);
  await js("document.querySelector('.th-jump button:last-child').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}))");
  await until("document.querySelector('.th-jump b').textContent==='确认检查范围' && document.querySelector('.thinking-body').scrollTop===0");
  assert.equal(await js("document.querySelector('.thinking').closest('.chat').scrollTop"), chatTop);
  await click('.thinking .tl-head');
  await until("document.querySelectorAll('.sw-outcome').length===3 && !!document.querySelector('.sw-merge')");
  await until("document.querySelector('.sw-origin').textContent.includes('发布准备情况')");
  await shot('timeline', '.sw-run', 12);
  await click('.sw-merge');
  await until("document.activeElement.matches('.turn-answer .msg-text')");
  const waterfall = '.sw-switch button[data-view=trace]';
  await click(waterfall);
  await until("document.querySelectorAll('.sw-meter i').length===3");
  await shot('timings', '.sw-run', 12);
  await click('.sw-bar:nth-child(3)');
  await until("document.querySelector('.sw-inspect')?.textContent.includes('三处窄屏')");
  await click('.sw-inspect-head .icon-btn');
  const graph = '.sw-switch button:last-child';
  await click(graph);
  const fits = "(() => { const m=document.querySelector('.sw-map'); if(!m)return false; const h = m.querySelector('svg.sw-wires').getBoundingClientRect().height; return Math.abs(h-216)<1 && m.scrollWidth <= m.clientWidth + 1 && m.scrollHeight <= m.clientHeight + 1 })()";
  await until(fits);
  await click('.sw-leaf:nth-child(2)');
  await until("document.querySelector('.sw-inspect')?.textContent.includes('三处窄屏')");
  await click('.sw-inspect-head .icon-btn');
  await shot('map', '.sw-run', 12);
  const put = session => js('window.__cwBackground.inject(' + JSON.stringify(session) + ')');
  const running = activeRun();
  await put(running);
  await until("document.querySelectorAll('.sw-leaf[data-state=active]').length === 3 && !!document.querySelector('.tb-rail')");
  await shot('map-active', '.sw-run', 12);
  await click('.sw-switch button:first-child');
  await until("document.querySelectorAll('.sw-arm[data-state=active]').length === 3");
  await until("document.querySelector('.sw-activity')?.textContent.includes('列出源文件')");
  assert.ok(await js("!document.querySelector('.sw-merge, .sw-outcome')"));
  await shot('branches', '.sw-run', 12);
  const partial = structuredClone(running);
  for (const t of partial.tasks.slice(0,2)) {
    t.status = 'completed';
    t.endedAt = Date.now();
    t.agents[0].state = 'done';
    t.agents[0].endedAt = t.endedAt;
  }
  await put(partial);
  await until("document.querySelectorAll('.sw-outcome').length===2 && document.querySelectorAll('.sw-arm[data-state=active]').length===1 && !document.querySelector('.sw-merge')");
  await shot('partial', '.sw-run', 12);
  await put(running);
  await until("document.querySelectorAll('.sw-arm[data-state=active]').length===3");
  await put(workflowPulse('studio-qa', '核对三种屏幕的布局', 2, 3));
  await put(workflowPulse('studio-assets', '检查图标和封面', 1, 4));
  await until("document.querySelectorAll('.tb-rail .tb-unit').length===3");
  assert.deepEqual(await js("Array.from(document.querySelectorAll('.tb-unit small'), n=>n.textContent)"), ['67%','25%']);
  await hover('.tb-unit[data-ring="1"]');
  await until("document.querySelector('.tb-peek')?.textContent.includes('核对三种屏幕的布局')");
  await shot('rail', '.tb-dock', 285);
  assert.ok(await js(`(() => {
    const left = document.querySelector('.tb-dock').getBoundingClientRect().left;
    return [...document.querySelectorAll('.pane[data-right] .info-col button')].every(b => !b.clientWidth || b.getBoundingClientRect().right <= left);
  })()`), 'the rail cannot cover the conversation info controls');
  const dock = "document.querySelector('.tb-dock')";
  const origin = await js(dock + '.getBoundingClientRect().toJSON()');
  const pt = { x: Math.round(origin.x + 20), y: Math.round(origin.y + 18) };
  wc.sendInputEvent({ type:'mouseMove', ...pt });
  await demo.sleep(38);
  wc.sendInputEvent({ type:'mouseDown', button:'left', clickCount:1, ...pt });
  await demo.sleep(46);
  wc.sendInputEvent({ type:'mouseMove', button:'left', modifiers:['leftButtonDown'], ...pt, y:pt.y + 92 });
  await demo.sleep(96);
  await until(dock + '.hasAttribute("data-moving")');
  wc.sendInputEvent({ type:'mouseUp', button:'left', clickCount:1, ...pt, y:pt.y + 92 });
  await until(dock + '.getBoundingClientRect().y > ' + (origin.y + 86) + " && window.__store.getState().settings['ui.taskBeacon.position'] > 38");
  assert.equal(await js("!!document.querySelector('.tb-menu:not([inert])')"), false);
  await click('.tb-options');
  await click('.tb-menu:not([inert]) .cm-it:last-child');
  await until("window.__store.getState().settings['ui.taskBeacon.position'] === 34");
  moveAway();
  await click('.tb-rail');
  await until("document.querySelector('.tb-menu:not([inert])')?.textContent.includes('3 个任务')");
  await shot('tasks', '.tb-menu:not([inert])', 14);
  await click('.tb-menu:not([inert]) .cm-it.one');
  await until("!!document.querySelector('.tb-rail[data-compact]')");
  await click('.tb-rail');
  await click('.tb-menu:not([inert]) .cm-it.one');
  await until("!document.querySelector('.tb-rail[data-compact]')");
  await put(workflowPulse('studio-qa', '核对三种屏幕的布局', 2, 3, 'failed'));
  await put(workflowPulse('studio-assets', '检查图标和封面', 1, 4, 'stopped'));
  await until("!!document.querySelector('.tb-rail [data-state=failed]') && document.querySelectorAll('.tb-rail .tb-unit').length===2");
  await shot('task-failed', '.tb-dock', 172);
  await click(graph);
  console.log('PASS history, summaries, parallel wall time, live branches, inspector, task rail');
  for (const w of [320, 390, 430]) {
    await size(w, w === 430 ? 932 : 844);
    await until("!!document.querySelector('.sw-run')");
    if (!await js("!!document.querySelector('.sw-map')")) await click(graph);
    await until(fits);
    await audit('map ' + w, '.sw-run, .tb-rail');
    const bounds = await js("document.querySelector('.tb-rail').getBoundingClientRect().toJSON()");
    assert.ok(bounds.top >= 0 && bounds.bottom <= 80 && bounds.right <= w, 'task icon stays in the mobile title bar');
    if (w === 390) {
      await shot('mobile-map');
      await click(waterfall);
      await audit('waterfall', '.sw-run');
      await shot('mobile-timings');
      await click('.sw-switch button:first-child');
      await audit('timeline', '.sw-run');
      await shot('mobile-branches');
      await click(graph);
      await click('.tb-rail');
      await until("!!document.querySelector('.tb-menu:not([inert])')");
      await audit('task sheet', '.tb-menu:not([inert])');
      await js('document.querySelector(".tb-menu:not([inert])").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
      await until("!document.querySelector('.tb-menu:not([inert])')");
    }
    await js("window.__store.setState({ sidebarOpen: true })");
    await until(three + ' && ' + art);
    await demo.sleep(480);
    await audit('drawer ' + w, '.app.mobile .sidebar');
    if (w === 390) await shot('mobile-sidebar');
    if (w === 430) {
      // A single pixel of 3D overflow makes Chromium put a horizontal scrollbar over the bottom row.
      const toggle = '.sidebar .has-pocket .sb-group-head';
      const wasOpen = await js(find(toggle) + '.getAttribute("aria-expanded")==="true"');
      if (!wasOpen) await click(toggle);
      await demo.sleep(620);
      assert.ok(await js('(() => {const l=document.querySelector(".sidebar .sb-list"); return l.scrollWidth === l.clientWidth})()'),
        'the open glass lid must fit in the drawer without a horizontal scrollbar');
      await audit('expanded drawer ' + w, '.app.mobile .sidebar');
      if (!wasOpen) await click(toggle);
    }
    await click('button[data-id=project-shelf]');
    await until("document.querySelectorAll('.gf-root').length===3");
    await demo.sleep(950);
    await audit('shelf ' + w, '.shelf');
    if (w === 390) await shot('mobile-folders');
    await click('.shelf-head button[aria-label="关闭"]');
    await js("window.__store.setState({ sidebarOpen: false })");
    await demo.sleep(400);
  }
  for (const task of running.tasks) {
    task.status = 'completed';
    task.endedAt = Date.now();
    for (const a of task.agents) { a.state = 'done'; a.endedAt = task.endedAt; }
  }
  await put(running);
  await until("!!document.querySelector('.tb-rail [data-state=done]')");
  await size(1300, 890);
  await until(three + ' && ' + art);
  await js('window.__store.getState().setSetting("ui.theme","light")');
  await demo.sleep(800);
  await shot('light');
  await shot('light-sidebar', '.sidebar', 0);
  await click('button[data-id=project-shelf]');
  await demo.sleep(1400);
  await shot('light-folders', '.shelf', 20);
  await click('.shelf-head button[aria-label="关闭"]');
  // Opening a folder past the first page used to ask for every project before it.
  // Workspaces are inserted first, so our three original projects are now below the fold.
  for (let i = 1; i <= 12; i++) {
    const extra = path.join(home, 'extra', 'shelf-' + i);
    fs.mkdirSync(extra, { recursive: true });
    await js('window.__store.getState().addWorkspace(' + JSON.stringify(extra) + ')');
  }
  await until("document.querySelectorAll('.sidebar .pocket').length === 15");
  await js(find(blog) + '.scrollIntoView({block:"center"})');
  await click(blog + ' .pocket-options');
  await click('.menu [data-id=browse]');
  await until("document.querySelector('.shelf-detail .shelf-path')?.textContent.endsWith('blog-site')");
  const page = "document.querySelectorAll('.shelf .gf-root').length";
  assert.equal(await js(page), 12);
  await click('.shelf-head [aria-label="关闭"]');
  await js("document.querySelector('.sidebar .sb-list').scrollTop = 0");
  await click('button[data-id=project-shelf]');
  await until(page + ' === 12');
  assert.ok(await js("!document.querySelector('.shelf .gf-hit[title=blog-site]')"));
  await js("document.querySelector('.shelf-head input').focus()");
  await wc.insertText('blog-site');
  await until(page + ' === 1');
  await click('.shelf .gf-hit[title=blog-site]');
  await click('.shelf-bar nav button:nth-child(2)');
  await until("document.querySelector('.shelf-detail .shelf-path')?.textContent.endsWith('blog-site')");
  await click('.shelf-head [aria-label="清除"]');
  await until(page + " === 12 && !document.querySelector('.shelf-detail,.gf-root[data-open]')");
  assert.ok(await js("document.activeElement.matches('.shelf-head input')"));
  await click('.shelf-board > .btn');
  await until(page + ' === 15');
  assert.equal(await js("new Set(Array.from(document.querySelectorAll('.shelf .gf-hit'),el=>el.title)).size"), 15);

  // Hold just the local fixture's upload in transit. The file must land in the
  // original folder, without reopening it after switching projects.
  const web = wc.session.webRequest;
  let resume;
  web.onBeforeRequest({ urls: [new URL(url).origin + '/api/project-files*'] }, (request, next) => {
    if (request.method === 'POST') resume = next;
    else next({});
  });
  try {
    await drop('background upload', '.shelf .gf-root:has([title="shelf-12"])');
    await click('.dialog .btn.primary');
    for (let i = 0; i < 60 && !resume; ++i) await demo.sleep(50);
    assert.ok(resume, 'delayed the fixture upload');
    await click('.shelf .gf-hit[title=notes-app]');
    await until("document.querySelector('.shelf-bar strong')?.textContent === 'notes-app'");
  } finally {
    web.onBeforeRequest(null);
    resume?.({});
  }
  await until("document.querySelector('.shelf .gf-hit[title=shelf-12]')?.getAttribute('aria-label').includes('1 资料')");
  await demo.sleep(300);
  assert.equal(await js("document.querySelector('.shelf-bar strong')?.textContent"), 'notes-app');
  await click('.shelf-head [aria-label="关闭"]');
  console.log('PASS direct open beyond page one, clear stale details, load more and switch during upload');
  await size(390, 844);
  await js("window.__store.getState().openSettings({section: 'account'})");
  await until('!!' + find('.sp-layer.phone .sp-more-h'));
  await click('.sp-layer.phone .sp-more-h');
  await demo.sleep(750);
  await audit('account', '.sp-layer');
  await shot('phone-account');
  const overflow = await js(`(() => {
    const el = document.querySelector('.sp-layer .sp-scroll');
    if (el.scrollWidth <= el.clientWidth + 1) return [];
    return [...el.querySelectorAll('*')].filter(n => n.getBoundingClientRect().right > innerWidth + 1).slice(0, 9).map(n => [n.className, n.clientWidth, n.textContent.slice(0,20)]);
  })()`);
  if (overflow.length) failures.push('account overflow ' + JSON.stringify(overflow));
  assert.deepEqual(failures, []);
  console.log('PASS 320, 390, 430 and desktop, phone targets, shared textures and completion');
  fs.writeFileSync(path.join(home, 'studio-passed'), sid);
}

if (process.versions.electron) {
  render().then(() => require('electron').app.exit(0), e => { console.error(e); require('electron').app.exit(1); });
} else {
  run().catch(e => { console.error(e); process.exitCode = 1; });
}
