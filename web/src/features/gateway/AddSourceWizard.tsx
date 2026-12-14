import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { clsx } from '@/util';
import { Icon, type IconName } from '@/ui/icons';
import { imeComposing } from '@/ui/ime';
import { trapTab } from '@/ui/focus-trap';
import { matchesAgy, agySourceName, agySourceNote, matchesPi, matchesSource, piSourceName, piSourceNote } from '@/features/providers/source-search';
import type { CatalogSummary, EngineId, UpstreamKind } from '@shared';
import { QuickConnect } from '@/features/providers/QuickConnect';
import { PRESETS } from '@/features/providers/quick';
import { useStore } from '@/store';
import { AddAccountWizard } from './AddAccountWizard';
import { useAddSource, closeAddSource, type AddStart } from './add-source';
import type { Provider } from '@shared';
import { useGateway, installGatewayEvents } from './state';
import { CatalogForm, SourceTags } from './CatalogForm';
import { EnginePanel } from './EnginePanel';
import { ProviderLoginWizard } from './ProviderLoginWizard';
import { tr } from '@/i18n';

type How = { type: 'pi' | 'agy' } | { type: 'account'; kind: UpstreamKind } | { type: 'login'; providerId: string } | { type: 'api'; preset: string } | { type: 'catalog'; entry: CatalogSummary } | { type: 'engine'; id: EngineId };
interface Entry { id: string; name: string; groups: AddStart[]; icon?: IconName; note: string; how: How; free?: boolean | 'some'; mayTrain?: boolean; plugin?: boolean; added?: boolean }

const presetName = (id: string) => PRESETS.find((p) => p.id === id)?.name ?? id;

/** The list for a server without the channels catalog (an older peer). Only what can really be added there. */
const FALLBACK: Entry[] = [
  { id: 'openrouter-free', name: tr('OpenRouter 免费模型'), groups: ['free'], note: tr('注册拿一个 Key，名字带 :free 的模型不花钱'), how: { type: 'api', preset: 'openrouter' } },
  { id: 'gemini-key', name: tr('Gemini 官方免费 Key'), groups: ['free'], icon: 'gemini', note: tr('Google AI Studio 的 Key 自带免费额度'), how: { type: 'api', preset: 'gemini' } },
  { id: 'siliconflow-free', name: tr('硅基流动免费模型'), groups: ['free'], note: tr('部分模型免费，用自己的 Key'), how: { type: 'api', preset: 'siliconflow' } },
  { id: 'claude', name: tr('Claude 订阅账号'), groups: ['login'], icon: 'claude', note: tr('粘贴 Claude 的登录令牌或凭据文件'), how: { type: 'account', kind: 'claude' } },
  { id: 'gemini-web', name: tr('Gemini 网页'), groups: ['login', 'free'], icon: 'gemini', note: tr('用 Google 账号登录，按网页版的额度用'), how: { type: 'account', kind: 'gemini' } },
  { id: 'workbuddy', name: 'WorkBuddy', groups: ['login', 'free'], icon: 'agent', note: tr('扫码登录，每天签到领额度'), how: { type: 'account', kind: 'workbuddy' } },
  ...PRESETS.map((p): Entry => ({
    id: `api-${p.id}`,
    name: p.id === 'relay' ? tr('中转站 / 其它兼容地址') : p.name,
    groups: ['api'],
    icon: p.id === 'gemini' ? 'gemini' : p.id === 'kimi' ? 'kimi' : p.id === 'qwen' ? 'qwen' : undefined,
    note: p.id === 'relay' ? tr('填地址和 Key，Claude、OpenAI、Gemini 格式都行') : tr('填 {name} 的 Key', { name: presetName(p.id) }),
    how: { type: 'api', preset: p.id },
  })),
];

const ICONS: [RegExp, IconName][] = [[/gemini/i, 'gemini'], [/claude|anthropic/i, 'claude'], [/kimi|moonshot/i, 'kimi'], [/qwen|dashscope|bailian/i, 'qwen'], [/workbuddy/i, 'agent']];
const GROUP_OF: Record<CatalogSummary['category'], AddStart> = { free: 'free', subscription: 'login', api: 'api', 'local-engine': 'local' };

/** A catalog entry (built-in, remote, or a plugin's) as a wizard row: which choice it is under and what adding it takes. */
function fromCatalog(c: CatalogSummary): Entry {
  const groups: AddStart[] = [GROUP_OF[c.category]];
  if (c.free && !groups.includes('free')) groups.push('free');
  const how: How = c.driver.startsWith('upstream:') ? { type: 'account', kind: c.driver.slice(9) as UpstreamKind }
    : c.driver.startsWith('engine:') ? { type: 'engine', id: c.driver.slice(7) as EngineId }
      : { type: 'catalog', entry: c };
  const note = c.plugin ? tr('来自插件「{id}」', { id: c.plugin.id })
    : how.type === 'engine' ? tr('在这台电脑上运行，把你的订阅账号变成可用的模型')
      : c.limits ?? (c.needs === 'none' ? tr('不用 Key') : c.needs === 'login' ? tr('登录账号') : tr('填 {name} 的 Key', { name: c.name }));
  return { id: c.id, name: c.name, groups, icon: ICONS.find(([re]) => re.test(c.id))?.[1], note, how, free: c.free, mayTrain: c.mayTrain, plugin: !!c.plugin, added: c.added };
}

/** Subscription logins of the provider-login registry (upstreams/oauth-registry.ts) that the catalog has no entry for. */
const LOGINS: Entry[] = [
  { id: 'grok', name: 'Grok', groups: ['login'], note: tr('用 grok.com 账号登录，或粘贴 sso cookie；Grok 4.7 等最新模型'), how: { type: 'login', providerId: 'grok' } },
];

/** The live catalog (with the relay form kept for any other address), or the fixed list on an older server. */
function entriesOf(catalog: CatalogSummary[]): Entry[] {
  if (!catalog.length) return FALLBACK;
  const relay = FALLBACK.find((e) => e.id === 'api-relay');
  return [...catalog.filter((c) => !c.retired).map(fromCatalog), ...LOGINS, ...(relay ? [relay] : [])];
}

const CHOICES: { id: AddStart; title: string; note: string; icon: IconName }[] = [
  { id: 'free', title: tr('免费'), note: tr('不花钱的模型和免费额度'), icon: 'sparkle' },
  { id: 'login', title: tr('登录'), note: tr('登录账号'), icon: 'user' },
  { id: 'api', title: tr('API Key'), note: tr('官方或中转的地址和 Key'), icon: 'cloud' },
  { id: 'local', title: tr('本机'), note: tr('CLIProxyAPI、Magpie 在这台电脑上跑'), icon: 'terminal' },
];

/** The picker keeps its search box in place while the result list changes below it. */
function AddSourceWizard() {
  const start = useAddSource((s) => s.start);
  const catalog = useGateway((s) => s.catalog);
  useEffect(() => { installGatewayEvents(); void useGateway.getState().loadCatalog().catch(() => {}); }, []);
  const [group, setGroup] = useState<AddStart | null>(start);
  const [query, setQuery] = useState('');
  const [entry, setEntry] = useState<Entry | null>(null);
  // opened on one entry (a dashboard card's 添加): straight to its form once the catalog is in
  const startEntry = useAddSource((s) => s.entry);
  useEffect(() => {
    if (!startEntry || entry) return;
    const e = entriesOf(catalog).find((x) => x.id === startEntry);
    if (e) setEntry(e);
  }, [catalog, startEntry]);
  const [done, setDone] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const last = useRef('');
  useLayoutEffect(() => {
    const opener = document.activeElement;
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (entry || done) {
      el.scrollTop = 0;
      if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
      return;
    }
    const row = last.current && results.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(last.current)}"]`);
    last.current = '';
    if (row) {
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest' });
    } else if (useStore.getState().mobile) el.focus({ preventScroll: true });
    else search.current?.focus({ preventScroll: true });
  }, [entry, done]);
  useLayoutEffect(() => { if (results.current) results.current.scrollTop = 0; }, [group, query]);

  const agents = useStore((s) => s.agents);
  const hasGoogleClients = agents.some((a) => a.kind === 'agy');
  const googleLogin = (client: 'agy' | 'pi') => {
    closeAddSource();
    useStore.getState().openSettings({ section: 'agents', reveal: `agent.${client}` });
  };
  const choose = (e: Entry) => {
    if (e.how.type === 'pi' || e.how.type === 'agy') { googleLogin(e.how.type); return; }
    last.current = e.id;
    setEntry(e);
  };
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    // Only the local, unmodified Pi client can redeem this subscription. It is not
    // a key, a browser cookie, a free model or a routable gateway provider.
    const entries = [...entriesOf(catalog)];
    if (hasGoogleClients) entries.unshift(
      { id: 'agy-login', name: agySourceName, groups: ['login'], icon: 'gemini', note: agySourceNote, how: { type: 'agy' } },
      { id: 'pi-ultra', name: piSourceName, groups: ['login'], icon: 'gemini', note: piSourceNote, how: { type: 'pi' } },
    );
    return entries.filter((e) => (!group || e.groups.includes(group)) && (!q || (e.how.type === 'pi' ? matchesPi(q) : e.how.type === 'agy' ? matchesAgy(q) : matchesSource(q, e.name, e.note))));
  }, [catalog, group, query, hasGoogleClients]);

  const finished = (name: string, p: Provider | null = null) => {
    setDone(name);
    // opened from a conversation: it switches to what was just added (its draft stays where it is)
    try { useAddSource.getState().onAdded?.(p); } catch { /* the caller's problem, not the wizard's */ }
    void useStore.getState().loadProviders().catch(() => {});
    if (useGateway.getState().open) void useGateway.getState().load().catch(() => {});
  };
  const back = () => {
    if (done) { setDone(null); setEntry(null); }
    else if (entry) setEntry(null);
    else if (group) { setGroup(null); search.current?.focus({ preventScroll: true }); }
    else closeAddSource();
  };
  const clear = () => { setQuery(''); search.current?.focus({ preventScroll: true }); };
  const move = (e: React.KeyboardEvent) => {
    if (imeComposing(e.nativeEvent) || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const rows = [...results.current?.querySelectorAll<HTMLButtonElement>('.gw-catalog-row') ?? []];
    const from = rows.indexOf(e.target as HTMLButtonElement);
    if (!rows.length || (from < 0 && e.target !== search.current)) return;
    let next: number;
    if (e.key === 'ArrowDown') next = Math.min(rows.length - 1, from + 1);
    else if (e.key === 'ArrowUp') next = from === -1 ? rows.length - 1 : from - 1;
    else if (from >= 0 && e.key === 'Home') next = 0;
    else if (from >= 0 && e.key === 'End') next = rows.length - 1;
    else return;
    e.preventDefault(); e.stopPropagation();
    (rows[next] ?? search.current)?.focus();
  };

  return (
    <div
      className="modal-bg dialog-bg gw-add-bg"
      onMouseDown={(e) => e.target === e.currentTarget && closeAddSource()}
      onKeyDown={(e) => {
        if (e.defaultPrevented || imeComposing(e.nativeEvent) || (e.target as HTMLElement).closest('.menu')) return;
        if (e.key === 'Tab') return trapTab(e, box.current);
        if (e.key !== 'Escape') {
          if (!entry && !done && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) move(e);
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (!entry && !done && query) clear();
        else back();
      }}
    >
      <div ref={box} tabIndex={-1} className="modal gw-add" role="dialog" aria-modal="true" aria-label={tr('添加来源')} data-step={done ? 'done' : entry ? 'form' : 'pick'}>
        <div className="gw-add-head">
          {(entry || group || done) && <button className="icon-btn" aria-label={tr('返回')} onClick={back}><Icon name="arrowLeft" size={15} /></button>}
          <h3>{done ? tr('已可用') : entry ? entry.name : tr('添加来源')}</h3>
          <span className="grow" />
          <button className="icon-btn" aria-label={tr('关闭')} onClick={closeAddSource}><Icon name="close" size={15} /></button>
        </div>

        {done && (
          <div className="gw-add-done">
            <Icon name="checkCircle" size={28} />
            <div className="l">{tr('「{name}」已可用', { name: done })}</div>
            <div className="sub">{tr('它的模型已经在对话的模型菜单里。')}</div>
            <div className="actions">
              <button className="btn ghost" onClick={() => { setDone(null); setEntry(null); }}>{tr('再添加一个')}</button>
              <button className="btn" onClick={closeAddSource}>{tr('完成')}</button>
            </div>
          </div>
        )}

        {!done && entry?.how.type === 'account' && (
          <AddAccountWizard embedded kind={entry.how.kind} onClose={() => setEntry(null)} onAdded={() => finished(entry.name)} />
        )}
        {!done && entry?.how.type === 'api' && (
          <QuickConnect key={entry.id} preset={entry.how.preset} onGoogleLogin={hasGoogleClients ? googleLogin : undefined} makeDefault={false} onDone={(p) => finished(p.name, p)} />
        )}
        {!done && entry?.how.type === 'catalog' && (
          <CatalogForm key={entry.id} entry={entry.how.entry} onDone={finished} />
        )}
        {!done && entry?.how.type === 'login' && (
          <ProviderLoginWizard embedded providerId={entry.how.providerId} providerName={entry.name} onClose={() => setEntry(null)} onAdded={() => finished(entry.name)} />
        )}
        {!done && entry?.how.type === 'engine' && (
          <EnginePanel key={entry.id} id={entry.how.id} onReady={(p) => finished(entry.name, p)} />
        )}

        {!done && !entry && (
          <>
            <div className="gw-choices" role="group" aria-label={tr('来源分类')}>
              {CHOICES.map((c) => (
                <button key={c.id} className={clsx('gw-choice', group === c.id && 'on')} data-id={c.id} title={c.note} aria-pressed={group === c.id} onClick={() => setGroup(group === c.id ? null : c.id)}>
                  <Icon name={c.icon} size={15} />
                  <span>{c.title}</span>
                </button>
              ))}
            </div>
            <div className="gw-add-search">
              <Icon name="search" size={13} />
              <input
                ref={search}
                value={query}
                placeholder={tr('搜索来源')}
                aria-label={tr('搜索来源')}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !imeComposing(e.nativeEvent) && list.length === 1) {
                    e.preventDefault(); e.stopPropagation(); choose(list[0]);
                  }
                }}
              />
              {query && <button type="button" className="icon-btn" aria-label={tr('清空搜索')} onClick={clear}><Icon name="close" size={14} /></button>}
            </div>
            <div ref={results} className="gw-catalog">
              {list.map((e) => (
                <button key={e.id} className="gw-catalog-row" data-id={e.id} onClick={() => choose(e)}>
                  <span className="gw-logo sm">{e.icon ? <Icon name={e.icon} size={14} /> : e.name.slice(0, 1).toUpperCase()}</span>
                  <span className="gw-source-who"><b>{e.name}</b><span className="sub">{e.note}</span></span>
                  <span className="gw-row-tags"><SourceTags free={e.free ?? (e.groups.includes('free') ? true : undefined)} mayTrain={e.mayTrain} plugin={e.plugin} />
                    {e.added && <span className="gw-tag">{tr('已添加')}</span>}
                  </span>
                  <Icon name="chevronRight" size={13} />
                </button>
              ))}
              {!list.length && <div className="empty" role="status">
                {tr('没有匹配的来源')}
                {group && <button type="button" className="link" onClick={() => { setGroup(null); search.current?.focus(); }}>{tr('搜索所有分类')}</button>}
              </div>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Mounted once in App.tsx; the wizard itself is drawn only while open (and fresh each time it opens). */
export function AddSourceHost() {
  const open = useAddSource((s) => s.open);
  const seq = useAddSource((s) => s.seq);
  return open ? <AddSourceWizard key={seq} /> : null;
}
