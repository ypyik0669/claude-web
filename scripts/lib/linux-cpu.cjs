'use strict';

// procps' "time" rounds to whole seconds. In a 14 s performance sample
// that hides smaller CPU costs or moves them between neighboring windows.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

function cpu100ns(stat, hz) {
  // The comm field is parenthesized but may itself contain spaces or ')'.
  // Fields 14 and 15 count this task's user and system time. Do not add
  // cutime/cstime: the process sampler already accounts for children.
  const end = stat.lastIndexOf(')');
  if (end < 0 || !Number.isSafeInteger(hz) || hz <= 0) return undefined;
  const fields = stat.slice(end + 1).trim().split(/\s+/, 13);
  const user = Number(fields[11]), system = Number(fields[12]);
  if (![user, system].every(n => Number.isSafeInteger(n) && n >= 0)) return undefined;
  return Math.round((user + system) * 1e7 / hz);
}

function linuxClock() {
  let hz;
  try {
    hz = Number(execFileSync('getconf', ['CLK_TCK'], {
      encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim());
  } catch { return; }
  if (!(Number.isSafeInteger(hz) && hz > 0)) return;
  return pid => {
    try { return cpu100ns(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'), hz); }
    catch { return; } // exited between ps and this read, or procfs unavailable
  };
}

module.exports = { linuxClock, cpu100ns };
