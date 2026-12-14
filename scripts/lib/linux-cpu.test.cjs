'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cpu100ns, linuxClock } = require('./linux-cpu.cjs');

test('reads partial seconds of process CPU without its children or assuming 100 Hz', () => {
  const line = '833 (Electron (GPU) ) thread) S 1 2 3 4 5 6 7 8 9 10 29 12 900 899 0';
  assert.equal(cpu100ns(line, 100), 4_100_000);
  assert.equal(cpu100ns(line, 250), 1_640_000);
  assert.equal(cpu100ns(line, 0), undefined);
  assert.equal(cpu100ns(line.slice(0, 20), 100), undefined);
  assert.equal(cpu100ns(line.replace('29', '-1'), 100), undefined);
});

test('samples a live Linux process and tolerates process exit', { skip: process.platform !== 'linux' }, () => {
  const sample = linuxClock();
  if (!sample) return; // minimal distributions can lack getconf
  const first = sample(process.pid);
  assert.ok(Number.isSafeInteger(first) && first >= 0);
  assert.ok(sample(process.pid) >= first);
  assert.equal(sample(-1), undefined);
});
