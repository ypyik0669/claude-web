import { useEffect, useRef, useState } from 'react';
import type { Provider, ProviderType } from '@shared';
import { ws } from '@/ws/client';
import { useStore } from '@/store';
import { clsx } from '@/util';
import { Icon } from '@/ui/icons';
import { imeComposing } from '@/ui/ime';
import { PRESETS, anthropicBase, cleanBase, explainProbe, quickPlan, relayName, relayPaste, uniqueName, type ProbeLike, type QuickFormat, type QuickPlan } from './quick';
import { Segmented } from '@/ui/Segmented';
import { tr } from '@/i18n';

/** A model list as the probe returned it: the ids and the display names it gave. */
type Listed = { responsesOnly?: boolean; responsesStream?: boolean; models: string[]; modelNames?: Record<string, string>; modelEfforts?: Provider['modelEfforts']; modelContext?: Provider['modelContext'] };
interface Probe extends ProbeLike { models: string[]; modelNames?: Record<string, string>; modelEfforts?: Provider['modelEfforts']; modelContext?: Provider['modelContext']; chat?: { ok: boolean; model: string; error?: string; switched?: boolean } }
type Phase = 'idle' | 'list' | 'chat' | 'save';

const FORMATS: { v: QuickFormat; l: string; t: string }[] = [
  { v: 'auto', l: tr('自动'), t: tr('读到 Claude 模型就用 Claude 格式，否则 OpenAI 格式') },
  { v: 'anthropic', l: tr('Claude 格式'), t: tr('Anthropic Messages 接口（/v1/messages）') },
  { v: 'openai', l: tr('OpenAI 格式'), t: tr('自动测试 Chat Completions 和 GPT 的 Responses 接口') },
  { v: 'responses', l: tr('Responses'), t: tr('只测试并使用 /v1/responses，适合 Codex 中转') },
];

function probe(provider: Partial<Provider>, listOnly: boolean): Promise<Probe> {
  return ws.request<Probe>({ kind: 'providers.probe', provider, listOnly });
}

/**
 * 接一个模型 (quick connect): where the key is from · (a relay's address) · the key · 连接. The endpoint's model list
 * picks the format and the default model (quick.ts), then one short real message proves it works, and the profile is
 * saved — the default for new conversations when `makeDefault`. Used by the first-run wizard, the 「接一个模型」
 * dialog (a send with nothing to send it with, a conversation on a Claude account that is not logged in) and settings.
 */
export function QuickConnect({ onDone, onCancel, makeDefault, autoFocus = true, preset: startPreset, onGoogleLogin }: { onCancel?: () => void; onGoogleLogin?: (client: 'agy' | 'pi') => void; onDone: (p: Provider) => void; makeDefault: boolean; autoFocus?: boolean; /** start on this PRESETS id (添加来源 picked it already) */ preset?: string }) {
  const [presetId, setPresetId] = useState(startPreset ?? 'relay');
  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0];
  const relay = preset.type === 'auto';
  const [base, setBase] = useState('');
  const [key, setKey] = useState('');
  const [fmt, setFmt] = useState<QuickFormat>('auto');
  const [phase, setPhase] = useState<Phase>('idle');
  const [plan, setPlan] = useState<QuickPlan | null>(null);
  const [err, setErr] = useState<{ text: string; raw?: string } | null>(null);
  // a failed chat check: the list worked, so 仍然保存 can keep the profile (the model can be changed later)
  const [fallback, setFallback] = useState<{ plan: QuickPlan; list: Listed; runtime?: 'claude' } | null>(null);
  const [started, setStarted] = useState(0);
  const [, tick] = useState(0);
  const busy = phase !== 'idle';
  // A dismissed probe must not continue into another endpoint check or write credentials.
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { if (autoFocus) setTimeout(() => first.current?.focus({ preventScroll: true }), 0); }, [autoFocus, presetId]);
  useEffect(() => {
    if (phase !== 'chat') return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  // "Save anyway" belongs to the exact endpoint, format and key just tested.
  const invalidate = () => { setErr(null); setFallback(null); setPlan(null); };
  const pick = (id: string) => { if (busy || id === presetId) return; setPresetId(id); setKey(''); invalidate(); };

  const pasteBase = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pair = relayPaste(e.clipboardData.getData('text/plain'));
    if (!pair) return;
    e.preventDefault();
    invalidate();
    if (pair === 'separate' || key.trim()) {
      setErr({ text: tr('请把地址和 API Key 分开粘贴。已有的 Key 不会被覆盖。') });
      return;
    }
    setBase(pair.base);
    setKey(pair.key);
  };

  const save = async (p: QuickPlan, { responsesOnly, responsesStream, models, modelNames, modelEfforts, modelContext }: Listed, runtime?: 'claude') => {
    if (!mounted.current) return;
    setPhase('save');
    const st = useStore.getState();
    const name = uniqueName(relay ? relayName(base) : preset.name, st.providers.map((x) => x.name));
    const draft: Partial<Provider> = { name, type: p.type as ProviderType, baseUrl: p.baseUrl, apiKey: key.trim(), models, ...(modelNames ? { modelNames } : {}), ...(modelEfforts ? { modelEfforts } : {}), ...(modelContext ? { modelContext } : {}), ...(models.length ? { modelsAt: Date.now() } : {}) };
    if (responsesOnly || p.responsesOnly) Object.assign(draft, { responsesOnly: true, cacheShim: true, responsesApi: true });
    if (responsesStream) draft.responsesStream = true;
    if (p.defaultModel) draft.defaultModel = p.defaultModel;
    if (p.modelMap) draft.modelMap = p.modelMap;
    if (runtime) draft.runtime = runtime;
    const saved = await ws.request<Provider>({ kind: 'providers.upsert', provider: draft });
    if (makeDefault) await st.setSetting('defaultProviderId', saved.id);
    await st.loadProviders();
    st.toast(tr('已接好「{name}」{v}{v2}', { name: saved.name, v: (p.defaultModel ? ` · ${p.defaultModel}` : '') + (draft.responsesOnly ? ` · ${tr('Responses')}` : ''), v2: makeDefault ? tr('，新对话默认用它') : '' }), true);
    onDone(saved);
  };

  const connect = async () => {
    if (busy) return;
    setErr(null);
    setFallback(null);
    const k = key.trim();
    const b = relay ? cleanBase(base) : preset.baseUrl ?? '';
    if (relay && !b) { setErr({ text: tr('先填中转站的地址。') }); return; }
    if (!k) { setErr({ text: tr('先粘贴 API Key。') }); return; }
    try {
      setPhase('list');
      let used: QuickFormat = fmt;
      const listType: ProviderType = relay ? (fmt === 'anthropic' ? 'anthropic' : 'openai') : (preset.type as ProviderType);
      let list = await probe({ type: listType, baseUrl: listType === 'anthropic' ? anthropicBase(b) : b, apiKey: k }, true);
      if (!mounted.current) return;
      // a relay that only speaks Claude format may refuse a Bearer-only model list: ask again the Anthropic way
      if (!list.ok && relay && fmt === 'auto') {
        const again = await probe({ type: 'anthropic', baseUrl: anthropicBase(b), apiKey: k }, true);
        if (!mounted.current) return;
        if (again.ok) { list = again; used = 'anthropic'; }
      }
      if (!list.ok || !list.models.length) { setErr({ text: explainProbe(list, 'list'), raw: list.error }); return; }
      const p = quickPlan(preset, used, b, list.models);
      setPlan(p);
      // no chat check for Gemini (the probe has none either): the key already listed the models
      if (p.type !== 'anthropic' && p.type !== 'openai') { await save(p, list); return; }
      setPhase('chat');
      setStarted(Date.now());
      const r = await probe({ type: p.type, baseUrl: p.baseUrl, apiKey: k, defaultModel: p.defaultModel, modelMap: p.modelMap, responsesOnly: p.responsesOnly }, false);
      if (!mounted.current) return;
      const runtime = r.chat?.switched ? 'claude' as const : undefined;
      if (!r.ok) { setErr({ text: explainProbe(r, 'chat'), raw: r.error ?? r.responses?.error ?? r.chat?.error }); setFallback({ plan: p, list, runtime }); return; }
      await save(p, r.models.length ? r : { ...list, responsesOnly: r.responsesOnly, responsesStream: r.responsesStream }, runtime);
    } catch (e: any) {
      setErr({ text: e?.message ?? String(e) });
    } finally {
      setPhase('idle');
    }
  };

  const forceSave = async () => {
    if (!fallback || busy) return;
    try { await save(fallback.plan, fallback.list, fallback.runtime); } catch (e: any) { setErr({ text: e?.message ?? String(e) }); } finally { setPhase('idle'); }
  };

  const secs = started ? Math.max(0, Math.round((Date.now() - started) / 1000)) : 0;
  const status = phase === 'list' ? tr('正在读取模型列表…')
    : phase === 'chat' ? tr('正在发一条很短的消息测试 {defaultModel}{v}… {secs} 秒', { defaultModel: plan?.defaultModel ?? '', v: plan?.type === 'anthropic' ? tr('（Claude 格式要启动一次 Claude Code，约 10–40 秒）') : '', secs })
    : phase === 'save' ? tr('正在保存…') : '';
  const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter' && !imeComposing(e.nativeEvent)) { e.preventDefault(); void connect(); } };

  return (
    <div className="qc" data-preset={preset.id}>
      <div className="qc-presets" role="radiogroup" aria-label={tr('API Key 从哪来')}>
        {PRESETS.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={p.id === preset.id} className={clsx('qc-preset', p.id === preset.id && 'on')} disabled={busy && p.id !== preset.id} onClick={() => pick(p.id)}>{p.name}</button>
        ))}
      </div>
      {relay && (
        <label className="qc-f">
          <span className="qc-l">{tr('接口地址')}</span>
          <input ref={first} className="field" data-qc="base" onPaste={pasteBase} value={base} disabled={busy} onChange={(e) => { invalidate(); setBase(e.target.value); }} onKeyDown={enter} placeholder={tr('中转站给的地址，如 https://api.example.com')} spellCheck={false} autoComplete="off" />
        </label>
      )}
      <label className="qc-f">
        <span className="qc-l">API Key</span>
        <input ref={relay ? undefined : first} className="field" data-qc="key" type="password" value={key} disabled={busy} onChange={(e) => { invalidate(); setKey(e.target.value); }} onKeyDown={enter} placeholder={relay ? tr('中转站给的 Key（通常以 sk- 开头）') : tr('在 {name} 官网创建的 API Key', { name: preset.name })} spellCheck={false} autoComplete="off" />
      </label>
      {preset.type === 'gemini' && <div className="qc-hint sub">
        {tr('API Key 单独计费。')} {onGoogleLogin ? <>
          <button type="button" className="link" data-qc="agy" onClick={() => onGoogleLogin('agy')} disabled={busy}>{tr('用 Antigravity 登录')}</button>
          {' · '}<button type="button" className="link" data-qc="pi" onClick={() => onGoogleLogin('pi')} disabled={busy}>{tr('Pi 终端订阅')}</button>
        </> : tr('也可以在设置 → Agents 与子代理中用 Google 登录。')}
      </div>}
      {preset.keyUrl && <div className="qc-hint"><a href={preset.keyUrl} target="_blank" rel="noreferrer">{tr('去 {name} 官网创建 API Key', { name: preset.name })} <Icon name="external" size={11} /></a></div>}
      {relay && (
        <div className="qc-f qc-fmt">
          <span className="qc-l">{tr('接口格式')}</span>
          <Segmented className="sp-seg" label={tr('接口格式')} arrows disabled={busy} value={fmt} options={FORMATS.map((f) => ({ value: f.v, label: f.l, title: f.t }))} onChange={(v) => { invalidate(); setFmt(v); }} />
        </div>
      )}
      {preset.note && <div className="qc-hint sub">{relay && fmt === 'responses' ? tr('仅使用 /v1/responses。连接时会发送一条简短的测试消息。') : preset.note}</div>}
      <div className="qc-status" role="status" aria-live="polite">
        {busy && <><span className="spin" aria-hidden /> {status}</>}
        {!busy && err && <span className="qc-err" title={err.raw && err.raw !== err.text ? err.raw : undefined}>{err.text}</span>}
      </div>
      <div className={clsx('qc-actions', onCancel && 'with-cancel')}>
        {onCancel && <button type="button" className="btn ghost" disabled={phase === 'save'} onClick={onCancel}>{tr('取消')}</button>}
        <button className="btn primary" data-qc="connect" disabled={busy} onClick={() => void connect()}>{busy ? tr('连接中…') : tr('连接')}</button>
        {fallback && !busy && <button className="btn ghost" data-qc="force" onClick={() => void forceSave()} title={tr('模型列表读到了，只是测试消息没通过：先保存，之后在设置 → 模型 → 来源 里改模型')}>{tr('仍然保存')}</button>}
      </div>
    </div>
  );
}
