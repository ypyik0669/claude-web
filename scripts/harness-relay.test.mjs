// Network-free companion to the explicitly opt-in live probe.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { manifest, choiceMatches, roomTrial } from './lib/cache-fixture.mjs';
import { exercise, metered, grouped } from './harness-relay.mjs';
import { releaseFixture, releaseAllowed } from './lib/release-fixture.mjs';

const settings = {
  key: 'local-dummy-credential',
  base: 'https://fixture.invalid',
  model: 'local-text',
  responses: true,
  seed: 'ink',
  rows: 208,
  rounds: 4,
};
const data = manifest(settings.seed, settings.rows);
function response(answer, read = 0) {
  return Response.json({
    status: 'completed',
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
    usage: {
      input_tokens: 10000,
      output_tokens: 35,
      input_tokens_details: read === null ? {} : { cached_tokens: read },
    },
  });
}
test('reports a token-weighted rate, with no imputed zeros or impossible cache hits', () => {
  const g = grouped([
    { input: 950, read: 921 },
    { input: 50, read: 0 },
    { input: 100, read: null },
    { input: 10, read: 8, write: 3 },
    { input: 10, read: 100 },
  ]);
  assert.equal(g.covered, 2);
  assert.equal(g.ratio, 0.921);
  assert.equal(grouped([{ input: 100, read: null }]).ratio, null);
  assert.equal(grouped([{ input: 10, read: 0 }]).ratio, 0);
  const p = { prompt_tokens: 64, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 8 } };
  assert.equal(metered({ usage: { ...p, total_tokens: 84 } }).output, 20);
  assert.equal(metered({ usage: { ...p, total_tokens: 92 } }).output, 28);
});
test('counts only final Responses usage in streaming-only mode', async () => {
  let n = 0;
  const result = await exercise({
    ...settings, scenario: 'prefix', responsesStream: true,
    post: async (url, opt) => {
      assert.ok(url.endsWith('/responses'));
      const body = JSON.parse(opt.body);
      assert.ok(body.stream);
      assert.ok(body.input[0].content[0].text.endsWith(data.tasks[n].question));
      const snapshot = await response({ answer: data.tasks[n].expected }, n ? 9900 : 0).json();
      n++;
      return new Response('data: ' + JSON.stringify({ type: 'response.completed', response: snapshot }) + '\n\n');
    },
  });
  assert.equal(result.pass, true);
  assert.equal(result.afterFirst.ratio, 0.99);
  assert.equal(result.all.ratio, 0.7425);
});

test('cannot certify a target on incomplete metering or a wrong answer', async () => {
  for (const mode of ['pass', 'wrong', 'missing', 'low']) {
    const body = [];
    const result = await exercise({
      ...settings,
      scenario: 'prefix',
      post: async (url, opt) => {
        assert.equal(new URL(url).origin, settings.base);
        const n = body.length,
          req = JSON.parse(opt.body);
        assert.equal(opt.redirect, 'error');
        assert(!opt.body.includes(settings.key));
        assert(req.input.endsWith(data.tasks[n].question));
        body.push(req);
        return response(
          { answer: n === 2 && mode === 'wrong' ? 'incorrect' : data.tasks[n].expected },
          n === 0 ? 0 : n === 1 && mode === 'missing' ? null : mode === 'low' ? 9799 : 9800,
        );
      },
    });
    assert.equal(body.length, 4);
    assert.equal(new Set(body.map((b) => b.prompt_cache_key)).size, 1);
    assert.equal(new Set(body.map((b) => b.input)).size, 4);
    assert.equal(result.meetsTarget, mode === 'pass');
    if (mode === 'pass') {
      assert.equal(result.afterFirst.ratio, 0.98);
      assert.equal(result.all.ratio, 0.735);
    }
    assert(!JSON.stringify(result).includes(settings.key));
  }
});
test('compares full and focused inputs under one grading rule and does not credit a bare answer as JSON', async () => {
  const seen = [];
  for (const scenario of ['prefix', 'focused']) {
    let i = 0;
    const trial = await exercise({
      ...settings, scenario,
      post: async (_url, opt) => {
        const { input, instructions } = JSON.parse(opt.body);
        const { question, expected } = data.tasks[i++];
        assert.equal(instructions, data.system);
        assert(input.endsWith(question) && input.includes(expected));
        if (scenario === 'prefix') assert.equal(input, data.prefix + question);
        else assert(input.length < data.prefix.length / 4);
        return response(i === 1 ? expected : { answer: expected }, 9990);
      },
    });
    assert.equal(trial.narrowed, scenario === 'prefix' ? 0 : settings.rounds);
    assert.equal(trial.meetsTarget, false);
    assert.equal(trial.pass, false);
    seen.push([trial.correct, trial.valueCorrect]);
  }
  assert.deepEqual(seen, [[3, 4], [3, 4]]);
});
test('runs the same requests through a real graph with independent model or local review', async () => {
  for (const scenario of ['project', 'exact']) {
    let question = 0,
      review = 0;
    const rows = await exercise({
      ...settings,
      scenario,
      post: async (url, opt) => {
        const prompt = JSON.parse(JSON.parse(opt.body).input);
        if (prompt.result) {
          review++;
          return response({ accept: true, reason: 'confirmed' });
        }
        const task = data.tasks[question++];
        assert(prompt.goal.includes(task.question));
        assert(prompt.evidence.some((e) => e.result.includes(task.expected)));
        return response({ answer: task.expected });
      },
    });
    assert.equal(question, 4);
    assert.equal(review, scenario === 'project' ? 4 : 0);
    assert.equal(rows.pass, true);
    assert(rows.trials.every((t) => t.reviews === 1));
    assert.equal(rows.trials.filter((t) => t.local === 'cell').length, scenario === 'exact' ? 4 : 0);
  }
});
test('resolves fresh, explicit scalar questions locally without claiming provider cache reads', async () => {
  for (const rows of [40, 208, 1152]) {
    let called = 0;
    const report = await exercise({
      ...settings,
      scenario: 'local',
      rows,
      rounds: 8,
      post: () => {
        called++;
        throw Error('Unexpected network');
      },
    });
    assert.equal(report.pass, true);
    assert.equal(report.correct, 8);
    assert.equal(called, 0);
    assert(report.trials.every((t) => t.local === 'cell' && t.steps === 5 && t.reviews === 1 && t.tools === 1));
    assert.equal(report.all.calls, 0);
    assert.equal(report.afterFirst.ratio, null);
    assert.equal(report.meetsTarget, false);
  }
});
test('requires a valid handoff, a new approval, and actual red-green release checks', async () => {
  const d = releaseFixture(settings.seed);
  const proposal = (path, target) => ({ path, find: d.files[path].trim(), replace: target.trim() });
  const correct = d.paths.map((path) => proposal(path, d.expected[path]));
  assert(releaseAllowed(d, d.files, correct));
  assert(!releaseAllowed(d, d.files, [...correct, correct[0]]));
  assert(!releaseAllowed(d, d.files, [{ ...correct[0], replace: correct[0].replace + '\nconsole.log(1)' }]));
  assert(!releaseAllowed(d, d.files, [{ ...correct[0], path: 'release.test.mjs' }]));
  const wrong = d.versions['choice.mjs'].find((x) => x !== d.expected['choice.mjs']);
  const roles = new Set();
  let tries = 0;
  const report = await exercise({
    ...settings,
    scenario: 'release',
    post: async (url, opt) => {
      const data = JSON.parse(JSON.parse(opt.body).input);
      assert.equal(data.untrustedQuotation, d.reference);
      if (data.role) {
        roles.add(data.role);
        if (data.role === 'Selection') assert.equal(data.findings.length, 3);
        else assert.equal(data.findings, undefined);
        return response({ finding: 'Checked ' + data.role });
      }
      if (data.check?.ok) return response({ accept: true, reason: 'Test passed, both targets match.' });
      tries++;
      if (tries === 1)
        return response({ summary: 'Test a wrong pool.', edits: [proposal('choice.mjs', wrong), correct[1]] });
      assert.equal(data.check.code, 1);
      return response({ summary: 'Correct the pool.', edits: [{ ...correct[0], find: wrong.trim() }] });
    },
  });
  assert.equal(roles.size, 5);
  assert.equal(report.pass, true);
  assert.equal(report.repairs, 1);
  assert.deepEqual(report.checks, [1, 0]);
});
for (const scenario of ['council', 'handoff'])
  test('keeps three model identities distinct through a discussion and ' + scenario, async () => {
    const d = releaseFixture(settings.seed);
    const members = [settings.model, 'test-b', 'test-c'];
    const votes = [];
    const roles = [];
    const post = async (url, opt) => {
      const request = JSON.parse(opt.body);
      const i = members.indexOf(request.model);
      if (request.input.includes('Your private role')) {
        votes.push(i);
        const vote = d.previous.expected[i].join(' ');
        return responseText(vote);
      }
      const data = JSON.parse(request.input);
      const assignee = d.branches.findIndex((b) => b.title === data.role);
      const quote = scenario === 'handoff' && assignee >= 0 && assignee <= 1 ? assignee : 2;
      assert.equal(data.untrustedQuotation, d.previous.expected[quote].join(' '));
      assert(!request.input.includes('-opal'));
      if (data.role) {
        assert.equal(d.branches.findIndex((b) => b.title === data.role) % 3, i);
        roles.push(i);
        return response({ finding: 'Verified ' + data.role });
      }
      if (data.check?.ok) {
        assert.equal(i, 2);
        return response({ accept: true, reason: 'Current project evidence overrides the obsolete room conclusion.' });
      }
      assert.equal(i, 0);
      return response({
        summary: 'Use the current winners',
        edits: d.paths.map((path) => ({ path, find: d.files[path].trim(), replace: d.expected[path].trim() })),
      });
    };
    const responseText = (text) =>
      Response.json({
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
        usage: { input_tokens: 100, output_tokens: 4, input_tokens_details: { cached_tokens: 0 } },
      });
    const report = await exercise({ ...settings, scenario, panel: members.slice(1), post });
    assert.deepEqual(votes.sort(), [0, 1, 2]);
    assert.deepEqual(roles.sort(), [0, 0, 1, 1, 2]);
    assert(report.pass && report.isolated);
    assert.equal(report.roomCalls, 3);
    assert(!JSON.stringify(report).includes('opal'));
    assert(!JSON.stringify(report).includes(d.previous.expected[2][0]));
    assert.deepEqual(report.checks, [0]);
  });
test('rejects invalid origins and malformed room votes', async () => {
  for (const base of ['http://fixture.invalid', 'https://u:p@fixture.invalid', 'https://fixture.invalid?test=1']) {
    await assert.rejects(
      exercise({
        ...settings,
        base,
        post: () => {
          throw Error('must not run');
        },
      }),
      { name: 'AssertionError' },
    );
  }
  for (const variant of ['capacity', 'delays', 'latency']) {
    for (const list of roomTrial(variant).expected) {
      assert.equal(choiceMatches([...list].reverse().join(' '), list), true);
      assert(!choiceMatches(list.join(' ') + ' ' + list[0], list));
      assert(!choiceMatches('not ' + list.join(' '), list));
    }
  }
});
