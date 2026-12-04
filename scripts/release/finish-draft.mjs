// The release workflow's last job (release.yml `finish`), on GitHub's side of the line: from the build jobs'
// artifacts, one latest-mac.yml listing BOTH architectures (each mac job writes its own and only one can be uploaded —
// a Mac whose architecture is missing falls back to a manual download), and the release notes = the English CHANGELOG
// section of the version.
//   node scripts/release/finish-draft.mjs <artifactsDir> <version>   → ./latest-mac.yml, ./notes.md
//   node scripts/release/finish-draft.mjs --label <file name>         → the label the release page shows for it
// A Mac app of 0.5.19 on replaces itself from its dmg; 0.5.18 and before take the zip, so a release that still has
// zips lists them too (0.5.19 only: the transition).
// Before 2026-11-17 this was done on the author's machine: three drafts (one per job) whose installers had to be
// downloaded and uploaded again over a slow line — two hours for 0.5.12. release.yml now creates the draft first.
import fs from 'node:fs';
import path from 'node:path';

/** `- url / sha512 / size` entries of electron-builder's update files, by url (the later file wins on a repeat). */
export function macFiles(ymls) {
  const by = new Map();
  for (const s of ymls) for (const m of s.matchAll(/- url: (\S+)\r?\n\s+sha512: (\S+)\r?\n\s+size: (\d+)/g)) by.set(m[1], { url: m[1], sha512: m[2], size: Number(m[3]) });
  return [...by.values()];
}

const ORDER = ['mac-x64.dmg', 'mac-arm64.dmg', 'mac-x64.zip', 'mac-arm64.zip'];

/** latest-mac.yml for `version` from the mac jobs' own: both dmgs or it fails; zips only if both are there. */
export function mergedMacYml(ymls, version, date = new Date().toISOString()) {
  const files = macFiles(ymls).filter((f) => f.url.includes(`-${version}-`) && ORDER.some((o) => f.url.endsWith(o)));
  const dmgs = files.filter((f) => f.url.endsWith('.dmg'));
  if (dmgs.length < 2) throw new Error(`latest-mac.yml: ${dmgs.length} dmg(s) for ${version} in ${ymls.length} file(s) — want both architectures`);
  const zips = files.filter((f) => f.url.endsWith('.zip'));
  const keep = zips.length >= 2 ? files : dmgs;
  keep.sort((a, b) => ORDER.findIndex((o) => a.url.endsWith(o)) - ORDER.findIndex((o) => b.url.endsWith(o)));
  return `version: ${version}\nfiles:\n${keep.map((f) => `  - url: ${f.url}\n    sha512: ${f.sha512}\n    size: ${f.size}\n`).join('')}path: ${keep[0].url}\nsha512: ${keep[0].sha512}\nreleaseDate: '${date}'\n`;
}

const NO_DOWNLOAD = 'no need to download（自动更新用，不用下载）';

/**
 * The name the release page shows for a file only the installed apps fetch (GitHub's asset label: it stands in for the
 * file name on the page; the download URL, which the apps use, keeps the name). Undefined: an installer, shown as is.
 */
export function assetLabel(name) {
  if (name === 'latest.yml') return `Auto-update file · Windows — ${NO_DOWNLOAD}`;
  if (name === 'latest-mac.yml') return `Auto-update file · macOS — ${NO_DOWNLOAD}`;
  if (name === 'latest-linux.yml') return `Auto-update file · Linux — ${NO_DOWNLOAD}`;
  if (/-win-x64\.exe\.blockmap$/.test(name)) return `Auto-update file · Windows, smaller updates — ${NO_DOWNLOAD}`;
  if (/-mac-(arm64|x64)\.zip$/.test(name)) return `Auto-update package · macOS — ${NO_DOWNLOAD}`;
  return undefined;
}

/** The English section of `version` in CHANGELOG.md. */
export function releaseNotes(log, version) {
  const at = log.indexOf(`## [${version}]`);
  if (at < 0) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const rest = log.slice(at).split('\n').slice(1);
  const end = rest.findIndex((l) => l.startsWith('## ['));
  return `${rest.slice(0, end < 0 ? undefined : end).join('\n').trim()}\n`;
}

if ((import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('finish-draft.mjs')) && process.argv[2] === '--label') {
  // node finish-draft.mjs --label <file name>   → its label, or nothing for an installer
  const l = assetLabel(process.argv[3] ?? '');
  if (l) process.stdout.write(l);
} else if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('finish-draft.mjs')) {
  const [dir, version] = process.argv.slice(2);
  if (!dir || !version) { console.error('usage: finish-draft.mjs <artifactsDir> <version>'); process.exit(2); }
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name === 'latest-mac.yml' ? [path.join(d, e.name)] : []));
  try {
    const yml = mergedMacYml(walk(dir).map((f) => fs.readFileSync(f, 'utf8')), version);
    fs.writeFileSync('latest-mac.yml', yml);
    fs.writeFileSync('notes.md', releaseNotes(fs.readFileSync('CHANGELOG.md', 'utf8'), version));
    console.log(yml);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
