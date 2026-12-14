import type { ToolUseBlock } from '@/model/conversation';
import { groupSteps, type StepGroup } from '@/model/turn';
import { commandPreview } from './step-command';
import { stepState, type StepState } from './step-view';

// A cat of one literal file reads differently from the test command next to it, even if
// Codex transported both as Bash. Keep protocol names and the usage ledger untouched.
export const shellRead = (t: ToolUseBlock) => (t.name === 'Bash' || t.name === 'PowerShell') &&
  typeof t.input.command === 'string' && commandPreview(t.input.command).kind === 'read';
const stepKey = (t: ToolUseBlock) => shellRead(t) ? 'shell-read' : t.name;

export function activityPlan(tools: readonly ToolUseBlock[], waiting: ReadonlySet<string>) {
  let active = 0, pending = 0, failed = 0, blocked = 0, stopped = 0;
  for (const t of tools) {
    switch (stepState(t, waiting)) {
      case 'waiting': blocked++; break;
      case 'active': active++; break;
      case 'pending': pending++; break;
      case 'failed': failed++; break;
      case 'stopped': stopped++; break;
    }
  }
  const state: StepState = blocked ? 'waiting' : failed ? 'failed' : active ? 'active' : pending ? 'pending' : stopped ? 'stopped' : 'done';
  const busy = active + pending + blocked;
  return { state, done: tools.length - busy, active, failed, busy };
}

type ActivityRow = StepGroup<ToolUseBlock> | { key: string; hidden: number; first: boolean };

/** Keep the latest four calls and any earlier calls that still need attention. Collapse
 * stretches of successes on either side of a problem without losing the order of events. */
export function activityRows(tools: ToolUseBlock[], waiting: ReadonlySet<string>, compact: boolean, opened: Record<string, boolean>): ActivityRow[] {
  if (!compact) return groupSteps(tools, waiting, stepKey);
  const rows: ActivityRow[] = [];
  // The compact view always renders its visible rows individually. Avoid parsing
  // their shell commands just to split groups apart again on every streamed delta.
  const visible = (t: ToolUseBlock) => rows.push({ key: t.id, steps: [t] });
  const quiet = (t: ToolUseBlock) => stepState(t, waiting) === 'done' && !t.children.length && !waiting.has(t.id) && !opened[t.id];
  const end = tools.length - 4;
  for (let i = 0; i < tools.length;) {
    if (i >= end || !quiet(tools[i])) { visible(tools[i++]); continue; }
    const start = i++;
    while (i < end && quiet(tools[i])) i++;
    if (i - start < 2) { visible(tools[start]); continue; }
    rows.push({ key: 'earlier:' + tools[start].id, hidden: i - start, first: start === 0 });
  }
  return rows;
}
