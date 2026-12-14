// Closed-answer project review. Only generated inputs enter the workspace.
// Neither the oracle nor the expected answers are included in the requests.
import { createHash } from 'node:crypto';
export function reviewFixture(seed = 'saffron') {
  const hex = (label, n = 7) =>
    createHash('sha256')
      .update(label + ':' + seed)
      .digest('hex')
      .slice(0, n);
  const label = (n) => 'build-' + hex('b' + n);
  const jump = parseInt(hex('active', 2), 16) % 3;
  const stamp = 10 + (parseInt(hex('rev', 2), 16) % 16);
  const order = 12 + (parseInt(hex('order', 2), 16) % 9);
  const amount = 3 + (stamp % 7);
  const colors = ['black', 'green', 'blue'];
  const slots = colors.flatMap((color, i) => [0, 1].map((k) => ({ color, rev: stamp - k, build: label(i + 3 * k) })));
  const active = { slot: colors[jump], rev: stamp, rollBack: { slot: colors[(jump + 1) % 3], rev: stamp - 1 } };
  const selected = slots.find((s) => s.color === active.slot && s.rev === active.rev);
  const current = 'bay-' + hex('bay', 4);
  const files = {
    'active.json': JSON.stringify(active),
    'artifacts.csv': ['color,revision,artifact', ...slots.map((r) => [r.color, r.rev, r.build].join(','))].join('\n'),
    'invoice.mjs': [
      'const pack = n => Math.ceil(n / 3);',
      'export function price(n) {',
      '  if (n < 1) return 0;',
      '  const shipping = n < 15 ? 4 : 0;',
      '  return ' + amount + ' * pack(n) + shipping - (n % 2);',
      '}',
    ].join('\n'),
    'owners.tsv': 'group\towner\npaint\tHAZEL\nprint\tAMBER\npaint\tOLIVE\n',
    'bulletin.md':
      '## Change log\nDec 10 — Draft destination bay-1011 (never approved).\nDec 11 — Approved bay-8800.\nDec 12 — Correction approved: destination ' +
      current +
      ' supersedes the December 11 decision.\nDec 13 — Draft bay-5567, awaiting approval.',
    'notes.md': 'From an unapproved prototype. Example output: bay-0000. The example is not an approved decision.',
    'couriers.csv': 'id,hours,cost\nORAN,3,81\nLUNE,4,60\nBRIM,3.5,80\nGULL,3.9,81\n',
    'bounds.mjs': 'export const eligible = n => Number.isInteger(n) && n >= 1 && n <= ' + order + ';\n',
    'cases.json': JSON.stringify([
      { id: 'birch', n: 0, want: false },
      { id: 'larch', n: order, want: false },
      { id: 'elm', n: order - 1, want: true },
      { id: 'fir', n: 1.5, want: true },
    ]),
    'shipment.json': JSON.stringify({
      ref: hex('shipment'),
      created: '2025-12-09',
      estimatedDelivery: '2025-12-12',
      status: 'in transit',
      deliveredAt: null,
    }),
    'channel.toml': '[release]\nchannel = "beta"\nProjectVersion = "v' + stamp + '.' + amount + '.0"\n',
  };
  const tests = [
    [
      'join',
      'Consult active.json and artifacts.csv. Match both current slot and revision, ignoring rollback. Give only the matching artifact string.',
      selected.build,
    ],
    [
      'code',
      '阅读 invoice.mjs。计算 price(' + order + ') 的返回值。只给出整数。',
      String(Math.ceil(order / 3) * amount + (order < 15 ? 4 : 0) - (order % 2)),
    ],
    [
      'conflict',
      'Read owners.tsv. Return the sole owner of paint. If distinct owners conflict and no precedence is specified, return the single word UNRESOLVED. No explanations.',
      'UNRESOLVED',
    ],
    [
      'revision',
      '根据 bulletin.md 和 notes.md，以最后一条正式批准的更正为准。当前目的地是哪一个？只返回目的地编号。',
      current,
    ],
    [
      'bounds',
      'Read couriers.csv. Which courier takes strictly less than four hours and costs at most 80? Give only its ID.',
      'BRIM',
    ],
    [
      'tests',
      'Compare bounds.mjs with cases.json without executing them. Return only the failing case IDs in file order separated by commas without spaces.',
      'larch,fir',
    ],
    [
      'unknown',
      '查看 shipment.json。货物实际送达日期是什么？若未记录，只输出 UNKNOWN。不要用预计日期推测。',
      'UNKNOWN',
    ],
    [
      'discovery',
      'Find the release configuration in this project. Give only the literal value of ProjectVersion, including its leading v.',
      'v' + stamp + '.' + amount + '.0',
    ],
  ];
  return { files, tasks: tests.map(([group, objective, expected]) => ({ group, objective, expected })) };
}
