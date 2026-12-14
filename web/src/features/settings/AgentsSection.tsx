import { useEffect, useId, useLayoutEffect, useRef, useState, Fragment } from 'react';
import { ws } from '@/ws/client';
import { useStore } from '@/store';
import { clsx } from '@/util';
import { dlg } from '@/ui/dialog';
import type { AgentConfigKind, AgentInfo, AgentKind } from '@shared';
import { ICON_NAMES, Icon, type IconName } from '@/ui/icons';
import { AgentConfigPanel, CONFIGURABLE } from './AgentConfigPanel';
import { TERMS } from '@/ui/terms';
import { ProviderSelect } from '@/features/providers/ProviderSelect';
import { tr } from '@/i18n';
import { SwitchChip } from '@/ui/Switch';
import { CodexLoginDialog } from './CodexLoginDialog';

const PROTO_LABEL: Record<AgentInfo['protocol'], string> = { claude: 'Claude Code', acp: 'ACP', codex: 'app-server' };

/** Opens a terminal tile in the focused pane and types a command into it (install / login flows are interactive). */
function runInTerminal(cmd: string) {
  const st = useStore.getState();
  const g = st.layout.groups.find((x) => x.id === st.layout.activeGroupId);
  const paneId = g?.focusedPaneId ?? g?.id;
  if (!g || !paneId) return;
  const cwd = st.workspaces[0]?.path ?? st.sessions[0]?.cwd ?? '';
  st.dispatchLayout({ t: 'tile.open', paneId, tile: { id: `t${Date.now()}`, kind: 'term', cwd, cmd, title: cmd.split(' ').slice(0, 2).join(' ') }, mode: 'tab' });
  st.openSettings(null as any);
}

/**
 * 「新对话用」: the provider this agent's new conversations run on (a relay's key instead of the agent's own
 * account) — also for IM bots, scheduled tasks, goals and hand-overs to it. What reaches the agent differs:
 * Codex gets its own provider override (through the local cache shim, which also serves relays that only have
 * chat/completions), Gemini CLI its API-key login, the others the OPENAI_* variables.
 */
function AgentProvider({ a, save }: { a: AgentInfo; save: (patch: Record<string, unknown>) => Promise<void> }) {
  const providers = useStore((s) => s.providers);
  const picked = a.providerId ? providers.find((p) => p.id === a.providerId) : undefined;
  const hint = !picked ? tr('用 {name} 自己登录的账号{v}', { name: a.name, v: a.login ? `（${a.login}）` : '' })
    : a.kind === 'codex' ? tr('Codex 连到「{name}」：只有 chat/completions 的中转也能用（本机自动转换）', { name: picked.name })
    : a.kind === 'gemini' ? tr('Gemini CLI 用「{name}」的 API Key 登录', { name: picked.name })
    : tr('把「{name}」的地址和 Key 作为 OPENAI_BASE_URL / OPENAI_API_KEY 传给 {name2}；用不用由它自己决定', { name: picked.name, name2: a.name });
  return (
    <div className="agent-provider">
      <span className="sub">{tr('新对话用')}</span>
      <ProviderSelect agent={a.kind} value={a.providerId ?? ''} onChange={(v) => void save({ providerId: v })} first={{ label: tr('自己的登录'), title: hint }} className="field" />
      <span className="sub" title={hint}>{hint}</span>
    </div>
  );
}

function useAgentRow(highlighted: boolean) {
  const row = useRef<HTMLDivElement>(null);
  // Search can arrive before the asynchronous CLI inventory. Don't steal focus from someone typing.
  useLayoutEffect(() => {
    const el = row.current;
    if (!highlighted || !el) return;
    el.scrollIntoView({ block: 'center' });
    if (!useStore.getState().mobile && (document.activeElement === document.body || document.activeElement === el.closest('.modal.settings'))) {
      el.querySelector<HTMLButtonElement>('.agent-show')?.focus({ preventScroll: true });
    }
  }, [highlighted]);
  return row;
}

type PiStatus = 'ready' | 'missing' | 'expired' | 'unknown' | 'installed' | 'absent' | 'no-npm' | 'unavailable';
const PI_LOGIN = 'pi auth login google-ai-ultra';
const PI_OPEN = 'pi --provider google-ai-ultra --model gemini-4-hydrogen --no-extensions --no-mcp --no-approve';
const PI_INSTALL = 'npm i -g @earendil-works/pi-coding-agent@1.10.0';

// This is a terminal shortcut only. It must not be offered as an agent, API provider, or bot model.
function PiSetup({ highlighted, refresh }: { highlighted: boolean; refresh: number }) {
  const [status, setStatus] = useState<PiStatus>();
  const [details, setDetails] = useState(highlighted);
  const [busy, setBusy] = useState(false);
  const row = useAgentRow(highlighted);
  const detailId = useId();
  useEffect(() => { if (highlighted) setDetails(true); }, [highlighted]);
  useEffect(() => {
    let live = true;
    ws.request<PiStatus>({ kind: 'agents.pi.status' }).then((s) => { if (live) setStatus(s); }, () => { if (live) setStatus('unavailable'); });
    return () => { live = false; };
  }, [refresh]);
  const check = async () => {
    if (busy) return;
    setBusy(true);
    setDetails(true);
    try { setStatus(await ws.request<PiStatus>({ kind: 'agents.pi.status', check: true })); }
    catch { setStatus('unavailable'); }
    finally { setBusy(false); }
  };
  const installed = !!status && !['absent', 'no-npm', 'unavailable'].includes(status);
  return (
    <div ref={row} className="row agent-card" data-entry="agent.pi" data-highlight={highlighted || undefined}>
      <div className="agent-line">
        <button type="button" className="agent-show" aria-controls={detailId} aria-expanded={details} onClick={() => setDetails(!details)}>
          <Icon name="gemini" size={17} />
          <span className="agent-identity">
            <span>{tr('Pi · Google AI Ultra')}</span>
            <span className="sub">{tr('仅终端')}</span>
          </span>
          <Icon name="chevronDown" size={14} />
        </button>
        <div className="agent-action">
          {status === 'no-npm' ? <a className="btn sm" href="https://nodejs.org/" target="_blank" rel="noreferrer">{tr('下载 {name}', { name: 'Node.js' })}</a>
            : status === 'absent' ? <button className="btn sm" title={PI_INSTALL} onClick={() => runInTerminal(PI_INSTALL)}>{tr('安装 {name}', { name: 'Pi' })}</button>
            : status === 'ready' ? <button className="btn sm" data-id="pi-open" title={PI_OPEN} onClick={() => runInTerminal(PI_OPEN)}>{tr('打开 Pi')}</button>
            : installed && <button className="btn sm ghost" data-id="pi-login" title={PI_LOGIN} onClick={() => runInTerminal(PI_LOGIN)}>{tr('用 Google 登录')}</button>}
        </div>
      </div>
      <div className="pi-setup agent-detail" id={detailId} hidden={!details} data-id="pi-setup">
        <div className="sub">{tr('Google AI Ultra 试点仅限符合条件的方案管理员。登录和提问都在原版 Pi 里完成。Google 可能审核输入与回答，请勿发送敏感信息。')}</div>
        <div className="pi-next">
          {installed && <button className="btn sm ghost" data-id="pi-check" aria-disabled={busy} aria-busy={busy} onClick={() => void check()}>{busy ? tr('正在检查…') : tr('检查本机授权')}</button>}
          {status === 'ready' && <button className="btn sm ghost" title={PI_LOGIN} onClick={() => runInTerminal(PI_LOGIN)}>{tr('重新登录')}</button>}
          <span className="sub" role="status">{!status ? tr('检测中…') :
            status === 'unavailable' ? tr('请在本机窗口检查 Pi 的安装和授权。') :
            !installed ? tr('安装后点「重新检测」，再用 Google 登录。') :
            status === 'ready' ? tr('本机有授权记录，尚未向 Google 验证。在 Pi 中输入 /model 可换模型。') :
            status === 'missing' ? tr('Pi 尚未登录 Google AI Ultra。') :
            status === 'expired' ? tr('登录已过期或授权无效，请重新登录。') :
            status === 'unknown' ? tr('无法检查授权，请把 Pi 更新到 1.10 或更新版本。') :
            tr('已登录过？检查本机授权后，可直接在终端打开 Pi。')}</span>
        </div>
        <a className="link" href="https://ai.dev/connect" target="_blank" rel="noreferrer">{tr('查看 Google 试点条件')} <Icon name="external" size={12} /></a>
      </div>
    </div>
  );
}

function AgentCard({ a, onChange, highlighted }: { a: AgentInfo; onChange: () => void; highlighted: boolean }) {
  const google = a.kind === 'agy';
  const [details, setDetails] = useState(highlighted && google);
  const detailId = useId();
  const row = useAgentRow(highlighted);
  useEffect(() => { if (highlighted && google) setDetails(true); }, [highlighted, google]);
  const [open, setOpen] = useState(false);
  const [cfgOpen, setCfgOpen] = useState(false);
  const configurable = (CONFIGURABLE as string[]).includes(a.kind);
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState(false);
  const fromAgent = () => ({ command: a.command, args: a.args.join(' '), model: a.model, label: a.label, env: Object.entries(a.env).map(([k, v]) => `${k}=${v}`).join('\n') });
  const [f, setF] = useState(fromAgent);
  // reset only when the saved config really changed: every agents reload (another card's toggle,
  // 「重新检测」) hands us a new object, which used to wipe whatever was being typed here
  const savedKey = JSON.stringify(fromAgent());
  useEffect(() => { setF(fromAgent()); }, [savedKey]);
  const toast = useStore((s) => s.toast);
  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    try { await ws.request({ kind: 'agents.set', agent: a.kind, patch: patch as any }); onChange(); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  };
  const commit = () => {
    const env: Record<string, string> = {};
    for (const line of f.env.split('\n')) { const m = /^\s*([^=\s]+)\s*=\s*(.*)$/.exec(line); if (m) env[m[1]] = m[2]; }
    void save({ command: f.command.trim(), args: f.args.trim() ? f.args.trim().split(/\s+/) : [], model: f.model.trim(), label: f.label.trim(), env });
  };
  const remove = async () => {
    if (!(await dlg.confirm(tr('删除 agent「{name}」？', { name: a.name }), { message: tr('只删除配置，不会卸载程序。'), danger: true, okLabel: tr('删除') }))) return;
    void save(null as any);
  };
  const state = !a.installed ? tr('未安装') : !a.enabled ? tr('已停用') : a.probeError ? tr('检测异常')
    : a.version === 'bundled' ? tr('内置') : a.version || tr('已找到');
  const advanced = tr('配置 {name}', { name: a.name });
  return (
    <div ref={row} className="row agent-card" data-entry={`agent.${a.kind}`} data-highlight={highlighted || undefined}>
      <div className="agent-line">
        <button type="button" className="agent-show" aria-controls={detailId} aria-expanded={details} title={advanced} onClick={() => setDetails(!details)}>
          <Icon name={(ICON_NAMES as string[]).includes(a.icon) ? (a.icon as IconName) : 'agent'} size={17} />
          <span className="agent-identity">
            <span>{google ? tr('Antigravity CLI · Gemini') : a.name}{a.label && <small> · {a.label}</small>}</span>
            <span className="sub" title={a.path}>{state}</span>
          </span>
          <Icon name="chevronDown" size={14} />
        </button>
        <div className="agent-action">
          {google && !a.installed ? <a className="btn sm" data-id="agy-install" href="https://antigravity.google/docs/cli/getting-started" target="_blank" rel="noreferrer">{tr('安装指南')} <Icon name="external" size={12} /></a>
            : !a.installed && a.installNeeds
            ? <a className="btn sm" href={a.installNeeds.url} target="_blank" rel="noreferrer" title={a.installNeeds.url}>{tr('下载 {name}', { name: a.installNeeds.name })}</a>
            : !a.installed && a.install && <button type="button" className="btn sm" onClick={() => runInTerminal(a.install)} title={a.install} aria-label={tr('安装 {name}', { name: a.name })}>{tr('安装')}</button>}
          {a.installed && !a.enabled && a.kind !== 'claude' ? <button type="button" className="btn sm" onClick={() => save({ enabled: true })} disabled={busy}>{tr('启用')}</button>
            : a.installed && a.kind === 'codex' ? <button type="button" className="btn sm ghost" data-id="codex-login-open" onClick={() => setLogin(true)} title={tr('用 ChatGPT 账号登录 Codex')}>{tr('登录')}</button>
            : a.installed && a.login && <button type="button" className="btn sm ghost" data-id={google ? 'agy-login' : undefined} onClick={() => runInTerminal(a.login)} title={a.login} aria-label={tr('登录 {name}', { name: a.name })}>{google ? tr('用 Google 登录') : tr('登录')}</button>}
        </div>
      </div>
      {!a.installed && a.installNeeds && <div className="sub agent-prereq">{tr('安装命令要用 {name}：先装好它，点「重新检测」，再点「安装」。', { name: a.installNeeds.name })}</div>}
      {login && <CodexLoginDialog onClose={() => { setLogin(false); onChange(); }} />}
      <div className="agent-detail" id={detailId} hidden={!details}>
        {google && <div className="agent-note sub">{tr('安装独立的 agy 命令并登录后，在新对话选 Antigravity。模型和额度由官方客户端提供。只在信任的项目里使用，它会运行项目配置的钩子。')}</div>}
        <div className="agent-detail-actions">
          {a.kind !== 'claude' && <SwitchChip label={tr('显示 {name}', { name: a.name })} title={tr('关掉后新对话的选择器里不再出现')} on={a.enabled} disabled={busy} onChange={(on) => save({ enabled: on })}>{tr('在模型菜单中显示')}</SwitchChip>}
          {a.docs && <a className="btn sm ghost" href={a.docs} target="_blank" rel="noreferrer">{tr('文档')}<Icon name="external" size={12} /></a>}
          {configurable && <button type="button" className={clsx('btn sm ghost', cfgOpen && 'on')} aria-expanded={cfgOpen} onClick={() => setCfgOpen(!cfgOpen)} title={tr('说明文件 / MCP / 模型等设置 / 备份')}>{tr('配置文件')}</button>}
          {!google && <button type="button" className={clsx('btn sm ghost', open && 'on')} aria-expanded={open} onClick={() => setOpen(!open)}>{tr('启动参数')}</button>}
        </div>
        <div className="agent-path sub" title={a.path}>
          <span>{tr('接入方式：{v}', { v: PROTO_LABEL[a.protocol] })}</span>
          <code>{a.from ? tr('用的是{from}自带的 {command}', { from: a.from, command: a.command }) : `${a.command} ${a.args.join(' ')}`}{a.path && a.from ? ` · ${a.path}` : ''}</code>
        </div>
        {a.probeError && <div className="sub agent-probe-err" data-probe-error title={a.probeError}>{a.probeError}</div>}
        {!google && a.kind !== 'claude' && <AgentProvider a={a} save={save} />}
        {cfgOpen && configurable && <AgentConfigPanel kind={a.kind as AgentConfigKind} />}
        {open && (
          <div className="agent-form">
            <label>{tr('命令')}<input className="field" value={f.command} onChange={(e) => setF({ ...f, command: e.target.value })} placeholder={tr('可执行文件名或完整路径')} /></label>
            <label>{tr('参数')}<input className="field" value={f.args} onChange={(e) => setF({ ...f, args: e.target.value })} placeholder={tr('空格分隔')} /></label>
            <label>{tr('默认模型')}
              <input className="field" list={`models-${a.kind}`} value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} placeholder={tr('留空用 agent 自己的默认')} />
              <datalist id={`models-${a.kind}`}>{a.models.map((m) => <option key={m} value={m} />)}</datalist>
            </label>
            <label>{tr('备注 / 账号')}<input className="field" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder={tr('例如 work@example.com')} /></label>
            <label>{tr('环境变量')}<textarea className="field" rows={3} value={f.env} onChange={(e) => setF({ ...f, env: e.target.value })} placeholder={tr("KEY=value\n每行一个")} /></label>
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
              {!a.builtin && <button className="btn sm ghost danger" onClick={remove}>{tr('删除')}</button>}
              <span className="grow" />
              <button className="btn sm" disabled={busy} onClick={commit}>{tr('保存')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** CLI agents (Codex / Gemini / Qwen / Kimi / any ACP agent): detection, install, login, per-agent command & model. */
export function AgentsSection({ reveal }: { reveal?: string }) {
  const agents = useStore((s) => s.agents);
  const loadAgents = useStore((s) => s.loadAgents);
  const toast = useStore((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const [probe, setProbe] = useState(0);
  const reload = (refresh = false) => { setBusy(true); loadAgents(refresh).then(() => { if (refresh) setProbe((p) => p + 1); }).catch((e) => toast(e.message)).finally(() => setBusy(false)); };
  useEffect(() => { reload(false); }, []);
  const addCustom = async () => {
    const name = await dlg.prompt(tr('添加自定义 Agent'), '', { message: tr('任何实现 Agent Client Protocol 的命令行 agent（Hermes、OpenCode、自研…）。先起名字。') });
    if (!name) return;
    const command = await dlg.prompt(tr('启动命令'), '', { message: tr('例如 `hermes --acp` 或 `node ./my-agent.js`；后面可在配置里改参数与环境变量。') });
    if (!command) return;
    const [cmd, ...args] = command.trim().split(/\s+/);
    const id = `acp:${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || Date.now().toString(36)}` as AgentKind;
    try { await ws.request({ kind: 'agents.set', agent: id, patch: { name, command: cmd, args, protocol: 'acp' } }); reload(); } catch (e: any) { toast(e.message); }
  };
  return (
    <div className="section">
      <div className="agent-tools">
        <span role="status">{tr('已检测到 {n} 个 Agent', { n: agents.filter((a) => a.installed).length })}</span>
        <button className="btn sm ghost" onClick={addCustom} title={tr('任何实现 Agent Client Protocol（ACP）的命令行 agent')}><Icon name="plus" size={12} /> {tr('自定义 Agent')}</button>
        <button className="btn sm ghost" disabled={busy} onClick={() => reload(true)}><Icon name="refresh" size={13} />{busy ? tr('检测中…') : tr('重新检测')}</button>
      </div>
      <div className="list agent-list">
        {agents.map((a) => (
          <Fragment key={a.kind}>
            <AgentCard a={a} highlighted={reveal === `agent.${a.kind}`} onChange={() => reload(false)} />
            {a.kind === 'agy' && <PiSetup highlighted={reveal === 'agent.pi'} refresh={probe} />}
          </Fragment>
        ))}
        {agents.length === 0 && <div className="empty">{tr('检测中…')}</div>}
      </div>
      <div className="sub agent-help">
        {tr('新对话从输入框选择模型。已有对话可在右上角选择「{handoff}」。', { handoff: TERMS.handoff })}
        <details>
          <summary>{tr('找不到已安装的 Agent？')}</summary>
          {tr('点「重新检测」更新命令路径。仍未找到时，点开对应的 Agent 检查启动参数。')}
          <p>{tr('其它 Agent 的对话记录保存在本机')} <code>~/.claude-web/agents/</code></p>
        </details>
      </div>
    </div>
  );
}
