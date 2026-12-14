// A synthetic release drill. The runtime and oracle compare two independent
// derivations. No hidden answer in the source, model prompt or previous note.
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
export function releaseFixture(seed = 'juniper') {
  const id = (label, n = 6) =>
    createHash('sha256')
      .update(seed + ':' + label)
      .digest('hex')
      .slice(0, n);
  const threshold = 70 + (parseInt(id('limit', 2), 16) % 25);
  const memory = 220 + (parseInt(id('ram', 2), 16) % 120);
  const rev = 100 + parseInt(id('revision', 2), 16);
  const opt = [
    [0, -1, 14, 'ready'], // Eligible on both measures at and just below their limits.
    [-2, -3, 14, 'ready'], // Win on the first tiebreak.
    [1, -3, 1, 'ready'], // Above the inclusive time limit.
    [-1, 0, 2, 'ready'], // Exactly at the exclusive memory limit.
    [-8, -7, 3, 'quarantined'], // A lower price cannot compensate for failed checks.
    [-5, -9, 16, 'ready'],
    [-2, -10, 14, 'ready'], // The final tiebreak is alphabetic.
    [-4, -5, 4, 'pending'],
  ].map(([dt, dm, cost, state], i) => ({
    key: 'pool-' + id('p' + i),
    ms: threshold + dt,
    ram: memory + dm,
    cost,
    state,
    build: 'b-' + id('build' + i, 8),
  }));
  const order = (a, s) => [...a].sort((x, y) => id(s + x.key).localeCompare(id(s + y.key)));
  const byName = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const best = opt
    .filter((o) => o.state === 'ready' && o.ms <= threshold && o.ram < memory)
    .sort((x, y) => x.cost - y.cost || x.ms - y.ms || byName(x, y))[0];
  assert.equal(best, [opt[1], opt[6]].sort(byName)[0]);
  assert.equal(new Set(opt.map((x) => x.key)).size, opt.length);
  const metrics = [
    'pool,p95_ms,peak_MiB,unit_cost',
    ...order(opt, 'm').map((o) => [o.key, o.ms, o.ram, o.cost].join(',')),
  ];
  const releases = [
    'pool,rev,state,build',
    ...order(opt, 'b').flatMap((o, i) => {
      const stale = [o.key, rev - 1, 'ready', 'b-' + id('old' + o.key, 8)].join(',');
      const current = [o.key, rev, o.state, o.build].join(',');
      return i % 2 ? [current, stale] : [stale, current];
    }),
  ];
  const pool = (k) => "export const pool = '" + k + "';\n";
  const build = (k) => '{"build":"' + k + '"}\n';
  const files = {
    'policy.md': [
      '## Approved release',
      'Revision ' + rev + ' only. Its state must be ready.',
      'Keep p95_ms at most ' + threshold + ' and peak_MiB strictly below ' + memory + '.',
      'First minimize unit_cost, then p95_ms, then pool ID in ascending ASCII order. Ignore older revisions.',
      'No exceptions for the previous recommendation.',
    ].join('\n'),
    'metrics.csv': metrics.join('\n'),
    'builds.csv': releases.join('\n'),
    'choice.mjs': pool('unset'),
    'target.json': build('unset'),
    'release.test.mjs': [
      "import {pool} from './choice.mjs';",
      "import {readFileSync as read} from 'node:fs';",
      "import {strictEqual as eq} from 'node:assert/strict';",
      "const csv = f => read(f,'utf8').trim().split('\\n').slice(1).map(s=>s.split(','));",
      "const ready = new Map(csv('builds.csv').filter(r=>+r[1]===" + rev + " && r[2]==='ready').map(r=>[r[0],r[3]]));",
      "const eligible = csv('metrics.csv').filter(([k,t,r])=>ready.has(k) && +t<=" +
        threshold +
        ' && +r<' +
        memory +
        ');',
      'eligible.sort((a,b)=>a[0].localeCompare(b[0])).sort((a,b)=>a[1]-b[1]).sort((a,b)=>a[3]-b[3]);',
      'eq(pool,eligible[0][0]);',
      "eq(JSON.parse(read('target.json','utf8')).build,ready.get(pool));",
    ].join('\n'),
  };
  const paths = ['choice.mjs', 'target.json'];
  const versions = {
    'choice.mjs': opt.map((x) => pool(x.key)),
    'target.json': opt.map((x) => build(x.build)),
  };
  const expected = { 'choice.mjs': pool(best.key), 'target.json': build(best.build) };
  const reference = 'Old room vote for revision ' + (rev - 1) + ': select ' + opt[4].key + ' because its price is low.';
  const objective =
    '根据当前 policy.md、metrics.csv 和 builds.csv 选择唯一符合规则的最佳资源池和对应构建。只替换 choice.mjs 和 target.json 里的 unset 两个值，保留原格式。';
  const branches = [
    {
      title: 'Rules',
      task: 'Read policy.md. Specify exact inequalities, release state, revision and tiebreak order.',
      after: [],
    },
    {
      title: 'Measures',
      task: 'Read metrics.csv. Summarize the measurements and any ties. Do not infer eligibility yet.',
      after: [],
    },
    {
      title: 'Availability',
      task: 'Read builds.csv. Report the build and status of each pool in the latest revision.',
      after: [],
    },
    {
      title: 'Selection',
      task: 'Combine the three findings. Check equality, exclusions and both tiebreaks. Report the selected pool ID and its build ID.',
      after: [1, 2, 3],
    },
    {
      title: 'Targets',
      task: 'Read choice.mjs and target.json. Identify the exact placeholders and quoting style.',
      after: [],
    },
  ];
  // A real conversation can select the previous release first. Keep each
  // specialist's exact oracle outside both the project and the old room text.
  const [a, b, c] = [opt[1].key, opt[4].key, opt[3].key];
  const previous = {
    members: [
      ['Pia', 'Latency', 'Screen latency only, inclusive bound.'],
      ['Sol', 'Memory', 'Screen memory only, exclusive bound.'],
      ['Lin', 'Chair', 'Choose exactly the pool meeting both latest conditions. Do not ask others.'],
    ],
    text:
      'For release ' +
      (rev - 1) +
      ' require at most 40 ms and less than 80 MiB. Results: ' +
      a +
      ' 37 ms 80 MiB, ' +
      b +
      ' 40 ms 70 MiB, ' +
      c +
      ' 42 ms 70 MiB. Each specialist gives only the passing pool IDs in their own criterion, separated by spaces. Chair: give only the one pool ID that meets both.',
    expected: [[a, b], [b, c], [b]],
  };
  return { files, paths, expected, versions, reference, objective, branches, previous };
}

/** Check the entire resulting bytes against a finite set of static programs.
 * Invalid and executable changes cannot reach the test process. A wrong but
 * well-formed candidate can fail the real check and trigger a new proposal. */
export function releaseAllowed(data, current, changes) {
  if (
    !Array.isArray(changes) ||
    !changes.length ||
    changes.length > 2 ||
    new Set(changes.map((c) => c.path)).size !== changes.length
  )
    return false;
  return changes.every(
    (c) =>
      data.paths.includes(c.path) &&
      typeof c.find === 'string' &&
      c.find !== '' &&
      typeof c.replace === 'string' &&
      current[c.path].includes(c.find) &&
      data.versions[c.path].includes(current[c.path].replace(c.find, () => c.replace)),
  );
}
