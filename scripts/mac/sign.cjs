// electron-builder `mac.sign` (electron-builder.yml): sign the whole .app inside out (@electron/osx-sign), so macOS
// sees one intact signature.
//
// Until 0.5.18 the app was not signed at all (`identity: null`): electron-builder renamed Electron.app and changed its
// Info.plist and resources, which broke the linker signature Electron ships with ("code has no resources but signature
// indicates they must be present"), so macOS called every downloaded copy "damaged" and only `xattr -cr` in a terminal
// got past it. Signed whole, a downloaded copy gets the ordinary prompt for an app from outside the App Store instead
// (Open Anyway under System Settings → Privacy & Security, or right-click → Open on macOS 14 and earlier).
//
// The identity: CW_MAC_SIGN_IDENTITY, the SHA-1 of a code-signing identity in the keychain CW_MAC_SIGN_KEYCHAIN
// (release.yml imports the MAC_SIGN_P12 secret, a self-signed certificate). Signed with the same certificate every time,
// the app's designated requirement is that certificate rather than the hash of one build, so macOS keeps what the user
// allowed it (files in Documents, screen recording…) across updates. Without one (a fork, a local build): ad-hoc.
const fs = require('node:fs');
const { signApp } = require('@electron/osx-sign');

// Mach-O and universal ("fat") headers, either byte order
const MACHO = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);

function isMachO(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(4);
    return fs.readSync(fd, b, 0, 4, 0) === 4 && MACHO.has(b.readUInt32BE(0));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Only code is signed one by one. osx-sign also signs every other "binary" file it finds (images, the opening films,
 * app.asar…), and codesign keeps such a signature in the file's extended attributes — which `xattr -cr`, a zip or a
 * copy without them drops, and the app reads as broken again. Left alone they are sealed by the bundle's CodeResources
 * like any resource, as Apple intends.
 */
function notCode(file) {
  if (/\.(app|framework)$/i.test(file)) return false;
  try {
    return fs.statSync(file).isFile() && !isMachO(file);
  } catch {
    return false;
  }
}

/** What osx-sign gets: electron-builder's options with our identity, the code-only filter and no timestamps. */
function signOptions(opts, env = process.env) {
  const identity = env.CW_MAC_SIGN_IDENTITY || '-';
  const theirs = typeof opts.ignore === 'function' ? opts.ignore : null;
  const perFile = opts.optionsForFile;
  return {
    ...opts,
    identity,
    keychain: env.CW_MAC_SIGN_KEYCHAIN || opts.keychain,
    // a self-signed or ad-hoc identity: nothing to check it against
    identityValidation: false,
    // ONE function: osx-sign 1.3 drops an array of them (validateOptsIgnore returns nothing for one) and then signs
    // everything — every locale.pak, image and film, each with its own trip to Apple's timestamp server
    ignore: (file) => (theirs ? !!theirs(file) : false) || notCode(file),
    // a secure timestamp only matters to Apple's notary service (and costs a round trip per file); osx-sign takes it
    // from the per-file options only
    optionsForFile: (file) => ({ ...((perFile && perFile(file)) || {}), timestamp: 'none' }),
  };
}

exports.default = async function sign(opts) {
  const o = signOptions(opts);
  console.log(`  • signing ${o.identity === '-' ? 'ad-hoc' : `with ${o.identity}`}`);
  await signApp(o);
};

exports.isMachO = isMachO;
exports.notCode = notCode;
exports.signOptions = signOptions;
