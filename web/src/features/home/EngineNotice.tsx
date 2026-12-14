import { useEffect, useMemo, useState } from 'react';
import { useStore } from '@/store';
import { openAddSource } from '@/features/gateway/add-source';
import { Icon } from '@/ui/icons';
import { authChecker } from '@/features/workbench/auth-check';
import { engineNotice, type NoticeAction } from './model';
import { connectModel, loginInTerminal } from '@/features/providers/ConnectModel';
import { tr } from '@/i18n';

const ACTION_LABEL: Record<NoticeAction, string> = { login: tr('用 Claude 账号登录'), provider: tr('接一个模型'), runtime: tr('查看运行内核') };

/**
 * The start page's login / runtime line (spec §5.8): nothing while all is well. Not logged in to Claude with no
 * provider → 「还没接模型…[接一个模型] [用 Claude 账号登录]」; no runtime found → where to look. Login state is the
 * store's (`checkAuth`): asked on mount, and again when the window comes back while it still says 「未登录」 with
 * no provider (someone just ran /login in a terminal).
 */
export function EngineNotice({ account, onChoose, onConnect }: {
  account: boolean; onChoose?: () => void; onConnect: (providerId: string) => void;
}) {
  const engine = useStore((s) => s.engine);
  const auth = useStore((s) => s.auth);
  const providers = useStore((s) => s.providers.length);
  const connected = useStore((s) => s.connected);
  const [missing, setMissing] = useState(false);
  const [checking, setChecking] = useState(false);
  const checker = useMemo(() => authChecker({
    request: (force) => { setChecking(true); return useStore.getState().checkAuth(force).finally(() => setChecking(false)); },
    onResult: () => {},
    recheckOnFocus: (last) => (last as { loggedIn?: boolean } | null)?.loggedIn === false && useStore.getState().providers.length === 0,
    focusGapMs: 30_000,
  }), []);
  useEffect(() => {
    void checker.check().catch(() => {});
    const onFocus = () => { if (document.visibilityState === 'visible') void checker.onFocus().catch(() => {}); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); };
  }, [checker]);
  // no runtime: the store's own request failed and says nothing; ask once more and keep the answer
  useEffect(() => {
    if (engine || !connected) return;
    const t = setTimeout(() => { useStore.getState().loadEngine().then(() => setMissing(false), () => setMissing(true)); }, 2500);
    return () => clearTimeout(t);
  }, [engine, connected]);
  const n = engineNotice({ auth: account ? auth : null, providers, engine: engine ? 'ok' : missing ? 'missing' : 'unknown' });
  if (!n) {
    if (!account || auth?.loggedIn !== false) return null;
    // One or more sources are configured, but this tile explicitly selected a signed-out account.
    return <div className="cmp-add-source" role="status">
      <span>{onChoose ? tr('Claude 账号还没登录。') : tr('还没有能用的模型来源。')}</span>
      {onChoose ? <button type="button" className="link" onClick={onChoose}>{tr('选择模型')}</button>
        : <button type="button" className="link" onClick={() => openAddSource(undefined, (p) => { if (p) onConnect(p.id); })}>{tr('添加来源')}</button>}
    </div>;
  }
  const act = (a: NoticeAction) => {
    if (a === 'login') loginInTerminal();
    else if (a === 'provider') void connectModel({ reason: 'start' }).then((p) => { if (p) onConnect(p.id); });
    else useStore.getState().openSettings({ section: 'engine' });
  };
  return (
    <div className="home-notice" role="status" data-kind={n.kind}>
      <Icon name="alert" size={14} />
      <span className="t" title={n.text}>{n.kind === 'login' ? tr('还没接模型') : n.text}</span>
      {n.actions.map((a, i) => <button key={a} className={i === 0 ? 'btn sm primary' : 'btn sm'} data-act={a} onClick={() => act(a)}>{ACTION_LABEL[a]}</button>)}
      {n.kind === 'login' && <button className="icon-btn" disabled={checking} onClick={() => void checker.check(true).catch(() => {})}
        aria-label={checking ? tr('检查中…') : tr('重新检查')} title={tr('重新检查')}>
        {checking ? <span className="spinner" /> : <Icon name="refresh" size={14} />}
      </button>}
    </div>
  );
}
