import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';
import { tr } from '../i18n/index.js';

// The permission gate and the engine still own every tool call. The hook can keep
// an existing foreground turn open, never start another one, wake a stopped
// conversation, or schedule work. No prompt, answer or tool result is retained.
const DAY = 24 * 60 * 60_000;
const BLOCKED = /[?？]\s*$|请(?:先|你|您)?(?:确认|提供|授权|选择|批准|登录|决定)|需要(?:你|您|授权|批准|用户|先登录)|等待(?:批准|授权|输入|确认|你|您)|无法继续|没有权限|权限不足|请勿继续|先停下|\b(?:blocked|awaiting|permission denied|need (?:your|you to)|requires? (?:approval|authorization|confirmation|login)|cannot (?:continue|proceed)|can['’]t (?:continue|proceed)|please (?:confirm|approve|select|provide|sign in))\b/i;
const PROMISE = /(?:接下来|下一步|我(?:现在|会|将|先|再|来|接着|继续)|还(?:需|要|有)).{0,36}(?:检查|继续|修复|处理|补|完成|修改|实现|验证|运行|测试|排查|更新)|\b(?:I(?:['’]ll| will| am going to)|next I|let me|I still need to) (?:now |also |next |first )?(?:continue|complete|finish|fix|test|check|work|run|verify|review|inspect|update|implement|look|try|investigate|start|edit|validate|add|build|refactor|compare|proceed|follow up|address)\b/i;

export class PersistentTurn {
  private until = 0;
  private promptId?: string;
  private checks = 0;
  private progressed = false;
  private cancelled = false;

  constructor(private mode: () => 'local' | 'hosted' | undefined, private now: () => number = Date.now) {}

  get hosted() {
    return !this.cancelled && this.now() < this.until && this.mode() === 'hosted';
  }

  begin(promptId?: string) {
    this.cancelled = false;
    this.promptId = promptId;
    this.until = this.now() + DAY;
    this.progressed = false;
    this.checks = 0;
  }

  cancel() { this.cancelled = true; }
  progress() { if (!this.cancelled) this.progressed = true; }

  private readonly submit: HookCallback = async (input, _, { signal }) => {
    if (input.hook_event_name !== 'UserPromptSubmit' || input.agent_id || signal.aborted || this.mode() !== 'local' ||
        this.cancelled || this.now() >= this.until) return {};
    this.promptId = input.prompt_id;
    return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: tr('仅本轮开启持续执行。完成用户明确要求的各项工作，利用工具验证结果，有证据表明需要改进时继续修正。简单问题直接回答。遇到缺少授权、需要用户选择或确实受阻时停下并说明，不要重复外部操作。') } };
  };

  readonly stop: HookCallback = async (input, _, { signal }) => {
    if (input.hook_event_name !== 'Stop' || input.agent_id || signal.aborted || this.cancelled ||
        !this.until || this.now() >= this.until || (this.promptId && input.prompt_id && this.promptId !== input.prompt_id)) return {};
    // The hosted model handles its own checks. Stop before auxiliary requests
    // (e.g. the next-prompt suggestion) so they don't get a second 24h clock.
    if (this.mode() !== 'local') { this.cancel(); return {}; }
    if (this.checks >= 3 || input.background_tasks?.length || input.session_crons?.length) return {};
    const tail = input.last_assistant_message?.trim().slice(-320) ?? '';
    if (BLOCKED.test(tail)) return {};
    const pending = PROMISE.test(tail);
    // A one-off check after tool work, or a promise with no action yet. A second
    // check requires BOTH actual new progress and a concrete unfinished step.
    if (!this.checks ? input.stop_hook_active || (!pending && !this.progressed) : !pending || !this.progressed) return {};
    this.checks++;
    this.progressed = false;
    return { decision: 'block', reason: tr('请核对本轮要求与已有证据。如果还有明确的未完成项，继续执行并验证。如果已经完成、需要用户决定或没有安全可行的下一步，请直接收尾。不要重复已成功的操作。') };
  };

  attach(hooks: Options['hooks']): Options['hooks'] {
    return {
      ...hooks,
      UserPromptSubmit: [...(hooks?.UserPromptSubmit ?? []), { hooks: [this.submit] }],
      Stop: [...(hooks?.Stop ?? []), { hooks: [this.stop] }],
    };
  }
}
