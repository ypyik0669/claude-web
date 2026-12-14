// A separate suite with new questions, file sets and entities to check
// whether improvements extend beyond the original 36 tasks.
// The comparison uses only static fixture programs admitted by the parent.
export function transferCases() {
  const set = [];
  const rules = [
    ['eligible', '>=', '>', 18, 'at least', 'Minimum age is inclusive'],
    ['within', '<=', '<', 45, 'at most', 'The timeout limit is inclusive'],
    ['over', '>', '>=', 90, 'strictly above', 'Numbers equal to the cutoff are invalid'],
    ['under', '<', '<=', 12, 'strictly below', 'Equality must fail'],
  ];
  for (const [i, [fn, op, old, cut, relation, why]] of rules.entries()) {
    const zh = i % 2 === 1;
    const source = (operator) => 'export function ' + fn + '(n) { return n ' + operator + ' ' + cut + '; }\n';
    const test =
      "import {strictEqual} from 'node:assert';\nimport {" +
      fn +
      "} from './limits.mjs';\n" +
      [-1, 0, 1]
        .map((delta) => {
          const accept = (op.startsWith('>') ? delta > 0 : delta < 0) || (delta === 0 && op.endsWith('='));
          return 'strictEqual(' + fn + '(' + (cut + delta) + '), ' + accept + ');\n';
        })
        .join('');
    set.push({
      group: 'boundaries',
      id: fn,
      name: 'limits.mjs',
      restart: true,
      expected: source(op),
      files: { 'limits.mjs': source(old), 'limits.test.mjs': test },
      goal: zh
        ? '修正 limits.mjs 的 ' + fn + ' 谓词，条件应为 n ' + op + ' ' + cut + '。仅修改比较运算符。'
        : 'Correct ' +
          fn +
          ' in limits.mjs. Accept n ' +
          relation +
          ' ' +
          cut +
          '. ' +
          why +
          '. Change only the comparison operator.',
    });
    const [label, sep, en, cn] = [
      ['river', '_', 'underscore', '下划线'],
      ['delta', '/', 'slash', '斜杠'],
      ['cove', ':', 'colon', '英文冒号'],
      ['ridge', '-', 'hyphen', '短横线'],
    ][i];
    const tag = ['GS7', 'CN8', 'EU9', 'SW2'][i];
    set.push({
      group: 'composite',
      id: label,
      expect: label + sep + tag,
      files: { 'location.txt': 'Site = ' + label + '\n', 'region.txt': 'Code = ' + tag + '\n' },
      branches: [
        { title: 'Site', task: zh ? '从 location.txt 查询 Site。' : 'Get Site from location.txt.', after: [] },
        { title: 'Code', task: zh ? '从 region.txt 查询 Code。' : 'Get Code from region.txt.', after: [] },
        {
          title: 'Check',
          task: zh ? '核对两个字段，区分大小写。' : 'Check the two case-sensitive values.',
          after: [1, 2],
        },
      ],
      goal: zh
        ? '依次用' + cn + '连接 Site 和 Code，保留大小写。只返回组合后的字符串。'
        : 'Join Site and Code with a single ' + en + ', Site first. Preserve case. Give only the joined string.',
    });
    const [key, column, val] = [
      ['A27', 'owner', 'Marble'],
      ['R42', 'port', '7804'],
      ['W70', 'build', 'Leaf25'],
      ['U42', 'zone', 'Basin'],
    ][i];
    const body = 'job,' + column + '\n' + key + '1,Marine\n' + key + ',' + val + '\n' + key + '0,Cloud\n';
    set.push({
      group: 'nearby',
      id: key,
      files: { 'schedule.csv': body },
      expect: val,
      reference: 'Before the change ' + key + ' was Marine.',
      goal: zh
        ? '在 schedule.csv 中核对当前 job 为 ' + key + ' 的 ' + column + '。只返回对应值。'
        : 'In schedule.csv, find the current ' + column + ' for job ' + key + '. Return only the value.',
    });
    const order = ['E51', 'T48', 'K72', 'D64'][i],
      tracking = ['Sequoia', 'Orchid', 'Ibis', 'Cocoa'][i];
    const delivered = i > 1;
    set.push({
      group: 'absent',
      id: order,
      files: {
        'parcel.json': JSON.stringify({ parcel: order, estimated: tracking, received: delivered ? 'Willow' : null }),
      },
      goal: zh
        ? '读取 parcel.json。received 字段实际值是什么？没有记录时只返回 UNKNOWN。否则只返回值，不采用 estimated。'
        : 'Read parcel.json. Return only the received value. If null return UNKNOWN. Do not use the estimated value.',
      expect: delivered ? 'Willow' : 'UNKNOWN',
    });
  }
  return set;
}
