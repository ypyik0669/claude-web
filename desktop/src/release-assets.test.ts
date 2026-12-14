// What a release carries (0.5.19 on: one installer per system plus what the installed apps fetch by themselves) and
// that every place naming those files agrees: electron-builder.yml's targets and artifact names, the download links an
// app that cannot update itself offers (update-policy.ts), the asset list release.yml checks the draft against, and the
// latest-mac.yml the finish job writes (scripts/release/finish-draft.mjs).
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { manualDownloadUrl } from './update-policy';

const ROOT = path.resolve(__dirname, '../..');
const builder = YAML.parse(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'));
const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
const finish: {
  mergedMacYml: (ymls: string[], version: string, date?: string) => string;
  releaseNotes: (log: string, version: string) => string;
  assetLabel: (name: string) => string | undefined;
} = await import(pathToFileURL(path.join(ROOT, 'scripts/release/finish-draft.mjs')).href);

const targets = (t: unknown[]) => t.map((x) => (typeof x === 'string' ? x : (x as { target: string }).target));
// electron-builder's names for x64 in a file name (builder-util getArtifactArchName)
const archName = (ext: string) => (ext === 'AppImage' ? 'x86_64' : ext === 'deb' ? 'amd64' : 'x64');
const named = (pattern: string, v: string, os: string, ext: string, arch = archName(ext)) =>
  pattern.replace('${version}', v).replace('${os}', os).replace('${arch}', arch).replace('${ext}', ext);
const fileOf = (url: string) => url.slice(url.lastIndexOf('/') + 1);
const repo = 'ypyik0669/claude-web';
const v = '0.5.19';

describe('what a release carries', () => {
  it.skipIf(process.platform === 'win32')('each Mac uploads only its own dmg, and every job checks its files before uploading', () => {
    const jobs = YAML.parse(workflow).jobs;
    const upload = jobs.build.steps.find((s: { name?: string }) => s.name === 'upload to the draft release').run;
    const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-release-'));
    const dist = path.join(dir, 'dist-desktop');
    const expected = /want="([^"]+)"/.exec(workflow)![1].replaceAll('$V', version).split(' ');
    try {
      fs.mkdirSync(dist);
      const sent: string[] = [];
      for (const { sidecar_platform: platform } of jobs.build.strategy.matrix.include) {
        const files = expected.filter(name => platform.startsWith('darwin') ? name.endsWith('-mac-' + platform.slice(7) + '.dmg')
          : platform === 'win32-x64' ? name.includes('-win-') || name === 'latest.yml' : name.includes('-linux-') || name === 'latest-linux.yml');
        const script = upload.replaceAll('${{ matrix.sidecar_platform }}', platform);
        const run = () => spawnSync('bash', ['-ec', 'gh() { echo "$4"; }\n' + script],
          { cwd: dir, encoding: 'utf8', env: { ...process.env, TAG: 'v' + version, GITHUB_REPOSITORY: repo } });
        for (const f of files) fs.writeFileSync(path.join(dist, f), 'artifact');
        const ok = run();
        expect(ok.status, ok.stderr || ok.error?.message).toBe(0);
        const names = ok.stdout.split('\n').filter(x => x.startsWith('dist-desktop/')).map(fileOf);
        expect(names.sort()).toEqual(files.sort());
        sent.push(...names);
        fs.truncateSync(path.join(dist, files.at(-1)!));
        const bad = run();
        expect(bad.status).toBe(1);
        expect(bad.stdout).not.toMatch(/^dist-desktop\//m);
      }
      expect([...sent, 'latest-mac.yml'].sort()).toEqual(expected.sort());
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('one installer per system: the NSIS exe (no portable exe), the dmg, an AppImage and a deb', () => {
    expect(targets(builder.win.target)).toEqual(['nsis']);
    expect(builder.portable).toBeUndefined();
    // the dmg only since 0.5.19 (that release still carried zips for the apps of 0.5.18 and before)
    expect(targets(builder.mac.target)).toEqual(['dmg']);
    expect(targets(builder.linux.target)).toEqual(['AppImage', 'deb']);
  });

  it('the file names are the ones the apps offer when they cannot update themselves', () => {
    expect(named(builder.win.artifactName, v, 'win', 'exe')).toBe(fileOf(manualDownloadUrl({ repo, version: v, platform: 'win32', arch: 'x64' })));
    for (const arch of ['arm64', 'x64']) {
      expect(named(builder.dmg.artifactName, v, 'mac', 'dmg', arch)).toBe(fileOf(manualDownloadUrl({ repo, version: v, platform: 'darwin', arch })));
    }
    expect(named(builder.linux.artifactName, v, 'linux', 'AppImage')).toBe(fileOf(manualDownloadUrl({ repo, version: v, platform: 'linux', arch: 'x64', linux: 'appimage' })));
    expect(named(builder.linux.artifactName, v, 'linux', 'deb')).toBe(fileOf(manualDownloadUrl({ repo, version: v, platform: 'linux', arch: 'x64', linux: 'deb' })));
  });

  it("release.yml checks the draft for exactly those, plus the update files and the exe's blockmap", () => {
    const want = /want="([^"]+)"/.exec(workflow)?.[1].replaceAll('$V', v).split(' ').sort();
    expect(want).toEqual([
      named(builder.dmg.artifactName, v, 'mac', 'dmg', 'arm64'),
      named(builder.dmg.artifactName, v, 'mac', 'dmg', 'x64'),
      named(builder.linux.artifactName, v, 'linux', 'deb'),
      named(builder.linux.artifactName, v, 'linux', 'AppImage'),
      named(builder.win.artifactName, v, 'win', 'exe'),
      `${named(builder.win.artifactName, v, 'win', 'exe')}.blockmap`,
      'latest-linux.yml',
      'latest-mac.yml',
      'latest.yml',
    ].sort());
    // published from the upload step only (never electron-builder's own publishing, which sent every file it made)
    expect(workflow).toContain('--publish never');
    expect(workflow).not.toMatch(/--publish (always|\$\{\{)/);
  });

  it('on the release page the files only the apps fetch say so (a label in place of the name); installers show their names', () => {
    const want = /want="([^"]+)"/.exec(workflow)![1].replaceAll('$V', v).split(' ');
    const support = want.filter((n) => /\.(yml|blockmap)$/.test(n));
    expect(support).toHaveLength(4);
    for (const n of support) expect(finish.assetLabel(n)).toMatch(/^Auto-update .+ no need to download（自动更新用，不用下载）$/);
    for (const n of want.filter((x) => !support.includes(x))) expect(finish.assetLabel(n)).toBeUndefined();
    // the finish job labels whatever the draft holds, through this one function
    expect(workflow).toContain('finish-draft.mjs --label "$name"');
  });

  it('the Mac app is signed whole (scripts/mac/sign.cjs), never left unsigned again', () => {
    expect(builder.mac.identity).toBe('-');
    expect(builder.mac.sign).toBe('scripts/mac/sign.cjs');
    expect(fs.existsSync(path.join(ROOT, builder.mac.sign))).toBe(true);
    expect(builder.mac.hardenedRuntime).toBe(false);
  });
});

describe('latest-mac.yml from both mac jobs (finish-draft.mjs)', () => {
  const job = (arch: string, zip = true) => [
    `version: ${v}`, 'files:',
    ...(zip ? [`  - url: ClaudeWeb-${v}-mac-${arch}.zip`, `    sha512: z${arch}`, `    size: 1`] : []),
    `  - url: ClaudeWeb-${v}-mac-${arch}.dmg`, `    sha512: d${arch}`, `    size: 2`,
    `path: ClaudeWeb-${v}-mac-${arch}.zip`, `sha512: z${arch}`, '',
  ].join('\n');

  it('lists both dmgs (what 0.5.19 on replace themselves from) and both zips while a release still has them', () => {
    const yml = finish.mergedMacYml([job('arm64'), job('x64')], v, '2026-12-04T00:00:00.000Z');
    expect(YAML.parse(yml)).toEqual({
      version: v,
      files: [
        { url: `ClaudeWeb-${v}-mac-x64.dmg`, sha512: 'dx64', size: 2 },
        { url: `ClaudeWeb-${v}-mac-arm64.dmg`, sha512: 'darm64', size: 2 },
        { url: `ClaudeWeb-${v}-mac-x64.zip`, sha512: 'zx64', size: 1 },
        { url: `ClaudeWeb-${v}-mac-arm64.zip`, sha512: 'zarm64', size: 1 },
      ],
      path: `ClaudeWeb-${v}-mac-x64.dmg`,
      sha512: 'dx64',
      releaseDate: '2026-12-04T00:00:00.000Z',
    });
    expect(YAML.parse(finish.mergedMacYml([job('arm64', false), job('x64', false)], v)).files.map((f: { url: string }) => f.url)).toEqual([`ClaudeWeb-${v}-mac-x64.dmg`, `ClaudeWeb-${v}-mac-arm64.dmg`]);
  });

  it('fails without both architectures (a Mac whose one is missing could only download by hand)', () => {
    expect(() => finish.mergedMacYml([job('arm64')], v)).toThrow(/1 dmg/);
    expect(() => finish.mergedMacYml([job('arm64'), job('x64')], '0.5.20')).toThrow(/0 dmg/);
  });

  it('the notes are the English section of the version', () => {
    const log = '# Changelog\n\n## [0.5.19] - 2026-12-04\n\n### Fixed\n\n- a\n\n## [0.5.18] - 2026-11-27\n\n- b\n';
    expect(finish.releaseNotes(log, '0.5.19')).toBe('### Fixed\n\n- a\n');
    expect(() => finish.releaseNotes(log, '9.9.9')).toThrow(/no section/);
  });
});

describe('what the Mac app is signed with (scripts/mac/sign.cjs)', () => {
  const sign: {
    isMachO: (f: string) => boolean;
    notCode: (f: string) => boolean;
    signOptions: (opts: Record<string, unknown>, env: Record<string, string | undefined>) => {
      identity: string; keychain?: string; ignore: unknown; optionsForFile: (f: string) => Record<string, unknown>;
    };
  } = createRequire(import.meta.url)(path.join(ROOT, 'scripts/mac/sign.cjs'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-sign-'));
  const file = (name: string, bytes: number[]) => { const f = path.join(dir, name); fs.writeFileSync(f, Buffer.from(bytes)); return f; };
  const macho = file('helper', [0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]); // 64-bit Mach-O, little-endian
  const fat = file('universal', [0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]);
  const png = file('icon.png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  const pak = file('locale.pak', [5, 0, 0, 0, 1, 0]);
  const bundle = path.join(dir, 'Claude Web Helper.app');
  fs.mkdirSync(bundle);

  it('signs code one by one and leaves resources to the bundle seal', () => {
    expect([macho, fat].map(sign.isMachO)).toEqual([true, true]);
    expect([png, pak].map(sign.isMachO)).toEqual([false, false]);
    expect([macho, fat, bundle].map(sign.notCode)).toEqual([false, false, false]);
    expect([png, pak].map(sign.notCode)).toEqual([true, true]);
  });

  it("hands osx-sign ONE ignore function (it drops an array), the release certificate or ad-hoc, and no timestamps", () => {
    const theirs = (f: string) => f.endsWith('.kext');
    const o = sign.signOptions({ ignore: theirs, optionsForFile: () => ({ entitlements: 'e.plist', hardenedRuntime: false }) }, { CW_MAC_SIGN_IDENTITY: 'A0E4', CW_MAC_SIGN_KEYCHAIN: '/k.keychain-db' });
    expect(typeof o.ignore).toBe('function');
    const ignore = o.ignore as (f: string) => boolean;
    expect([macho, png, path.join(dir, 'x.kext'), bundle].map(ignore)).toEqual([false, true, true, false]);
    expect(o.identity).toBe('A0E4');
    expect(o.keychain).toBe('/k.keychain-db');
    expect(o.optionsForFile(macho)).toEqual({ entitlements: 'e.plist', hardenedRuntime: false, timestamp: 'none' });
    expect(sign.signOptions({}, {}).identity).toBe('-');
    expect(sign.signOptions({}, {}).optionsForFile(macho)).toEqual({ timestamp: 'none' });
  });
});
