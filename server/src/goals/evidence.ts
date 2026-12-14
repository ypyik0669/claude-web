import type { Goal } from '../protocol.js';

/** Legacy chat goals can attest to tool results, not to an independently
 * captured process exit. Only bind unambiguous test requirements. Never
 * turn a model's free text into a command for the host to run. */
export function missingEvidence(g: Goal): string | undefined {
  const commands = new Set<string>();
  for (const line of (g.objective + '\n' + g.spec).split('\n')) {
    const explicit =
      /\b(?:must|required|needs? to|verify|acceptance|tests? pass)\b|必须|务必|需要通过|验收|测试通过|确认通过|确保/i.test(
        line,
      );
    if (!explicit) continue;
    const matches = line.matchAll(
      /(?:^|[^a-z0-9_-])((?:npm|pnpm|yarn|bun) (?:run )?(?:test|typecheck|build)(?::[\w-]+)?|cargo test|go test(?: \.\/\.\.\.)?|node --test|(?:python3? -m )?pytest|make test|(?:npx )?vitest(?: run)?|jest)(?![\w:-])/gi,
    );
    for (const m of matches) commands.add(m[1]);
  }
  for (const cmd of commands) {
    let ok = false;
    for (const ev of g.evidence) {
      if (ev.kind === 'file') ok = false;
      if (ev.kind !== 'command' && ev.kind !== 'test') continue;
      if (ev.summary.trim() === cmd) ok = ev.ok === true;
      // An opaque shell step could have changed the sources since the test.
      else if (!commands.has(ev.summary.trim())) ok = false;
    }
    if (!ok) return cmd;
  }
}
