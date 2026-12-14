import type { BotRoomMessage, HostBranch } from '@shared';
import { tr } from '@/i18n';

/** Transfer only the explicitly selected public round, never the roster,
 * private notes, model settings, grant state, IDs or earlier turns. Reply
 * text stays in an untrusted, individually removable evidence field. */
export function reviewRound(messages: readonly BotRoomMessage[], summary: BotRoomMessage): HostBranch[] | undefined {
  if (summary.kind !== 'summary' || summary.repeatOf) return;
  const index = messages.findIndex((m) => m.id === summary.id);
  if (index < 0) return;
  const prior = messages.slice(0, index).filter((m) => m.round === summary.round);
  if (!prior.some((m) => m.kind === 'user') || prior.some((m) => m.kind === 'error' || m.kind === 'notice')) return;
  const lines = prior.filter((m) => m.kind === 'reply' && !m.repeatOf && m.text.trim());
  if (lines.length < 2 || lines.length > 5) return;
  const roles: HostBranch[] = lines.map((m, i) => ({
    title: tr('核对 {n} · {name}', {
      n: i + 1,
      name: Array.from((m.name || tr('成员')).replace(/\s+/g, ' ').trim())
        .slice(0, 24)
        .join(''),
    }),
    task: tr('独立核对引用中的事实和假设，找出项目中支持和反驳它们的证据。保留无法确认的部分。'),
    after: [],
    quotation: m.text,
  }));
  roles.push({
    title: tr('交叉核对'),
    task: tr('将各自的发现与主持人总结逐项比对，指出冲突和仍需验证的事项。以项目现状为准。'),
    after: roles.map((_, i) => i + 1),
  });
  return roles;
}
