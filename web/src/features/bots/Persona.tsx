import { useEffect, useState } from 'react';
import type { Bot, BotStatus } from '@shared';
import { tr } from '@/i18n';
import { displayModelId } from '@/features/models/presentation';
import { useStore } from '@/store';
import { Select } from '@/ui/Select';
import { imeComposing } from '@/ui/ime';
import { updateBot } from './state';

export const VOICES = [
  { label: tr('探索者'), text: tr('你对新线索有强烈的好奇心。先说一个出人意料的观察，再给出两种可能的解释。把已知事实和猜测分开，缺证据时说明怎么查。') },
  { label: tr('质疑者'), text: tr('你说话简短，喜欢用具体反例检验结论。先复述对方最有力的一点，再指出可能推翻它的证据。发现问题时也要给出替代方案。') },
  { label: tr('实干派'), text: tr('你喜欢把大事拆成今天能做的小事。用具体动词开头，写清谁来做、第一步和验收办法。主动说出成本和风险。') },
  { label: tr('主持人'), text: tr('你擅长倾听和分工，语气平和，结论明确。邀请不同的人补足盲区，保留有依据的不同意见，最后给出一个可执行的决定。') },
];

export function PersonaChoices({ value, onPick }: { value: string; onPick: (s: string) => void }) {
  return <div className="bot-voices" role="group" aria-label={tr('性格示例')}>{VOICES.map((v) => (
    <button type="button" key={v.label} title={v.text} aria-pressed={v.text === value} onClick={() => onPick(v.text === value ? '' : v.text)}>{v.label}</button>
  ))}</div>;
}

function identity(bot: BotStatus) {
  return { role: bot.charter.role, persona: bot.persona ?? '', providerId: bot.providerId ?? '', model: bot.model ?? '' };
}
type Identity = ReturnType<typeof identity>;

/** A member is shared across rooms, DMs and routines. Preview the whole edit before writing it once. */
export function BotIdentity({ bot, onClose, onWorking }: { bot: BotStatus; onClose?: () => void; onWorking?: (busy: boolean) => void }) {
  const providers = useStore((s) => s.providers);
  const fallback = useStore((s) => s.settings['bots.defaultProvider'] || s.settings.defaultProviderId);
  useEffect(() => { if (!useStore.getState().providers.length) void useStore.getState().loadProviders().catch(() => {}); }, []);
  const [edit, setEdit] = useState<{ base: Identity; values: Identity }>();
  const [working, setWorking] = useState(false);
  const current = identity(bot);
  const base = edit?.base ?? current;
  const values = edit?.values ?? current;
  const { role, persona, providerId, model } = values;
  const change = (delta: Partial<Identity>) => {
    const next = { ...values, ...delta };
    setEdit((Object.keys(base) as (keyof Identity)[]).some((key) => next[key] !== base[key]) ? { base, values: next } : undefined);
  };
  const provider = providers.find((p) => p.id === (providerId || fallback));
  const models = [...new Set([...(provider?.models ?? []), ...(model ? [model] : [])])];
  const sources = providers.map((p) => ({ value: p.id, label: p.name }));
  if (providerId && !sources.some((s) => s.value === providerId)) sources.push({ label: providerId, value: providerId });
  const conflict = (Object.keys(base) as (keyof Identity)[]).some((key) => current[key] !== base[key]);
  const close = () => { setEdit(undefined); onClose?.(); };
  const apply = async () => {
    if (!edit || working || conflict) return;
    const patch: Partial<Bot> = {};
    if (role !== base.role) patch.charter = { ...bot.charter, role };
    if (persona !== base.persona) patch.persona = persona.trim();
    if (providerId !== base.providerId) patch.providerId = providerId;
    if (model !== base.model) patch.model = model.trim();
    setWorking(true); onWorking?.(true);
    if (await updateBot(bot.id, patch)) close();
    setWorking(false); onWorking?.(false);
  };

  return <fieldset className="bd-form team-identity" tabIndex={-1} disabled={working} aria-label={tr('编辑{name}的性格和模型', { name: bot.name })}
    onKeyDown={(e) => {
      if (imeComposing(e.nativeEvent)) { e.stopPropagation(); return; }
      if (e.key === 'Escape' && !e.defaultPrevented && (onClose || edit)) {
        e.preventDefault(); e.stopPropagation();
        if (!working) close();
      }
    }}>
    <label><span>{tr('职责')}</span>
      <textarea className="field" rows={2} aria-label={tr('职责')} value={role} placeholder={tr('它负责什么，怎样算做完')} onChange={(e) => change({ role: e.target.value })} />
    </label>
    <label><span>{tr('性格与说话方式')}</span>
      <textarea className="field bot-voice" maxLength={1600} rows={4} aria-label={tr('性格与说话方式')} value={persona}
        placeholder={tr('例如，喜欢找反例，表达直接但不刻薄')} onChange={(e) => change({ persona: e.target.value })} />
    </label>
    <PersonaChoices value={persona} onPick={(text) => change({ persona: text || (base.persona === persona ? '' : base.persona) })} />
    <label><span>{tr('模型来源')}</span>
      <Select value={providerId} label={tr('模型来源')} options={[{ value: '', label: tr('跟随 Bot 默认设置') }, ...sources]}
        onValueChange={(v) => change({ providerId: String(v), model: v === providerId ? model : v === base.providerId ? base.model : '' })} />
    </label>
    <label><span>{tr('模型')}</span>
      {models.length && provider?.models?.length
        ? <Select value={model} label={tr('模型')} options={[{ value: '', label: tr('使用默认模型') }, ...models.map((m) => ({ value: m, label: provider.modelNames?.[m] ?? displayModelId(m) }))]} onValueChange={(v) => change({ model: String(v) })} />
        : <input className="field" aria-label={tr('模型')} value={model} placeholder={tr('留空使用默认模型')} onChange={(e) => change({ model: e.target.value })} />}
    </label>
    {(onClose || edit) && <>
      <div className="bd-note">{tr('应用后会影响这位成员在所有群聊、例行任务和新启动的私聊中的表现。')}</div>
      {conflict && !working && <div className="team-error" role="alert">{tr('成员资料已在别处更新。请取消后重新编辑。')}</div>}
      <div className="team-edit-actions">
        <span className="grow" />
        <button type="button" className="btn ghost" data-act="cancel-identity" onClick={close}>{tr('取消')}</button>
        <button type="button" className="btn primary" data-act="apply-identity" disabled={!edit || conflict} onClick={() => void apply()}>
          <span>{tr('应用到 {name}', { name: bot.name })}</span>
        </button>
      </div>
    </>}
  </fieldset>;
}
