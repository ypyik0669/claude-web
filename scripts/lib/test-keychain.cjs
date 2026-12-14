// Only test and demo launchers use this. HOME alone doesn't isolate the macOS login keychain.
// The server handles synthetic keys in the fixture. Native CLI helpers spawn their own 'security'
// so also give their process tree a no-op command that cannot talk to the user's keychain.
const fs = require('node:fs');
const path = require('node:path');

function fixtureSecrets(env = process.env) {
  if (process.platform !== 'darwin') return {};
  const bin = path.join(__dirname, 'no-keychain');
  fs.accessSync(path.join(bin, 'security'), fs.constants.X_OK);
  const paths = (env.PATH || '').split(path.delimiter).filter(p => p && p !== bin);
  return { CW_TEST_SECRETS: '1', PATH: [bin, ...paths].join(path.delimiter) };
}

const testElectronFlags = process.platform === 'darwin' ? ['--use-mock-keychain', '--disable-backgrounding-occluded-windows'] : [];
module.exports = { fixtureSecrets, testElectronFlags };
