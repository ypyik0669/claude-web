import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ net: {} }));
const { MacSelfUpdate } = await import('./mac-update');

describe('what a swap left, across starts', () => {
  it('a failed version stays failed on every later start (not fetched again to be refused again); a successful swap forgets it', () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-macupd-'));
    const dir = path.join(userData, 'update');
    const leave = (text: string) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'result'), text); };

    leave('fail 0.3.0 mv: rename a to b: Operation not permitted\n');
    const first = new MacSelfUpdate(dir);
    expect(first.takeResult()).toEqual({ ok: false, version: '0.3.0', error: 'mv: rename a to b: Operation not permitted' });
    expect(fs.existsSync(dir)).toBe(false);
    expect(first.failed()).toEqual({ version: '0.3.0', error: 'mv: rename a to b: Operation not permitted' });

    for (let start = 2; start <= 3; start++) {
      const u = new MacSelfUpdate(dir);
      expect(u.takeResult()).toBeNull();
      expect(u.failed()?.version).toBe('0.3.0');
    }

    leave('ok 0.3.1\n');
    const after = new MacSelfUpdate(dir);
    expect(after.takeResult()).toEqual({ ok: true, version: '0.3.1' });
    expect(after.failed()).toBeNull();
    fs.rmSync(userData, { recursive: true, force: true });
  });
});

// 0.5.19 on: the dmg itself is the update (releases stop carrying a zip). A real dmg, made and attached by hdiutil — macOS
// only. The download is skipped: the file is already in the update folder with the sha512 latest-mac.yml would give.
describe.skipIf(process.platform !== 'darwin')('an update from a dmg', () => {
  it('copies the app out of the dmg (signature, symlinks and modes kept), checks it and detaches the dmg', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-macdmg-')));
    try {
      const src = path.join(root, 'src');
      const app = path.join(src, 'Claude Web.app');
      fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
      fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0"><dict>',
        '<key>CFBundleIdentifier</key><string>com.claude-web.desktop</string>',
        '<key>CFBundleShortVersionString</key><string>9.9.9</string>',
        '<key>CFBundleExecutable</key><string>Claude Web</string>',
        '</dict></plist>', ''].join('\n'));
      fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'Claude Web'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      fs.symlinkSync('MacOS/Claude Web', path.join(app, 'Contents', 'link'));
      fs.symlinkSync('/Applications', path.join(src, 'Applications'));
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app]);

      const dir = path.join(root, 'update');
      fs.mkdirSync(dir);
      const dmg = path.join(dir, 'ClaudeWeb-9.9.9-mac-arm64.dmg');
      execFileSync('/usr/bin/hdiutil', ['create', '-quiet', '-volname', 'Claude Web 9.9.9', '-srcfolder', src, '-format', 'UDZO', dmg]);
      const bytes = fs.readFileSync(dmg);
      const file = { url: path.basename(dmg), sha512: crypto.createHash('sha512').update(bytes).digest('base64'), size: bytes.length };

      const u = new MacSelfUpdate(dir);
      const done: number[] = [];
      const staged = await u.fetch('9.9.9', `https://example.invalid/${file.url}`, file, (p) => done.push(p));
      expect(staged).toEqual({ version: '9.9.9', app: path.join(dir, 'new', 'Claude Web.app') });
      expect(done.at(-1)).toBe(100);
      expect(fs.statSync(path.join(staged.app, 'Contents', 'MacOS', 'Claude Web')).mode & 0o111).toBeTruthy();
      expect(fs.readlinkSync(path.join(staged.app, 'Contents', 'link'))).toBe('MacOS/Claude Web');
      execFileSync('/usr/bin/codesign', ['--verify', '--strict', staged.app]); // throws if the signature did not survive
      expect(fs.existsSync(dmg)).toBe(false); // the copied app is what is kept
      expect(fs.existsSync(path.join(dir, 'mnt'))).toBe(false); // detached and gone
      expect(execFileSync('/usr/bin/hdiutil', ['info'], { encoding: 'utf8' })).not.toContain(path.join(dir, 'mnt'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
