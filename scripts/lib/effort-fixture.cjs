// Driven only by persistent-smoke.cjs, with a disposable profile and a loopback relay.
const assert = require('node:assert/strict');

module.exports = async ({ wc, js, find, click, until, shot, size, codex }) => {
  const chip = '.welcome .depth-chip';
  const model = '.welcome .mm-anchor .chip';
  const toggle = '.depth-menu .depth-persistent';
  const open = async () => { await click(chip); await until('!!' + find(toggle)); };
  const expectLevel = level => until(find(chip) + '?.textContent.trim() === ' + JSON.stringify(level));
  const closed = () => until('!' + find('.depth-menu'));
  const key = keyCode => {
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
  };
  const labels = () => js("Array.from(document.querySelectorAll('.depth-menu [role=radio]'),e=>e.textContent.trim())");
  const fixed = ['Low', 'Medium', 'High', 'XHigh', 'Max'];
  let desktopModel;
  const escape = async () => { key('Escape'); await closed(); };
  const roundTrip = async (level, name) => {
    await click('.depth-menu [data-level="' + level.toLowerCase() + '"]');
    await closed();
    await expectLevel(level);
    await open();
    await click(toggle);
    await expectLevel('Persistent');
    await until(find(toggle) + '.getAttribute("aria-checked") === "true"');
    desktopModel = await js(find('.depth-menu .depth-caption small') + '.textContent.trim()');
    assert.match(desktopModel, /6\.3[ -]astra/i);
    assert.match(await js(find('.depth-menu .depth-reset') + '.title'), /Effort/);
    await shot(name, '.depth-menu', 18);
    await escape();
    await open();
    await click(toggle);
    await expectLevel(level);
    await escape();
  };
  await until(find(model) + '?.textContent.includes("Jarvis AI")');
  await open();
  assert.deepEqual(await labels(), fixed);
  await roundTrip('Max', 'persistent-gpt');
  if (codex) {
    await click(model);
    const astra = '[data-sec="agent:codex"] [role=option] .mm-label .m';
    const select = 'Array.from(document.querySelectorAll(' + JSON.stringify(astra) + ')).find(e => /6\\.3[ -]astra/i.test(e.textContent))';
    await until('!!' + select);
    await js(select + '.click()');
    await until('!!' + find('.welcome .mm-glyph[data-agent="codex"]'));
    await open();
    assert.deepEqual(await labels(), [...fixed, 'Ultra']);
    await shot('effort-codex', '.depth-menu', 18);
    await roundTrip('Ultra', 'persistent-codex');
  }
  const previous = codex ? 'Ultra' : 'Max';
  for (const [command, level] of [['/persistent', 'Persistent'], ['/persistent off', previous]]) {
    const box = find('.welcome textarea');
    await js(box + '.focus()');
    await wc.insertText(command);
    await until(box + '.value === ' + JSON.stringify(command));
    key('Enter');
    await expectLevel(level);
    await until(box + '.value === ""');
  }
  await size(320, 567);
  await click(model);
  await click('.mm .depth-persistent');
  await until(find('.mm .depth-persistent') + '?.getAttribute("aria-checked") === "true"');
  assert.equal(await js(find('.mm .depth-caption small') + '.textContent.trim()'), desktopModel);
  assert.match(await js(find('.mm .mm-sheet-h') + '.textContent.trim()'), /Effort/);
  const fits = s => js('Array.from(document.querySelectorAll(' + JSON.stringify(s) + '), b => {const r=b.getBoundingClientRect(); return r.x>=0 && r.right<=innerWidth+1 && b.scrollWidth<=b.clientWidth+1})');
  const radios = await fits('.mm .depth-labels [role=radio]');
  assert.equal(radios.length, fixed.length + Number(codex));
  assert.ok(radios.every(Boolean));
  await js(find('.mm .depth-persistent') + '.scrollIntoView({block:"center"})');
  await shot('persistent-mobile');
  key('Escape');
  await until('!' + find('.mm'));
  await size(1360, 860);
  await js("window.__store.getState().openSettings({section: 'providers'})");
  await click('[data-act=quick]');
  const api = '.qc-fmt [role=radio]';
  await until('!!' + find(api));
  assert.equal((await fits(api)).length, 4);
  const response = 'Array.from(document.querySelectorAll(' + JSON.stringify(api) + ')).find(e=>e.textContent.trim()==="Responses")';
  await js(response + '.click()');
  await until(response + '.getAttribute("aria-checked")==="true"');
  // Only fixture data, in the isolated renderer. Simulate a paste without
  // reading or changing the user's system clipboard.
  const base = process.env.STUDIO_RELAY;
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  const paste = async (url, key) => {
    const data = JSON.stringify(url.replace('://', '\\://') + '\\\n' + key);
    const urlField = find('[data-qc=base]');
    await js('(() => {const clipboardData=new DataTransfer(); clipboardData.setData("text/plain",' + data + ');' +
      urlField + '.dispatchEvent(new ClipboardEvent("paste",{clipboardData, bubbles:true, cancelable:true}));})()');
    await until(urlField + '.value === ' + JSON.stringify(url));
    await until(find('[data-qc=key]') + '.value === ' + JSON.stringify(key));
    assert.equal(await js(find('[data-qc=key]') + '.type'), 'password');
  };
  const cancel = '.qc-actions.with-cancel .ghost';
  const connect = '[data-qc=connect]';
  await paste('https://responses.example/v1', 'sk-fixture-only');
  await shot('responses', '.connect-model', 14);
  await size(320, 567);
  assert.deepEqual(await fits(api), [true, true, true, true]);
  await click(cancel); // The screenshot address must never be contacted.
  await size(1360, 860);
  await click('[data-act=quick]');
  const count = 'window.__store.getState().providers.length';
  const before = await js(count);
  await paste(base, 'sk-delay-fixture');
  await click(connect);
  await until(find(connect) + '.disabled');
  await click(cancel);
  await until('!' + find('.connect-model'));
  await click('[data-act=quick]');
  await paste(base, 'sk-fixture-only');
  assert.equal(await js(find('[data-qc=base]') + '.value'), base);
  await click(connect);
  await until(count + ' === ' + (before + 1));
  await until('!' + find('.connect-model'));
  const flags = await js('window.__store.getState().providers.filter(p => p.baseUrl === ' + JSON.stringify(base) +
    ').map(p => [p.responsesOnly, p.responsesStream, p.models.length])');
  assert.deepEqual(flags, [[true, true, 3], [true, true, 3]]);
  console.log('PASS English effort, Persistent, previous level after Escape, slash controls, phone, two-line paste, Cancel and auto Responses');
};
