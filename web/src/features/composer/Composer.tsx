import { cloneElement, isValidElement, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ownClaudeName } from '@/store/auth';
import { ModeChangedError, noteComposerInput, useScopedSession, useStore } from '@/store';
import { ws } from '@/ws/client';
import { desktop } from '@/desktop';
import { basename, clsx, shortModel } from '@/util';
import { parsePeerId, policyOfModel, LIVE_FEATURES, type AgentKind, type AttachmentRef, type EffortLevel, type PeerInfo, type PermissionMode, type PermissionRequestEvent, type SessionFeatures, type WslDistro, wslToWin } from '@shared';
import { MachineChip } from './MachineChip';
import { machineOf } from './machine';
import { installClaudeInWsl } from '@/features/remote/wsl-install';
import { bundleParts, compressImage, expandDataTransfer, isLongPaste, pasteAsAttachment, uploadAttachment, type DroppedFile, type ExpandedFiles, type PendingBundle, type PendingImage } from '@/model/attachments';
import { addPathRefs, isPathRef, planPaste, resolvePaste, snapshotPaste, splitDropped, type PasteResult } from './paste-files';
import { AttachmentCard } from './AttachmentCard';
import { dirsOff, withDir, withoutDir } from './extra-dirs';
import { addOwnDir, removeOwnDir } from './extra-dirs-actions';
import { StatusStrip, noLoginChipShown } from '@/features/chat/StatusStrip';
import { QueueCards } from '@/features/chat/QueueCards';
import { SideChat } from '@/features/chat/SideChat';
import { openSideChat } from '@/features/chat/side-chat';
import { useBots } from '@/features/bots/state';
import { parseBtw } from '@/features/chat/side-chat-model';
import { atQueryAt, pickAt } from './at-mention';
import { NO_MENU, buildCommands, parsePersistent, slashMenu, typedExactly } from './slash';
import { useSlashFallback } from './slash-fallback';
import { SlashMenu } from './SlashMenu';
import { RunCard } from '@/features/chat/RunCard';
import { ComputerPill } from '@/features/computer/ComputerPill';
import { BackgroundPill } from '@/features/background/BackgroundPill';
import { PermissionDock, runDockPrimary, setAskNote } from '@/features/chat/PermissionCards';
import { denyResponse, dockAction, dockDecide, dockKind, dockPlaceholder, isSlashCommand, primaryKey, splitPending, type DockSeen, type DockWhy } from '@/features/chat/permission-dock';
import { attachmentFolderPath, joinPath, parentDir, projectRoots } from '@/features/paths';
import { Icon } from '@/ui/icons';
import { imeComposing } from '@/ui/ime';
import { haptic } from '@/ui/haptics';
import { CATALOG, effortLevels, modelsFor, supportsChatOnly } from '@catalog';
import { Companions } from './Companions';
import { usePaneCtx } from '@/store/paneContext';
import { activeGroup } from '@/model/layout';
import { decodeAttachments, sessionRefMarker } from '@/model/conversation';
import { SessionRefChip } from '@/features/chat/ChatView';
import { REFERENCE_EVENT, handOver, type ReferenceDetail } from '@/features/sidebar/session-actions';
import { ModelChip, type EffortSeg } from '@/features/models/ModelMenu';
import { EffortChip, type EffortChipProps } from '@/features/models/EffortChip';
import { SwarmReady } from '../swarm/SwarmReady';
import { SubagentChip, subagentLabel } from '@/features/models/SubagentChip';
import { subagentModelFor } from '../../../../server/src/models/subagent';
import { OWN_PROVIDER, agentModels, effectiveRuntime, routingPolicyLabel, usableProfile, type AgentSource, type ModelMenuItem } from '@/features/models/menu';
import { mergeResume, resumeView } from '@/store/reopen';
import { routePick, switchedNote } from '@/features/models/route';
import { claudeEffortView, modelChipText } from '@/features/models/intelligence';
import { useAccountDefault } from '@/features/models/account-default';
import { effectiveSubagent, relayDefaultName, relayFollow, relayMenuList, withRelayModels } from '@/features/models/relay';
import { providersLoaded, useGatewayStatus } from '@/features/models/data';
import { needsModel, welcomeProvider } from './welcome-provider';
import { usableProviderIds, withUsableModel } from './new-conversation';
import { useConnect } from '@/features/providers/ConnectModel';
import { openAddSource, useAddSource } from '@/features/gateway/add-source';
import { dlg, useDialogStore } from '@/ui/dialog';
import { DOCK_BLOCKED, DOCK_CARRIED, DOCK_ENTER_IGNORED, DOCK_REQUEUED, DOCK_SEND, EFFORT_LABEL, TERMS, ULTRACODE } from '@/ui/terms';
import { showGoals } from '@/features/workbench/right-panel';
import { ComposerBar, ComposerUnder } from './ComposerBar';
import { ConvStatsLine } from './ConvStatsLine';
import { PlusMenu } from './PlusMenu';
import { PermissionChip } from './PermissionChip';
import { nextPermissionMode } from '@/ui/terms';
import { HandedOffBar } from '@/features/cloud/HandoffDialog';
import { BranchChip, ProjectChip } from './ProjectChip';
import { ContextMeter } from './ContextMeter';
import { BAR_ID } from './ids';
import { FEATURE_DEFAULTS_KEY, LEGACY_FEATURES_KEY, afterStart, capabilityTags, migrateFeatureDefaults, usable, withoutTag } from './capabilities';
import { FILL_EVENT, MENTION_EVENT, type FillDetail, type MentionDetail } from './fill';
import { mentionText } from './at-mention';
import { filePayload } from '@/features/workbench/dnd';
import { QUOTE_EVENT, withLine, withQuote, type QuoteDetail } from './quote';
import { EngineNotice } from '@/features/home/EngineNotice';
import { applyStarter, initialCwd } from '@/features/home/model';
import { usePageOpen } from '@/features/sections';
import { composerCovered } from './covered';
import { glowing, sendFace } from './send-state';
import { dateLocale, tr } from '@/i18n';
import { ProcessGlyph } from '@/themes/ProcessGlyph';
import { onRecorded, onScreenshot, openPicker } from '@/features/recording/recorder';
import { framesState, type ComposerRecording } from '@/features/recording/pending';
import { RecordingAttachment } from '@/features/recording/RecordingAttachment';
import { fmtDuration } from '@/features/recording/keyframes';
import { pickFolder } from '@/ui/pick-folder';
// review X1: the SSH dialog loads when it is opened
const AddSshDialog = lazy(() => import('@/features/remote/AddSshDialog').then((m) => ({ default: m.AddSshDialog })));

// sessions on another machine: uploads land on this machine's disk, out of the remote agent's reach
/** The browser grows the text box with its content (composer.css field-sizing): no JS measuring, which forced a layout of the whole page on every keystroke. Older browsers (the phone shell on an older Safari) keep the JS. */
const NATIVE_AUTOSIZE = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');
const REMOTE_ATTACH = tr('附件在本机，远端读不到，请粘贴内容（图片可以直接发）');
// goals run on THIS machine (GoalService drives a local runner): it cannot drive a conversation over there
const REMOTE_GOAL = tr('其它机器上的对话不能在这里设定目标（目标由本机驱动）。可以到那台机器上设定，或先「交给本机的 Agent 继续」');
const NO_FEATURES: SessionFeatures = {};
const isFeatures = (v: unknown): v is SessionFeatures => !!v && typeof v === 'object' && !Array.isArray(v);

const NO_PENDING_LOCAL: PermissionRequestEvent[] = [];
const NO_DIRS: readonly string[] = [];

/** The agent's name in a docked card's words: 「告诉 Claude 换个做法」, 「告诉 Codex …」. */
function agentWord(info: { agent?: string; agentName?: string } | undefined): string {
  return info?.agent && info.agent !== 'claude' ? info.agentName ?? info.agent : 'Claude';
}

/**
 * Once per page, after meta.json arrived: older builds kept the capability defaults in localStorage
 * (`cw.lastFeatures`), which the desktop app loses on every start (its origin changes with the port). Take them
 * over into `ui.featureDefaults` unless meta.json already has a value, then drop the key.
 */
let featuresMigrated = false;
function migrateFeaturesOnce(): void {
  if (featuresMigrated) return;
  featuresMigrated = true;
  let legacy: string | null = null;
  try { legacy = localStorage.getItem(LEGACY_FEATURES_KEY); } catch { return; }
  const st = useStore.getState();
  const r = migrateFeatureDefaults(st.settings[FEATURE_DEFAULTS_KEY], legacy);
  const drop = () => { try { localStorage.removeItem(LEGACY_FEATURES_KEY); } catch { /* storage blocked */ } };
  if (r.write) void st.setSetting(FEATURE_DEFAULTS_KEY, r.value).then(drop, () => { featuresMigrated = false; });
  else if (r.dropLegacy) drop();
}

/**
 * The composer is used in two places: inside an open session (sends to it) and on the welcome screen
 * (creates a session on first send). `welcome` mode carries its own agent / profile / model / effort / mode /
 * cwd state. Layout (spec §5.4): text box, then one row — `+` · project · branch | model · permission · mic · send
 * (ComposerBar). Everything the old row of chips did is still here: attachments, references and the session
 * capabilities in `+` (PlusMenu), the agent, profile, model, effort and 深度编排 in the model menu, the permission
 * modes in PermissionChip, the stats bar behind the context ring (ContextMeter).
 */
/** fast mode's reasons that no switch here can change (another provider, turned off by the environment): no row */
const FAST_NEVER = new Set(['not_first_party', 'disabled_by_env']);

function fastOffText(reason: string): string {
  switch (reason) {
    case 'free': return tr('免费账号没有');
    case 'extra_usage_disabled': return tr('要先开额外用量');
    case 'model_not_allowed': return tr('这个模型没有');
    case 'network_error': return tr('暂时连不上');
    case 'sdk_opt_in_required': case 'preference': return '';
    case 'pending': return tr('检查中…');
    default: return tr('现在不可用');
  }
}

/**
 * `variant: 'bot'`: the box in a 值班 Bot's main conversation — what it runs with is the bot's (its policy decides the
 * permissions), so no model / 子代理 / 强度 / permission chips, no Shift+Tab mode step, and the + menu keeps only what
 * goes into the message (files, folder, a reference, 录屏, 斜杠命令).
 */
export function Composer({ welcome = false, target, disabled = false, visible = true, variant, onProject }: {
  welcome?: boolean; target?: { paneId: string; tileId: string }; disabled?: boolean; visible?: boolean; variant?: 'bot';
  /** the new-conversation page: the folder (and machine: a peer's id, '' = this computer) it is about to start in */
  onProject?: (p: { cwd: string; peer: string }) => void;
}) {
  const bot = variant === 'bot' && !welcome;
  const active = useScopedSession();
  // a bot's conversation: the box speaks to the bot by name, not to 「Claude」
  const botName = useBots((s) => (bot && active ? s.bots.find((b) => b.threadId === active.sessionId)?.name : undefined));
  const ownName = useStore((s) => ownClaudeName(s.auth));
  // this machine's own login through a relay of the user's: the models it set up in settings.json (magpie) — what the
  // menus of its conversations list before one reports the engine's own list, and what its subagents run on
  const relaySetup = useStore((s) => s.auth?.relaySetup);
  const send = useStore((s) => s.send);
  const interrupt = useStore((s) => s.interrupt);
  const setDraft = useStore((s) => s.setDraft);
  const setResume = useStore((s) => s.setResume);
  const setSubagentModel = useStore((s) => s.setSubagentModel);
  const saveDraft = useStore((s) => s.saveDraft);
  const openSession = useStore((s) => s.openSession);
  const sessions = useStore((s) => s.sessions);
  const toast = useStore((s) => s.toast);
  const mobile = useStore((s) => s.mobile);
  // 交给常开机器继续 (stage F1): handed to another machine, read-only here
  const handedOff = useStore((s) => (active ? s.sessionMeta[active.sessionId]?.handedOff : undefined));
  const ta = useRef<HTMLTextAreaElement>(null);
  const statsTrigger = useRef<HTMLButtonElement>(null);
  const [usageOpen, setUsageOpen] = useState(false);
  const draft = useStore(s => !welcome && active ? s.open[active.sessionId]?.draft : undefined);
  const [text, setText] = useState(draft ?? '');
  const [imgs, setImgs] = useState<PendingImage[]>([]);
  const [modelOpen, setModelOpen] = useState(0);
  const [subOpen, setSubOpen] = useState(0);
  const [effortOpen, setEffortOpen] = useState(0);
  const [lastFixed, setLastFixed] = useState<{ scope: string; level: EffortLevel }>();
  const [atts, setAtts] = useState<AttachmentRef[]>([]); // inline text attachments
  // a picture with its words, one chip (the browser's 页面标注): handed over through the store's inbox
  const [bundles, setBundles] = useState<PendingBundle[]>([]);
  // 录屏 (stage E3): finished recordings of this box, uploaded with keyframes on send (the keyframes are taken at once
  // and shown under the chip, each removable: what is sent is what was seen)
  const [recordings, setRecordings] = useState<ComposerRecording[]>([]);
  const [files, setFiles] = useState<DroppedFile[]>([]); // uploaded on send
  const [refs, setRefs] = useState<{ id: string; title: string }[]>([]); // referenced sessions → <session-ref /> markers on send
  const pane = usePaneCtx();
  const [upload, setUpload] = useState<{ done: number; total: number; name: string } | null>(null);
  // 发送前核对权限: the mode the chip of a conversation that is not running shows (set while rendering it), and the
  // short notice when a send was refused because the conversation would really resume in another one
  const shownMode = useRef<PermissionMode | undefined>(undefined);
  // 智能路由: the model this conversation really got last (shown after the strategy on the chip)
  const routed = useStore((s) => (active ? s.routed[active.sessionId] : undefined));
  const [modeNotice, setModeNotice] = useState<{ sid: string; text: string } | null>(null);
  const [palIdx, setPalIdx] = useState(0);
  // Shift+Tab in the empty box: the next permission mode (like the CLI) — set by whichever chip is drawn below
  const permCycle = useRef<(() => void) | null>(null);
  // a session on another machine: uploaded files land on THIS machine's disk, the remote agent can't read
  // their paths — images (sent inline) and pasted text still work
  const remote = !welcome && !!active && !!parsePeerId(active.sessionId);
  // welcome-mode settings: the project the last conversation was started in (spec §5.8), see `initialCwd`
  const workspaces = useStore((s) => s.workspaces);
  const sessionMeta = useStore((s) => s.sessionMeta);
  const [cwd, setCwd] = useState(() => initialCwd({ stored: localStorage.getItem('cw.lastCwd'), sessions, workspaces, meta: sessionMeta }));
  const [wModel, setWModel] = useState(localStorage.getItem('cw.lastModel') || '');
  const settings = useStore((s) => s.settings);
  // an explicit 「新对话默认权限」 (settings, or 「设为新对话的默认…」 in the permission menu) wins over the last one used
  const defaultMode = settings['ui.defaultMode'] as PermissionMode | undefined;
  const [chosenMode, setWMode] = useState<PermissionMode>(() => defaultMode || (localStorage.getItem('cw.lastMode') as PermissionMode) || 'default');
  const modeTouched = useRef(false);
  useEffect(() => { if (welcome && defaultMode && !modeTouched.current) setWMode(defaultMode); }, [welcome, defaultMode]);
  const [wEffort, setWEffort] = useState<EffortLevel | ''>('');
  const [wUltra, setWUltra] = useState(false);
  const [wWorktree, setWWorktree] = useState('');
  // 添加文件夹 on the welcome page: the new conversation's own working directories (sent with session.open)
  const [wDirs, setWDirs] = useState<readonly string[]>(NO_DIRS);
  // 新对话选机器: '' = this computer, 'wsl:<distro>' = a WSL distro, else a federation peer's id (the welcome page only)
  const [wMachine, setWMachine] = useState('');
  const wm = machineOf(wMachine);
  const wPeer = wm.kind === 'peer' ? wm.id : '';
  const wWsl = wm.kind === 'wsl' ? wm.distro : '';
  const [wslDistros, setWslDistros] = useState<WslDistro[]>([]);
  // the start page shows its starters only for a project with no conversation yet (workbench/Welcome.tsx)
  useEffect(() => { if (welcome) onProject?.({ cwd: cwd.trim(), peer: wPeer }); }, [welcome, cwd, wPeer]);
  const [addSsh, setAddSsh] = useState(false);
  const wslOf = (d: string) => wslDistros.find((x) => x.name === d);
  /** the machine menu opened (Windows desktop): the distros, then a check of each as it comes back */
  const loadWsl = (check = true) => {
    if (!desktop || !/win/i.test(desktop.platform ?? '')) return;
    ws.request<{ available: boolean; distros: WslDistro[] }>({ kind: 'wsl.list' }).then((r) => {
      if (!r?.available) { setWslDistros([]); return; }
      setWslDistros((cur) => r.distros.map((d) => cur.find((c) => c.name === d.name && c.claude !== null) ?? d));
      if (check) for (const d of r.distros) ws.request<WslDistro>({ kind: 'wsl.check', distro: d.name }).then((c) => setWslDistros((cur) => cur.map((x) => (x.name === c.name ? c : x)))).catch(() => {});
    }).catch(() => setWslDistros([]));
  };
  // whether there is another computer at all (「本机」 joins the folder only then): the distros' names, once
  useEffect(() => { if (welcome) loadWsl(false); }, [welcome]);
  const installWsl = async (d: string) => {
    const c = await installClaudeInWsl(d).catch((e) => { toast(String(e?.message ?? e)); return null; });
    if (c) setWslDistros((cur) => cur.map((x) => (x.name === c.name ? c : x)));
  };
  // 只聊天: this new conversation only, never a stored default (a default would quietly take the tools from every one)
  const [wChatOnly, setWChatOnly] = useState(false);
  const liveChatOnly = useStore((s) => !!(active && s.sessionMeta[active.sessionId]?.chatOnly));
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  useEffect(() => {
    if (!welcome) return;
    ws.request<PeerInfo[]>({ kind: 'peers.list' }).then((l) => setPeers(Array.isArray(l) ? l : [])).catch(() => setPeers([]));
  }, [welcome]);
  // the 子代理 chip on the welcome page: picked for one provider (another one takes its own default); null = the default
  const [wSub, setWSub] = useState<{ providerId: string; model: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const providers = useStore((s) => s.providers);
  const lastProvider = useRef(localStorage.getItem('cw.lastProvider'));
  const [wProvider, setWProvider] = useState<string>(lastProvider.current || (settings.defaultProviderId as string) || 'claude');
  // picked in the model menu (or connected on send): from then on the choice is the user's, not welcomeProvider's
  const providerPicked = useRef(false);
  const loggedIn = useStore((s) => s.auth?.loggedIn);
  const agents = useStore((s) => s.agents);
  const [wAgent, setWAgent] = useState<AgentKind>((localStorage.getItem('cw.lastAgent') as AgentKind) || 'claude');
  const agent = wAgent !== 'claude' ? agents.find((a) => a.kind === wAgent) : undefined;
  const foreign = !!agent;
  const wKind: AgentKind = foreign ? wAgent : 'claude';
  const agyModes: PermissionMode[] = ['default', 'acceptEdits', 'plan'];
  const wModes = wKind === 'agy' ? agyModes : undefined;
  const wMode = wModes && !wModes.includes(chosenMode) ? 'default' : chosenMode;
  // a remembered profile the chosen agent cannot use (or one since deleted) falls back to the agent's own login
  const engine = useStore((s) => s.engine);
  const gatewayView = useGatewayStatus();
  // unusable right now (official engine, gateway off / group gone) counts as gone too
  const provider = usableProfile(providers, wProvider, { agent: wKind, engine, gatewayGroups: gatewayView.groups, gatewayEnabled: gatewayView.enabled });
  // the agent's own model list: the catalog, or what the agent registry probed when the catalog has none
  const wProviderId = provider ? provider.id : 'claude';
  // a whole pick: switching the new conversation to another provider keeps it
  const wSubModel = subagentModelFor({ recorded: wSub ?? undefined, settings, providerId: wProviderId });
  // (what the agent said it offers this account comes first: the catalog goes stale with every release)
  const wBuiltin = agent && (agent.reportedModels?.length || !modelsFor(agent.kind).length) ? agentModels(agent) : undefined;
  // the same for a conversation of another agent that is running or resumed: its account's own list, not the catalog
  const reportedFor = (kind: string) => {
    const a = kind !== 'claude' ? agents.find((x) => x.kind === kind) : undefined;
    return a?.reportedModels?.length ? agentModels(a) : undefined;
  };
  // providers a Claude conversation could use right now (the model menu's own check; new conversations opened
  // elsewhere — the sidebar's ＋ — choose with the same list, new-conversation.ts)
  const usableIds = useMemo(() => usableProviderIds(providers, { agent: 'claude', engine, gatewayGroups: gatewayView.groups, gatewayEnabled: gatewayView.enabled }), [providers, engine, gatewayView.groups, gatewayView.enabled]);
  const usableKey = usableIds.join(',');
  // nothing picked yet: follow welcomeProvider — the settings, the login check and the list arrive after the first
  // render, and a provider connected on first run (or 设为默认 in settings) has to be in the chip without a reload;
  // a logged-out account is never the default when there is a provider. Picked: kept, unless it became unusable
  // (deleted, or not for this agent) — then its model goes with it, or a relay's model id would be sent to the
  // agent's own login
  useEffect(() => {
    if (!welcome || !providersLoaded(providers)) return;
    const keep = wProvider === 'claude' || !!provider;
    const want = foreign ? (keep ? wProvider : 'claude')
      : providerPicked.current && keep ? wProvider
      : welcomeProvider({ last: providerPicked.current ? null : lastProvider.current, def: settings.defaultProviderId as string | undefined, loggedIn, usable: usableIds });
    if (want === wProvider) return;
    setWProvider(want);
    setWModel('');
    if (want === 'claude') { localStorage.removeItem('cw.lastProvider'); localStorage.removeItem('cw.lastModel'); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [welcome, foreign, wProvider, provider, providers, usableKey, settings.defaultProviderId, loggedIn]);
  // effort is per agent AND per model (Codex alone has `ultra`, Opus/Sonnet 4.6 have no `xhigh`); Claude on a provider,
  // on our engine: every model, native or through the prompt (claudeEffortView)
  const wView = claudeEffortView({ agent: wKind, providers, providerId: wProviderId, model: wModel, reported: agent?.reportedModels, agentDefault: agent?.model || undefined, runtime: provider ? effectiveRuntime(provider, engine) : undefined });
  const wEfforts = wView.levels;
  // a level picked for another model that this one lacks falls back to the default (not sent, not shown)
  const wEffortOk = wEffort && wEfforts.includes(wEffort) ? wEffort : undefined;
  const wUltracode = wView.ultracode;
  // the capabilities (+ menu): one set of defaults for new conversations in meta.json, so every composer on screen
  // (and the next start of the desktop app) sees the same
  const storedFeatures = settings[FEATURE_DEFAULTS_KEY];
  // (a stored default for something this machine cannot do — 操控电脑 off Windows — is left out)
  const canComputer = useStore((s) => s.engine?.computerUse === true);
  const capEnv = useMemo(() => ({ computer: canComputer }), [canComputer]);
  const featDefaults: SessionFeatures = useMemo(() => (isFeatures(storedFeatures) ? usable(storedFeatures, capEnv) : NO_FEATURES), [storedFeatures, capEnv]);
  const metaLoaded = useStore((s) => s.metaLoaded);
  useEffect(() => { if (metaLoaded) migrateFeaturesOnce(); }, [metaLoaded]);
  const setFeatures = (f: SessionFeatures) => { void useStore.getState().setSetting(FEATURE_DEFAULTS_KEY, f).catch((e) => toast(e.message)); };
  const [listening, setListening] = useState(false);
  const recRef = useRef<any>(null);
  // the desktop app has the API but not the recognition service behind it (Electron 44: `network` on every start, mic
  // allowed — phase 2 spec §6): no microphone there rather than one that always fails
  const speechOk = !desktop && typeof window !== 'undefined' && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  const draftKey = welcome ? 'welcome' : active?.sessionId ?? '';

  // welcome draft lives on the server (desktop origin changes with the port)
  useEffect(() => {
    if (!welcome) return;
    void useStore.getState().loadDraft('welcome').then((d) => { if (d) setText((t) => t || d); });
  }, [welcome]);
  // a session draft may arrive after mount (loadHistory → loadDraft); under a docked card those are words from
  // before it (the user's next message), not an answer to it (review M-9)
  useEffect(() => {
    if (draft && !text) {
      setText(draft);
      if (seenRef.current && draft.trim()) setSeen({ carried: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const toggleVoice = () => {
    if (listening) { recRef.current?.stop(); return; }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const rec = new SR();
    rec.lang = dateLocale();
    rec.interimResults = true;
    rec.continuous = true;
    let base = text;
    rec.onresult = (ev: any) => {
      let finalT = '', interim = '';
      for (let i = 0; i < ev.results.length; i++) { const r = ev.results[i]; if (r.isFinal) finalT += r[0].transcript; else interim += r[0].transcript; }
      setText(base + finalT + interim);
    };
    rec.onend = () => { setListening(false); recRef.current = null; };
    rec.onerror = () => { setListening(false); recRef.current = null; };
    recRef.current = rec;
    setListening(true);
    rec.start();
  };
  useEffect(() => () => { recRef.current?.stop?.(); }, []);

  // the list / the projects arrive after the first paint (and the desktop app forgets localStorage every start)
  useEffect(() => {
    if (!cwd) { const c = initialCwd({ stored: null, sessions, workspaces, meta: sessionMeta }); if (c) setCwd(c); }
  }, [sessions, workspaces, sessionMeta]);

  // a starter / the 入门清单 fills this (welcome) composer: text, project, focus (fill.ts); a 值班 Bot's box takes
  // only what names its tile (the profile column's 「编辑」 of a routine)
  const textRef = useRef(text);
  textRef.current = text;
  const fillTile = welcome ? target?.tileId : bot ? pane?.tileId : undefined;
  useEffect(() => {
    if (!fillTile) return;
    const on = (ev: Event) => {
      const d = (ev as CustomEvent<FillDetail>).detail;
      if (bot ? d.tileId !== fillTile : d.tileId && d.tileId !== fillTile) return;
      if (d.cwd) setCwd(d.cwd);
      if (d.text !== undefined) onChange(applyStarter(textRef.current, d.text));
      if (d.text !== undefined || d.focus) requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    };
    window.addEventListener(FILL_EVENT, on);
    return () => window.removeEventListener(FILL_EVENT, on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillTile, bot]);

  // 文件右键 → 添加到对话: this conversation's box takes `@path` (relative to its folder when inside it)
  useEffect(() => {
    if (welcome || !active) return;
    const sid = active.sessionId, cwdNow = active.cwd;
    const on = (ev: Event) => {
      const d = (ev as CustomEvent<MentionDetail>).detail;
      if (d.handled || d.sessionId !== sid || disabled) return;
      d.handled = true;
      setText((cur) => { const next = mentionText(cur, d.path, cwdNow); setDraft(sid, next); return next; });
      requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    };
    window.addEventListener(MENTION_EVENT, on);
    return () => window.removeEventListener(MENTION_EVENT, on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [welcome, active?.sessionId, active?.cwd, disabled]);

  // 页面标注 and the like: attachments handed to this conversation through the store wait there until a composer of
  // it is on screen; the first one that is takes them
  const inbox = useStore((s) => (welcome || !active ? undefined : s.composerInbox[active.sessionId]));
  useEffect(() => {
    if (!inbox?.length || !active || disabled || !visible) return;
    const got = useStore.getState().takeComposerAttachments(active.sessionId);
    if (got.length) setBundles((cur) => [...cur, ...got]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inbox, active?.sessionId, disabled, visible]);

  const autosize = () => {
    if (NATIVE_AUTOSIZE) return; // the CSS sizes it (field-sizing: content)
    const el = ta.current;
    if (!el || !el.clientWidth) return; // hidden / not laid out yet: a bogus scrollHeight would stick
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 280) + 'px';
  };
  useEffect(autosize, [text]);
  // pane resizes / tab switches change the wrap width → re-measure
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    // autosize() changes the observed box itself: run it a frame later, or the browser reports
    // "ResizeObserver loop completed with undelivered notifications" as a console error
    let raf = 0;
    const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(autosize); });
    ro.observe(el);
    return () => { ro.disconnect(); cancelAnimationFrame(raf); };
  }, []);

  useEffect(() => {
    if (welcome) ta.current?.focus();
  }, [welcome]);

  // the / menu (slash.ts): the running process's own list; while it is not running (opened from the list, the welcome
  // page, still starting) what Claude Code would offer in this folder, read from the disk (`slash.list`) — a Claude
  // conversation on this computer only (another agent cannot run Claude's skills, another machine / WSL has its own).
  // /btw is ours (旁聊 over a conversation, never sent to the engine — so not on the welcome page); the engine's own
  // list may carry one too
  const slashQuery = useMemo(() => {
    const m = /^\/(\S*)$/.exec(text);
    return m ? m[1].toLowerCase() : null;
  }, [text]);
  const engineCommands = active?.info?.slashCommands;
  const slashAgent = welcome ? wKind : active?.info?.agent ?? (slashQuery === null ? undefined : sessions.find((x) => x.sessionId === active?.sessionId)?.agent) ?? 'claude';
  const slashCwd = slashQuery === null || slashAgent !== 'claude' || remote || (welcome ? !!(wPeer || wWsl) : !!active?.info?.wsl) ? null : welcome ? cwd.trim() : active?.cwd ?? '';
  const diskCommands = useSlashFallback(slashCwd);
  useEffect(() => setPalIdx(0), [slashQuery]);
  // @ file completion (phase 2 spec §4): the @word at the caret, the project's files matching it (not for a
  // conversation on another machine — its files are there)
  const [caret, setCaret] = useState(0);
  const [atClosed, setAtClosed] = useState<number | null>(null);
  const atRoot = welcome ? (wPeer ? '' : cwd.trim()) : remote ? '' : active?.cwd ?? '';
  const atQuery = atRoot && slashQuery === null ? atQueryAt(text, caret) : null;
  const atOpen = atQuery && atQuery.start !== atClosed ? atQuery : null;
  const [atFiles, setAtFiles] = useState<string[]>([]);
  const [atIdx, setAtIdx] = useState(0);
  // a project with extra folders: those are searched too, their files given as absolute paths (stage C2)
  const atRoots = useMemo(() => (atRoot ? projectRoots(atRoot, workspaces) : []), [atRoot, workspaces]);
  useEffect(() => {
    if (!atOpen) { setAtFiles([]); return; }
    let live = true;
    const t = setTimeout(() => {
      Promise.all(atRoots.map((root, i) => ws.request({ kind: 'fs.findFiles', root, query: atOpen.q, limit: 30 })
        .then((r: any) => ((r.files ?? []) as string[]).map((f) => (i === 0 ? f : joinPath(root, f))))
        .catch(() => [] as string[])))
        .then((lists) => { if (live) { setAtFiles(lists.flat().slice(0, 30)); setAtIdx(0); } });
    }, 80);
    return () => { live = false; clearTimeout(t); };
  }, [atOpen?.start, atOpen?.q, atRoots.join('\u0000')]);
  const pickFile = (file: string) => {
    if (!atOpen) return;
    const r = pickAt(text, atOpen, file);
    onChange(r.text);
    setCaret(r.caret);
    requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(r.caret, r.caret); } });
  };

  const busy = !welcome && !!active && (active.state === 'running' || active.state === 'waiting' || active.state === 'starting');
  const sampling = recordings.some((r) => framesState(r) === 'pending');
  const canSend = !sampling && (text.trim().length > 0 || imgs.length > 0 || atts.length > 0 || bundles.length > 0 || files.length > 0 || refs.length > 0 || recordings.length > 0) && !starting && !upload && !disabled;
  // a permission / question / plan card docked above the box (redesign phase 5): words typed here are its 拒绝理由 /
  // 修改意见 — sending them denies with them (the old card's reason field, same response); an empty Enter presses the
  // card's main button (允许一次 ↵). What exactly Enter does is `dockAction` (review I3: not in a card's first 600 ms,
  // not on key repeat, words from before the card are queued as before, slash commands are sent, a plan wants
  // Ctrl+Enter). Attachments without words are still an ordinary message (queued, never an approval).
  // the question card is in the conversation (stage C1), the others dock; the box keys behave the same for both
  const { dock: dockReq, ask: askReq } = splitPending(active?.pending ?? NO_PENDING_LOCAL);
  const docked = !welcome && !disabled && active ? dockReq ?? askReq : undefined;
  const dockAgent = agentWord(active?.info);
  const hasAttachments = imgs.length > 0 || atts.length > 0 || bundles.length > 0 || files.length > 0 || refs.length > 0 || recordings.length > 0;
  // 插话 takes words only (what the button always sent); attachments and slash commands wait their turn in the queue
  const canSteer = busy && !docked && !!active && canSend && !!text.trim() && !hasAttachments && !isSlashCommand(text);
  const steerNow = () => {
    if (!active) return;
    const t = text;
    setText('');
    setDraft(active.sessionId, '');
    void send(active.sessionId, t, undefined, true).catch((e) => toast(e.message));
  };
  // 下一句提示 (phase 2 spec §2): the engine's guess, grey in the empty box; Tab takes it, Esc / typing puts it away
  const suggestionRaw = useStore((s) => (active ? s.open[active.sessionId]?.conv.suggestion : undefined));
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  const suggestion = !welcome && !disabled && !docked && !busy && !text && !hasAttachments && suggestionRaw && suggestionRaw !== dismissed ? suggestionRaw : undefined;
  const takeSuggestion = () => { if (!suggestion) return; onChange(suggestion); requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(suggestion.length, suggestion.length); } }); };
  const dockScope = pane ? `${pane.paneId}|${pane.tileId}` : 'none';
  // when the card on top came, and whether the box had words then (recorded as it first renders: that is when it shows)
  const seenRef = useRef<DockSeen | null>(null);
  const [, setSeenTick] = useState(0);
  if (docked) {
    if (seenRef.current?.requestId !== docked.requestId) seenRef.current = { requestId: docked.requestId, shownAt: Date.now(), carried: !!text.trim() };
  } else if (seenRef.current) seenRef.current = null;
  const setSeen = (patch: Partial<DockSeen>) => { if (seenRef.current) { seenRef.current = { ...seenRef.current, ...patch }; setSeenTick((n) => n + 1); } };
  // a card that came while this conversation was out of sight (another tab / pane / window in front) shows when it
  // comes into view: its first moments start then (review M-9). Something lying over the conversation counts as out
  // of sight too (review I1): the settings page, the automation page, a phone's bottom drawer, the shortcut sheet, the
  // command palette, an in-app dialog (re-review M-4) — closing one gives the
  // focus back to this box, and the Enter right after it must not answer a card the user never saw
  const autoOver = usePageOpen();
  // the 接一个模型 dialog is a dialog too: an Enter meant for it must not answer a docked card underneath
  const dlgOpen = useDialogStore((s) => s.queue.length > 0);
  const connectOpen = useConnect((s) => !!s.req);
  const addOpen = useAddSource((s) => s.open);
  const dialogOpen = dlgOpen || connectOpen || addOpen;
  const covered = useStore((s) => composerCovered({ settingsOpen: !!s.settingsOpen, automationOpen: autoOver, shortcutsOpen: s.shortcutsOpen, paletteOpen: s.paletteOpen, dialogOpen, mobile: s.mobile, sheetAt: s.sheetAt, dockOpen: s.layout.dock.open, dockTabs: s.layout.dock.tabs.length, inspect: !!s.inspect }));
  const inView = visible && !covered;
  useEffect(() => { if (inView && seenRef.current) setSeen({ shownAt: Date.now() }); }, [inView]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const on = () => { if (document.visibilityState === 'visible' && seenRef.current) setSeen({ shownAt: Date.now() }); };
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  // an Enter the card did not take, said on the card for a moment (and announced: its status line, review M-6)
  const [enterNote, setEnterNote] = useState<{ requestId: string; why: DockWhy } | null>(null);
  useEffect(() => {
    if (!enterNote) return;
    const t = setTimeout(() => setEnterNote(null), 3000);
    return () => clearTimeout(t);
  }, [enterNote]);
  const dockClick = docked ? dockAction(docked, { text, attachments: hasAttachments, seen: seenRef.current, now: Date.now() }) : 'send';
  // words from before the card that an Enter queued: the card offers a button to answer with them instead, while
  // that message is still waiting in the queue (sent already → nothing to take back)
  const queuedOffer = docked && !docked.acp && seenRef.current?.queued && active?.queue.some((q) => q.id === seenRef.current?.queued?.id) ? seenRef.current.queued : undefined;
  const dockNote = !docked ? undefined
    : enterNote?.requestId === docked.requestId && !text.trim() ? DOCK_ENTER_IGNORED[enterNote.why]
    : dockClick === 'blocked' ? DOCK_BLOCKED
    : seenRef.current?.carried && text.trim() && !isSlashCommand(text) ? DOCK_CARRIED
    : queuedOffer && !text.trim() ? DOCK_REQUEUED[dockKind(docked)]
    : undefined;
  // the question card is in the conversation: it shows (and announces) this note itself (C-U2)
  const askNoteKey = docked && !dockReq && askReq ? primaryKey(dockScope, askReq.requestId) : null;
  useEffect(() => {
    if (!askNoteKey) return;
    setAskNote(askNoteKey, dockNote);
    return () => setAskNote(askNoteKey, undefined);
  }, [askNoteKey, dockNote]);

  const addRef = (d: { id: string; title: string }) => {
    setRefs((r) => (r.some((x) => x.id === d.id) ? r : [...r, d]));
    ta.current?.focus();
  };
  // "引用到输入框" from a session menu: only the composer of the focused pane's front tile takes it
  useEffect(() => {
    const on = (ev: Event) => {
      const d = (ev as CustomEvent<ReferenceDetail>).detail;
      if (d.handled || !pane || disabled) return;
      const g = activeGroup(useStore.getState().layout);
      const p = g.panes[pane.paneId];
      if (g.focusedPaneId !== pane.paneId || !p || (p.activeTileId ?? p.tiles[0]?.id) !== pane.tileId) return;
      if (!welcome && active?.sessionId === d.id) { d.reason = tr('不能引用这个对话自己'); return; }
      d.handled = true;
      addRef({ id: d.id, title: d.title });
    };
    window.addEventListener(REFERENCE_EVENT, on);
    return () => window.removeEventListener(REFERENCE_EVENT, on);
  }, [pane?.paneId, pane?.tileId, active?.sessionId, welcome, disabled]);
  /** the typed text plus one marker per referenced session (the server expands them into briefings) */
  const withRefs = (t: string) => (refs.length ? `${t}${t ? '\n\n' : ''}${refs.map((r) => sessionRefMarker(r.id, r.title)).join('\n')}` : t);

  const onChange = (v: string) => {
    setText(v);
    if (active && !welcome) setDraft(active.sessionId, v);
    if (draftKey) saveDraft(draftKey, v);
    // words from before the card stay 「from before」 while the user keeps writing them; once the box is empty,
    // whatever is typed next is typed with the card in view (an answer to it)
    const s = seenRef.current;
    if (s?.carried && !v.trim()) setSeen({ carried: false });
  };
  // 右键 → 引用到输入框 (quote.ts): the same composer as for REFERENCE_EVENT above takes the selection as `> …`
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // When the client couldn't start, the question is still in the local transcript. Only this
  // window's most recent send can be put back, and only into an empty box. Never resend on login.
  const recoverable = !welcome && !remote && !disabled && !text && !hasAttachments && !upload && !listening
    && active?.info?.agent === 'agy' && active.state === 'error' && active.lastSent
    && active.lastSent.id === active.conv.items.at(-1)?.id ? active.lastSent : undefined;
  const restoreQuestion = () => {
    if (!recoverable || textRef.current) return;
    const parsed = decodeAttachments(recoverable.text);
    const sessions = parsed.attachments.flatMap((a) => a.kind === 'session' && a.sessionId ? [{ id: a.sessionId, title: a.name }] : []);
    // Rebuild only a suffix added by withRefs. A literal example of a marker in the text stays text.
    const suffix = sessions.map((s) => sessionRefMarker(s.id, s.title)).join('\n');
    const split = !!suffix && recoverable.text === (parsed.text ? parsed.text + '\n\n' : '') + suffix;
    onChange(split ? parsed.text : recoverable.text);
    if (split) setRefs(sessions);
    setImgs((recoverable.images ?? []).map((im) => ({ ...im, url: `data:${im.mediaType};base64,${im.data}` })));
    setAtts(recoverable.attachments ?? []);
    ta.current?.focus();
  };
  // A group reply is staged as a quote in one private bot's composer. Only the user can send it.
  const roomQuote = useBots((s) => bot && active && s.roomQuote?.sessionId === active.sessionId ? s.roomQuote : undefined);
  useEffect(() => {
    if (!roomQuote || !visible || disabled || roomQuote !== useBots.getState().roomQuote) return;
    useBots.setState({ roomQuote: undefined });
    onChangeRef.current(withQuote(textRef.current, roomQuote.text));
    requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  }, [roomQuote, disabled, visible]);
  useEffect(() => {
    const on = (ev: Event) => {
      const d = (ev as CustomEvent<QuoteDetail>).detail;
      if (d.handled || !pane || disabled) return;
      const g = activeGroup(useStore.getState().layout);
      const p = g.panes[pane.paneId];
      if (g.focusedPaneId !== pane.paneId || !p || (p.activeTileId ?? p.tiles[0]?.id) !== pane.tileId) return;
      d.handled = true;
      onChangeRef.current((d.plain ? withLine : withQuote)(textRef.current, d.text));
      requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    };
    window.addEventListener(QUOTE_EVENT, on);
    return () => window.removeEventListener(QUOTE_EVENT, on);
  }, [pane?.paneId, pane?.tileId, disabled]);

  /** Upload dropped files for `sessionId` and return attachment refs. */
  const uploadAll = async (sessionId: string): Promise<AttachmentRef[]> => {
    const out: AttachmentRef[] = [];
    const folders = new Set<string>();
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      setUpload({ done: i, total: files.length, name: f.rel });
      const r = await uploadAttachment(sessionId, f.file, f.rel);
      const top = f.rel.includes('/') ? f.rel.split('/')[0] : null;
      if (top) {
        if (!folders.has(top)) { folders.add(top); out.push({ kind: 'folder', name: top, path: attachmentFolderPath(r.path, f.rel, top), size: undefined }); }
      } else out.push({ kind: f.file.type.startsWith('image/') ? 'image' : 'file', name: f.file.name, path: r.path, size: r.size });
    }
    setUpload(null);
    return out;
  };

  /** send the box's words as the docked card's deny reason (拒绝理由 / 修改意见 / 不回答问题) and clear the box */
  const denyDocked = () => {
    if (!docked) return;
    void useStore.getState().respondPermission(docked.requestId, denyResponse(docked, text));
    onChange('');
  };
  /** the card's 「改用排队的这段话拒绝」: take the queued message back and answer the card with its words */
  const denyQueued = () => {
    const s = seenRef.current;
    if (!docked || !active || !s?.queued) return;
    setSeen({ queued: undefined });
    const q = useStore.getState().recall(active.sessionId, s.queued.id);
    if (!q) { toast(tr('那段话已经发出去了')); return; }
    void useStore.getState().respondPermission(docked.requestId, denyResponse(docked, q.text));
  };

  /** a phone: a tick under the finger as a message leaves the box (UI refresh §8 触感) */
  const sendTick = () => { if (useStore.getState().mobile) haptic('tap'); };

  // Two visible welcome pages or copies of one conversation must never both receive the same capture.
  const recTarget = `draft:${dockScope}:${welcome ? 'welcome' : active?.sessionId ?? ''}`;
  useEffect(() => onScreenshot(recTarget, (image) => setImgs((cur) => [...cur, image])), [recTarget]);
  useEffect(() => onRecorded((r) => {
    if (r.target !== recTarget) return;
    setRecordings((cur) => [...cur, r]);
  }), [recTarget]);
  /** each recording: the video uploaded into the conversation's folder, its keyframes as pictures, a line saying so */
  const sendRecordings = async (sid: string, recs: ComposerRecording[]) => {
    const images: { mediaType: string; data: string }[] = [];
    const refs2: AttachmentRef[] = [];
    const lines: string[] = [];
    let failedFrames = false;
    for (const r of recs) {
      const up = await uploadAttachment(sid, r.blob, `recordings/rec-${r.start}.${r.ext}`);
      refs2.push({ kind: 'file', name: tr('录屏 {d}.{ext}', { d: fmtDuration(r.ms), ext: r.ext }), path: up.path, size: up.size });
      // The visible frames are final. Never sample a second time after the user removes a frame.
      const frames = r.frames ?? [];
      if (r.framesFailed) failedFrames = true;
      lines.push(frames.length ? tr('（附了一段录屏，视频在 {path}；下面的图片是从里面挑的关键帧）', { path: up.path }) : tr('（附了一段录屏，视频在 {path}）', { path: up.path }));
      images.push(...frames);
    }
    if (failedFrames) toast(tr('没能从录屏里取出图片，只发了视频的位置'));
    return { images, atts: refs2, prefix: lines.join('\n') };
  };
  const withPrefix = (prefix: string, body: string) => (prefix ? (body ? `${prefix}\n${body}` : prefix) : body);

  // Sending replaces the welcome tile and its textarea. Continue in its successor only
  // if it is still in front and no menu, dialog, other pane or field took the focus.
  const continueHere = (id: string) => {
    if (!target || mobile) return;
    requestAnimationFrame(() => {
      const s = useStore.getState();
      if (s.mobile || document.activeElement !== document.body) return;
      const g = activeGroup(s.layout);
      const p = g.panes[target.paneId];
      const t = p?.tiles.find((x) => x.id === target.tileId);
      if (!p || t?.kind !== 'chat' || g.focusedPaneId !== target.paneId || (p.activeTileId ?? p.tiles[0]?.id) !== t.id || t.sessionId !== id) return;
      const el = document.querySelector<HTMLTextAreaElement>(`.pane.focused[data-pane-id="${CSS.escape(target.paneId)}"] .composer[data-session="${CSS.escape(id)}"] .composer-box textarea`);
      if (el?.getClientRects().length && !el.closest('[inert], [hidden]')) el.focus({ preventScroll: true });
    });
  };
  const doSend = async () => {
    if (!canSend) return;
    if (welcome && wChatOnly && (wPeer || wWsl || !supportsChatOnly(wKind))) {
      toast(tr('当前选择无法关闭所有工具，请选本机的 Claude，或者手动关闭「只聊天」。'));
      return;
    }
    const act = docked ? dockAction(docked, { text, attachments: hasAttachments, seen: seenRef.current, now: Date.now() }) : 'send';
    if (act === 'deny') { denyDocked(); return; }
    if (act === 'blocked') { toast(DOCK_BLOCKED); return; }
    if (act !== 'send') return;
    // 旁聊: /btw opens the side chat over this conversation (and asks, if there is a question) — nothing is sent
    const btw = parseBtw(text);
    if (btw !== null && active && !welcome) { openSideChat(active.sessionId, btw || undefined); setText(''); setDraft(active.sessionId, ''); return; }
    // words from before the card go out as an ordinary (queued) message; the card then offers to take them back
    const requeue = !!docked && !docked.acp && !!seenRef.current?.carried && !hasAttachments && !imgs.length && !isSlashCommand(text);
    const shortcut = parsePersistent(text);
    if (shortcut) {
      if (!persistentControl) {
        // A user or plugin command of the same name is still usable on another agent.
        if (!commands.some(c => c.name === 'persistent')) { toast(tr('当前模型不支持 Persistent。请选择支持该模式的 GPT 或 Codex 模型。')); return; }
      } else {
        if (busy || swapping || docked) { toast(tr('请等当前任务结束后再切换 Persistent。')); return; }
        const level = shortcut.enable ? 'persistent' : persistentControl.restore;
        if (shortcut.enable !== persistentControl.on) {
          if (liveOk) {
            // The task must never start in the old mode after a failed or delayed switch.
            setStarting(true);
            try {
              await ws.request({ kind: 'session.setEffort', sessionId: active!.sessionId, effort: level });
              persistentControl.remember(level);
            } catch (e: any) { toast(e.message); return; }
            finally { setStarting(false); }
            if (ta.current?.value !== text) return;
          } else persistentControl.change(level);
        }
        if (!shortcut.prompt) { onChange(''); return; }
      }
    }
    const t = shortcut && persistentControl ? shortcut.prompt : text;
    if (!shortcut && /^\/goal\s+\S/.test(t.trim())) {
      // the text stays: the user may still want to send it as a plain message, or copy it over there
      if (remote) { toast(REMOTE_GOAL); return; }
      const objective = t.trim().replace(/^\/goal\s+/, '');
      const cwdFor = welcome ? cwd.trim() : active?.cwd ?? '';
      if (!cwdFor) { toast(tr('先选一个项目文件夹')); return; }
      try {
        const g = await ws.request<{ id: string }>({ kind: 'goals.create', objective, cwd: cwdFor, permissionMode: welcome ? wMode : (active?.info?.permissionMode ?? 'acceptEdits'), agent: welcome ? (foreign ? wAgent : undefined) : (active?.info?.agent && active.info.agent !== 'claude' ? active.info.agent : undefined) });
        const started = await ws.request<{ sessionId?: string }>({ kind: 'goals.start', id: g.id });
        onChange(''); // also clears the persisted draft, or the /goal line comes back on reopen
        // the goal runs in a conversation of its own (goals.create takes no conversation): open it here, where its bar
        // (目标 · 第 N 轮 · 查看) shows — otherwise nothing on screen says where it went (review 5 M6); with its folder:
        // the list does not have it yet, and a later resume must not start in the wrong place
        if (started?.sessionId) void useStore.getState().loadHistory(started.sessionId, { cwd: cwdFor });
        // its progress: the right panel's 目标 on a desktop (brought to the front even when it is a tab behind another
        // one). A phone keeps that conversation in front — its bar's 查看 opens the automation page's 目标 tab
        // (showGoals, review 7 M11); with no conversation to show, the page opens right away
        const phone = useStore.getState().mobile;
        if (!phone || !started?.sessionId) showGoals();
        toast(started?.sessionId ? tr('目标已创建，在新对话里运行') : tr('目标已创建并启动，进度在「目标」里'), true);
      } catch (e: any) { toast(e.message); }
      return;
    }
    const im = imgs.map(({ mediaType, data }) => ({ mediaType, data }));
    if (welcome) {
      if (!cwd.trim()) return toast(tr('请先选择项目文件夹'));
      if (wPeer) return void startOnPeer();
      if (wWsl) return void startOnWsl();
      let providerId = provider ? provider.id : 'claude';
      let model = wModel || undefined;
      const persistentTask = shortcut?.enable && !!persistentControl;
      let effort: EffortLevel | undefined = persistentTask ? 'persistent' : wEffortOk;
      // the Claude account is logged out: this would only come back as 「Not logged in」 — connect a model (or pick
      // one already added) and the message goes out on it; closing the dialog keeps the text (the same ask as every
      // other way into a new conversation, new-conversation.ts)
      const ready = await withUsableModel({ providerId, model, agent: foreign ? wAgent : undefined }, 'send');
      if (!ready) return;
      if (ready.providerId !== providerId) {
        if (persistentTask) { toast(tr('来源已更换，请重新选择支持 Persistent 的模型再发送。')); return; }
        providerPicked.current = true;
        setWProvider(ready.providerId);
        setWModel('');
        providerId = ready.providerId;
        model = undefined;
        effort = undefined;
      }
      sendTick();
      setStarting(true);
      try {
        localStorage.setItem('cw.lastCwd', cwd);
        localStorage.setItem('cw.lastModel', model ?? '');
        localStorage.setItem('cw.lastMode', wMode);
        localStorage.setItem('cw.lastProvider', providerId);
        localStorage.setItem('cw.lastAgent', wAgent);
        if (wAgent !== 'claude' && !agent) throw new Error(tr('选中的 agent 已不可用'));
        const id = await openSession({ cwd: cwd.trim(), model, permissionMode: wMode, effort, ultracode: !persistentTask && wUltracode && wUltra ? true : undefined, subagentModel: foreign ? undefined : wSubModel, worktree: wWorktree || undefined, providerId, features: wChatOnly ? { chatOnly: true } : foreign ? {} : featDefaults, agent: foreign ? wAgent : undefined, ...(wDirs.length && !dirsWhy ? { extraDirs: [...wDirs] } : {}) }, target);
        continueHere(id);
        setWChatOnly(false);
        setWDirs(NO_DIRS); // they are that conversation's now (its 环境 card lists them)
        // what is asked for anew for every conversation (操控电脑) is off again for the next one
        if (!foreign && isFeatures(storedFeatures) && afterStart(storedFeatures) !== storedFeatures) setFeatures(afterStart(storedFeatures));
        const uploaded = files.length ? await uploadAll(id) : [];
        const recs = recordings;
        const rec = recs.length ? await sendRecordings(id, recs) : { images: [], atts: [], prefix: '' };
        setRecordings([]);
        await send(id, withPrefix(rec.prefix, withRefs(t)), [...im, ...rec.images], false, [...atts, ...uploaded, ...rec.atts]);
        setRefs([]);
        setWSub(null); // a pick here is for that conversation; the next one starts on the default again
        saveDraft('welcome', '');
      } catch (e: any) {
        toast(e.message);
      }
      setStarting(false);
      setUpload(null);
      return;
    }
    if (!active) return;
    sendTick();
    setText('');
    // the box is empty now: what comes next is typed with the card in view — and its first moments start again, so
    // an Enter right after this one (a double press) does not answer the card (review M-3)
    if (docked && seenRef.current) setSeen({ carried: false, shownAt: Date.now() });
    setImgs([]);
    setAtts([]);
    setBundles([]);
    setRefs([]);
    setRecordings([]);
    setDraft(active.sessionId, '');
    const sentImgs = imgs, sentAtts = atts, sentBundles = bundles, sentRefs = refs, sentRecs = recordings;
    const full = withRefs(t);
    // a 页面标注 goes as its picture (after the pasted ones) and its words as a text attachment
    const parts = bundles.map(bundleParts);
    let uploaded: AttachmentRef[];
    let rec: { images: { mediaType: string; data: string }[]; atts: AttachmentRef[]; prefix: string } = { images: [], atts: [], prefix: '' };
    try {
      uploaded = files.length ? await uploadAll(active.sessionId) : [];
      if (sentRecs.length) rec = await sendRecordings(active.sessionId, sentRecs);
    } catch (e: any) {
      // nothing was sent: put the message back instead of silently dropping what the user typed
      toast(e.message);
      setUpload(null);
      setText((cur) => cur || t);
      if (t) setDraft(active.sessionId, t);
      setImgs((cur) => (cur.length ? cur : sentImgs));
      setAtts((cur) => (cur.length ? cur : sentAtts));
      setBundles((cur) => (cur.length ? cur : sentBundles));
      setRefs((cur) => (cur.length ? cur : sentRefs));
      setRecordings((cur) => (cur.length ? cur : sentRecs));
      return;
    }
    try {
      setFiles([]);
      const sid = active.sessionId;
      const before = useStore.getState().open[sid]?.queue.length ?? 0;
      setModeNotice(null);
      await send(sid, withPrefix(rec.prefix, full), [...im, ...parts.map((p) => p.image), ...rec.images], false, [...atts, ...parts.map((p) => p.text), ...uploaded, ...rec.atts], { expectMode: shownMode.current });
      if (requeue && seenRef.current?.requestId === docked?.requestId) {
        const q = useStore.getState().open[sid]?.queue ?? [];
        const mine = q.length > before ? q[q.length - 1] : undefined;
        setSeen({ carried: false, queued: mine && mine.text === full ? { id: mine.id, text: mine.text } : undefined });
      }
    } catch (e: any) {
      if (e instanceof ModeChangedError) {
        // nothing was sent: the draft comes back, the chip already shows the real mode, and a line under the box says so
        setUpload(null);
        setModeNotice({ sid: active.sessionId, text: e.message });
        setText((cur) => cur || t);
        if (t) setDraft(active.sessionId, t);
        setImgs((cur) => (cur.length ? cur : sentImgs));
        setAtts((cur) => (cur.length ? cur : sentAtts));
        setRefs((cur) => (cur.length ? cur : sentRefs));
        setRecordings((cur) => (cur.length ? cur : sentRecs));
        setBundles((cur) => (cur.length ? cur : sentBundles));
        return;
      }
      toast(e.message);
      setUpload(null);
      // a 页面标注 that did not go is not lost: back in the box (its picture exists nowhere else)
      setBundles((cur) => (cur.length ? cur : sentBundles));
    }
  };

  const pickCmd = (name: string) => {
    setText(`/${name} `);
    ta.current?.focus();
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestion && !imeComposing(e.nativeEvent)) {
      // Tab or → (the official keys); → only does it while the box is empty, which is when the suggestion shows
      if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowRight' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey)) { e.preventDefault(); takeSuggestion(); return; }
      if (e.key === 'Escape') { e.preventDefault(); setDismissed(suggestion); return; }
    }
    if (e.key === 'Tab' && e.shiftKey && !text && !imeComposing(e.nativeEvent) && permCycle.current) { e.preventDefault(); permCycle.current(); return; }
    // Ctrl+U: 添加文件或图片, the official key (the + menu's first row)
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyU' && !remote && !disabled) { e.preventDefault(); fileInput.current?.click(); return; }
    if (atOpen && atFiles.length && !imeComposing(e.nativeEvent)) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setAtIdx((i) => (i + 1) % atFiles.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setAtIdx((i) => (i - 1 + atFiles.length) % atFiles.length); return; }
      // Enter picks only once something was typed after @ (a lone @ then Enter is a message); Tab always picks
      // Enter takes a file only when it really is what was typed (its path has the letters together) or one was picked
      // with the arrows — `ping @team` + Enter sends, it does not become a file that happens to have t-e-a-m in order
      const pick = atFiles[Math.min(atIdx, atFiles.length - 1)];
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && atOpen.q && (atIdx > 0 || pick.toLowerCase().includes(atOpen.q.toLowerCase())))) { e.preventDefault(); pickFile(pick); return; }
      if (e.key === 'Escape') { e.preventDefault(); setAtClosed(atOpen.start); return; }
    }
    if (matches.length && slashQuery !== null && !imeComposing(e.nativeEvent)) {
      // ↑ ↓ walk the rows across the groups (round); Tab / Enter take the selected one — Enter sends instead when the box
      // already names it (`/compact` + Enter runs it)
      if (e.key === 'ArrowDown') { e.preventDefault(); setPalIdx((palSel + 1) % matches.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setPalIdx((palSel - 1 + matches.length) % matches.length); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !typedExactly(text, matches[palSel]))) { e.preventDefault(); pickCmd(matches[palSel].cmd.name); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !imeComposing(e.nativeEvent)) {
      e.preventDefault();
      if (docked) {
        // (an Enter reaching the box while something covers it: the card is not on screen, so it is in its first moments)
        const seen = inView || !seenRef.current ? seenRef.current : { ...seenRef.current, shownAt: Date.now() };
        const { act, why } = dockDecide(docked, { text, attachments: hasAttachments, seen, now: Date.now(), enter: { repeat: e.repeat, ctrl: e.ctrlKey || e.metaKey } });
        // an empty box under a docked card: Enter is the card's main button (允许一次 ↵ / 提交回答; a plan: Ctrl+Enter)
        if (act === 'primary') { runDockPrimary(primaryKey(dockScope, docked.requestId)); return; }
        if (act === 'ignore') { if (why) setEnterNote({ requestId: docked.requestId, why }); return; }
      }
      // Ctrl+Enter while a turn runs: 插话 (the official app's second key; Enter keeps queueing — the docked cards build on it)
      if ((e.ctrlKey || e.metaKey) && canSteer) { steerNow(); return; }
      void doSend();
    }
    if (e.key === 'Escape' && busy && active) void interrupt(active.sessionId);
  };

  const addImages = async (list: Iterable<File | Blob>, names?: string[]) => {
    let i = 0;
    for (const f of list) {
      if (!f.type.startsWith('image/')) { i++; continue; }
      const img = await compressImage(f, names?.[i] ?? (f as File).name);
      setImgs((s) => [...s, img]);
      i++;
    }
  };

  /** Files from the system — dropped, or pasted (paste-files.ts) — the same way: lone pictures go in as pictures, the
   *  rest is uploaded on send (not to a conversation on another machine: its agent cannot read this disk) */
  const takeDropped = ({ files: dropped, folders, truncated }: ExpandedFiles) => {
    const { images, rest } = splitDropped(dropped);
    if (images.length) void addImages(images.map((d) => d.file), images.map((d) => d.file.name));
    if (rest.length && remote) { toast(REMOTE_ATTACH); return; }
    if (rest.length) setFiles((s) => [...s, ...rest].slice(0, 500));
    if (folders.length) toast(tr('已附加文件夹 {folders}（{restCount} 个文件{v}）', { folders: folders.join(', '), restCount: rest.length, v: truncated ? tr('，已截断到 500') : '' }), true);
  };
  /** a paste's files sorted out: what a drop would give, folders (desktop app) by their path — nothing uploaded */
  const takePasted = (r: PasteResult) => {
    takeDropped(r.dropped);
    if (r.refs.length) {
      if (remote) toast(REMOTE_ATTACH);
      else setAtts((s) => addPathRefs(s, r.refs));
    }
    if (r.unreadable.length) toast(tr('读不到粘贴进来的 {names}，请把它拖进来', { names: r.unreadable.join(', ') }));
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (disabled) return;
    // copied files / folders (Explorer, Finder) or a screenshot: like a drop; words (Office's too) stay words
    const snap = snapshotPaste(e.clipboardData, desktop);
    const plan = planPaste(snap, !!desktop?.clipboardFiles);
    if (plan === 'files' || plan === 'ask') {
      if (plan === 'files') e.preventDefault();
      void resolvePaste(snap.items, desktop).then(takePasted, (err) => toast(String(err?.message ?? err)));
      return;
    }
    const t = snap.text;
    if (plan === 'text' && isLongPaste(t)) {
      e.preventDefault();
      setAtts((s) => [...s, pasteAsAttachment(t)]);
      toast(tr('长文本已作为附件（{tCount} 字符）', { tCount: t.length }), true);
    }
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    if (disabled) return;
    // 文件树 → 对话: a file / folder from the tree is a path on this disk — `@path`, like 添加到对话 (nothing uploads)
    const treePaths = filePayload(e.dataTransfer);
    if (treePaths.length) {
      e.stopPropagation();
      if (welcome) setText((cur) => treePaths.reduce((t, p) => mentionText(t, p, cwd), cur));
      else if (!active) return;
      else if (remote) { toast(REMOTE_ATTACH); return; }
      else {
        const sid = active.sessionId, cwdNow = active.cwd;
        setText((cur) => { const next = treePaths.reduce((t, p) => mentionText(t, p, cwdNow), cur); setDraft(sid, next); return next; });
      }
      requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
      return;
    }
    takeDropped(await expandDataTransfer(e.dataTransfer));
  };
  const fileInput = useRef<HTMLInputElement>(null);

  // 新对话选机器: a conversation on another computer starts there with that computer's own model and settings — this
  // one's providers / models / capabilities mean nothing there. Files on this disk cannot go (images can).
  const pickMachine = (v: string) => {
    setWMachine(v);
    const m = machineOf(v);
    if (m.kind === 'wsl') {
      // its own folders: the ones its conversations used, else its home as Windows reaches it
      const home = wslOf(m.distro)?.home;
      setCwd(wslDirs(m.distro)[0] ?? (home ? wslToWin(home, m.distro) : ''));
      return;
    }
    const id = m.kind === 'peer' ? m.id : '';
    const mine = sessions.filter((s) => (id ? s.peer?.id === id : !s.peer)).map((s) => s.cwd).filter(Boolean);
    setCwd(id ? mine[0] ?? '' : initialCwd({ stored: localStorage.getItem('cw.lastCwd'), sessions, workspaces, meta: sessionMeta }));
  };
  const wslDirs = (d: string) => [...new Set(sessions.filter((s) => { const e = sessionMeta[s.sessionId]?.env; return e?.kind === 'wsl' && e.distro === d; }).map((s) => s.cwd).filter(Boolean))].slice(0, 8);
  // a WSL conversation: the distro's own claude and login — no provider, no files from this disk (images can go)
  const startOnWsl = async () => {
    if (wslOf(wWsl)?.claude === false) { toast(tr('{d} 里没装 Claude Code：在选机器菜单里点「在 WSL 里安装」', { d: wWsl })); return; }
    if (files.length || atts.length) { toast(REMOTE_ATTACH); return; }
    const t = text.trim();
    if (!t && !imgs.length) return;
    sendTick();
    setStarting(true);
    try {
      const id = await openSession({ cwd: cwd.trim(), env: { kind: 'wsl', distro: wWsl }, permissionMode: wMode, worktree: wWorktree || undefined }, target);
      continueHere(id);
      await send(id, withRefs(t), imgs.map(({ mediaType, data }) => ({ mediaType, data })), false, []);
      setRefs([]);
      saveDraft('welcome', '');
    } catch (e: any) {
      toast(String(e?.message ?? e));
    }
    setStarting(false);
  };
  const startOnPeer = async () => {
    if (files.length || atts.length) { toast(REMOTE_ATTACH); return; }
    const t = text.trim();
    if (!t && !imgs.length) return;
    sendTick();
    setStarting(true);
    try {
      const id = await openSession({ peer: wPeer, cwd: cwd.trim(), permissionMode: wMode, worktree: wWorktree || undefined }, target);
      continueHere(id);
      await send(id, withRefs(t), imgs.map(({ mediaType, data }) => ({ mediaType, data })), false, []);
      setRefs([]);
      saveDraft('welcome', '');
    } catch (e: any) {
      toast(String(e?.message ?? e));
    }
    setStarting(false);
  };
  // the project chip's 打开文件夹…: the recent projects are in the menu already, so the dialog is for another one — it
  // opens in the folder the current project is in, listing it with its siblings (projects usually sit side by side;
  // VS Code's Open Folder does the same): a sibling is one click, the current project's subfolders one double-click
  const pickDir = async () => {
    const p = await pickFolder({ start: parentDir(cwd) || undefined }).catch((e) => { toast((e as Error).message); return null; });
    if (p) setCwd(p);
  };

  // live controls
  const info = active?.info;
  const liveOk = !welcome && active && active.state !== 'history' && active.state !== 'closed' && active.state !== 'error' && info;
  // the model's own capability flags decide the ladder; fall back to the catalog for agents that don't report
  const liveModel = info?.models?.find((m) => m.value === info?.model);
  const liveEfforts: EffortLevel[] = liveModel?.supportedEffortLevels?.length
    ? liveModel.supportedEffortLevels
    : liveModel?.supportsEffort === false ? [] : effortLevels(info?.agent ?? 'claude', info?.model ?? undefined);
  const setMode = (mode: PermissionMode) => active && ws.request({ kind: 'session.setPermissionMode', sessionId: active.sessionId, mode }).catch((e) => toast(e.message));
  // the unified model menu inside a session: same profile → setModel; another profile → the invisible
  // restart of session.setProvider, started directly on the picked model; another agent → the hand-over
  const [swapping, setSwapping] = useState(false);
  const liveAgent: AgentKind = info?.agent ?? 'claude';
  // a conversation not running yet has no info: its agent comes from the list — except one that goes on in Claude
  // (DeepSeek Harness): its chips are Claude's, on what a new conversation would use until one is picked
  const listed = sessions.find((s) => s.sessionId === active?.sessionId);
  const inClaude = !info && !!listed?.caps?.continueInClaude;
  const sessionAgent: AgentKind = info?.agent ?? (inClaude ? 'claude' : listed?.agent) ?? 'claude';
  // the permission chip of a conversation that is not running: ask the server what the next send will really run in
  // (its record, else 新对话默认权限 — on the machine the conversation is on), again whenever this window's copy of the
  // record or the default changes; the chip shows that over the window's own guess (2026-10-26 QA)
  const resumeSid = !welcome && active && !liveOk && !inClaude ? active.sessionId : undefined;
  const serverMode = useStore((s) => (resumeSid ? s.resumeModes[resumeSid] : undefined));
  const loadResumeMode = useStore((s) => s.loadResumeMode);
  const copiedMode = resumeSid ? sessionMeta[resumeSid]?.permissionMode : undefined;
  useEffect(() => { if (resumeSid) void loadResumeMode(resumeSid); }, [resumeSid, active?.state, copiedMode, defaultMode, loadResumeMode]);
  const liveProvider = info?.providerId && info.providerId !== 'claude' ? info.providerId : 'claude';
  // a conversation already going with nothing to send on (spec 2026-10-26 §2.4): the Claude account logged out, or
  // its profile deleted since — the 添加来源 line shows over the box (on this machine's Claude conversations only)
  // The warning, model chip and next send must agree, including an unsent choice on an imported conversation.
  const cont = inClaude && active ? sessionMeta[active.sessionId]?.continuedAs : undefined;
  const nextPick = active && !welcome && !liveOk && !disabled && active.state !== 'starting'
    ? resumeView(active, !inClaude ? sessionMeta[active.sessionId] : cont ? sessionMeta[cont] ?? {} : { providerId: (settings.defaultProviderId as string | undefined) || 'claude' }, remote ? undefined : defaultMode, inClaude ? undefined : serverMode)
    : undefined;
  const convProvider = nextPick?.providerId ?? liveProvider;
  // the status strip's 「not logged in」 chip already offers 添加来源 (and resends): then only it shows
  const stripAsks = useStore((s) => (active ? noLoginChipShown(s.open[active.sessionId]) : false));
  const liveNoSource = (liveOk || nextPick) && !welcome && !!active && !remote && !disabled && sessionAgent === 'claude' && !stripAsks
    && (convProvider === 'claude' ? needsModel({ provider: 'claude', foreignAgent: false, loggedIn }) : providers.length > 0 && !providers.some((p) => p.id === convProvider)); // (an empty list may just not be loaded yet)
  const liveAgentDefault = liveAgent !== 'claude' ? agents.find((a) => a.kind === liveAgent)?.model || undefined : undefined;
  // the account's default model by name for a chip with no model (final review §9 #2): this conversation's CLI says
  // it (its own login only), else the one remembered from the last conversation that did
  const accountDefault = useAccountDefault(liveAgent === 'claude' && liveProvider === 'claude' ? info?.models : undefined);
  /** false = nothing happened (refused / cancelled / failed): the menu then does not record it as recent */
  const pickLive = async (it: ModelMenuItem): Promise<boolean> => {
    if (!active || swapping) return false;
    const act = routePick(it, { agent: liveAgent, currentProvider: remote ? 'claude' : liveProvider, currentModel: info?.model, remote, busy, providers, agentDefault: liveAgentDefault });
    if (act.kind === 'none') return true;
    if (act.kind === 'error') { toast(act.message); return false; }
    if (act.kind === 'setModel') {
      // with the provider this pick was for: a switch from another window in between drops it (server-side check)
      try { await ws.request({ kind: 'session.setModel', sessionId: active.sessionId, model: act.model, providerId: remote ? undefined : liveProvider }); toast(switchedNote(it.label, liveAgent !== 'agy' && active.conv.items.length > 0), true); return true; } catch (e: any) { toast(e.message); return false; }
    }
    if (act.kind === 'handover') {
      // the same hand-over as ··· 「交给其它 Agent 继续」 (same confirm, same refresh), on the picked model
      const summary = sessions.find((s) => s.sessionId === active.sessionId) ?? { sessionId: active.sessionId, title: '', cwd: active.cwd, lastModified: 0 };
      setSwapping(true);
      try { return await handOver(summary, act.agent, act.model, it.display); } finally { setSwapping(false); }
    }
    if (act.confirm && !(await dlg.confirm(tr('切换供应商？'), { message: tr('对话正在运行，当前这一轮会被中断。换供应商会重启对话进程，历史保留。'), okLabel: tr('切换') }))) return false;
    setSwapping(true);
    try {
      await ws.request({ kind: 'session.setProvider', sessionId: active.sessionId, providerId: act.providerId, model: act.model });
      toast(switchedNote(it.label, active.conv.items.length > 0), true);
      return true;
    } catch (e: any) { toast(e.message); return false; } finally { setSwapping(false); }
  };
  // a conversation that is not running: a pick only changes what the next send resumes it with. The menu lists the
  // profiles this agent can use and greys the ones it cannot right now (the same fit check `session.open` runs —
  // `profileFitError`), and routePick refuses those; another agent's model is the same hand-over as a live one
  const resumeAgentDefault = sessionAgent !== 'claude' ? agents.find((a) => a.kind === sessionAgent)?.model || undefined : undefined;
  const pickResume = async (it: ModelMenuItem, v: { providerId: string; model?: string }): Promise<boolean> => {
    if (!active || swapping) return false;
    const act = routePick(it, { agent: sessionAgent, currentProvider: remote ? 'claude' : v.providerId, currentModel: v.model, remote, busy: false, providers, agentDefault: resumeAgentDefault });
    if (act.kind === 'none') return true;
    if (act.kind === 'error') { toast(act.message); return false; }
    if (act.kind === 'handover') {
      const summary = sessions.find((s) => s.sessionId === active.sessionId) ?? { sessionId: active.sessionId, title: '', cwd: active.cwd, lastModified: 0 };
      setSwapping(true);
      try { return await handOver(summary, act.agent, act.model, it.display); } finally { setSwapping(false); }
    }
    // '' = the default (the account's `default` alias, or the profile's own): the resume then sends no model
    if (act.kind === 'setModel') setResume(active.sessionId, { model: act.model === 'default' ? '' : act.model });
    else setResume(active.sessionId, { providerId: act.providerId ?? OWN_PROVIDER, model: act.model ?? '' });
    return true;
  };
  const pickWelcome = (it: ModelMenuItem) => {
    providerPicked.current = true;
    if (it.agent && it.agent !== wKind) {
      // another agent: switch agent (the old agent picker), its default effort — on the provider its section lists
      // (settings → Agents 「新对话用」), else its own login
      setWAgent(it.agent);
      setWProvider(it.providerId || 'claude');
      setWModel(it.model);
      setWEffort('');
      return true;
    }
    if (wEffort === 'persistent' && (wModel !== it.model || wProvider !== it.providerId)) setWEffort('');
    setWProvider(it.providerId);
    setWModel(it.model);
    return true;
  };
  // 子代理: the conversation's own from now on; a running one restarts its process invisibly (after the turn, mid-turn)
  const pickSubagent = async (model: string, providerId: string, builtin: { value: string; displayName: string }[] | undefined, live: boolean) => {
    if (!active) return;
    try {
      await setSubagentModel(active.sessionId, model, providerId);
      const name = model ? subagentLabel({ providers, providerId, model, builtin }) : '';
      toast(model ? tr('子代理改用 {name}{v}', { name, v: live && busy ? tr('（这一轮结束后生效）') : '' }) : tr('子代理改回跟主模型一样{v}', { v: live && busy ? tr('（这一轮结束后生效）') : '' }), true);
    } catch (e: any) { toast(e.message); }
  };
  const setEffort = (effort: EffortLevel) => active && ws.request({ kind: 'session.setEffort', sessionId: active.sessionId, effort }).catch((e) => toast(e.message));
  const setUltracode = (on: boolean) => active && ws.request({ kind: 'session.setUltracode', sessionId: active.sessionId, on }).catch((e) => toast(e.message));

  // the other agents as sources in the model menu (Claude Code included when another agent is current)
  const otherAgents = useMemo<AgentSource[]>(() => {
    const list: AgentSource[] = agents.filter((a) => a.enabled !== false).map((a) => {
      // Claude's is the new-conversation default (settings → 供应商), the others' their own 「新对话用」
      const pid = a.kind === 'claude' ? (settings.defaultProviderId as string | undefined) : a.providerId;
      const via = usableProfile(providers, pid, { agent: a.kind, engine, gatewayGroups: gatewayView.groups, gatewayEnabled: gatewayView.enabled });
      return { kind: a.kind, name: a.name, installed: a.installed !== false, models: a.models, reportedModels: a.reportedModels, defaultModel: a.model || undefined, ...(via ? { provider: via } : {}) };
    });
    if (!list.some((a) => a.kind === 'claude')) list.unshift({ kind: 'claude', name: 'Claude Code', installed: true });
    return list;
  }, [agents, providers, engine, gatewayView.groups, gatewayView.enabled, settings.defaultProviderId]);

  // another computer's folders: the ones its conversations ran in (this computer's dialog cannot browse there)
  const recentDirs = useMemo(() => (wWsl ? wslDirs(wWsl) : [...new Set(sessions.filter((s) => (wPeer ? s.peer?.id === wPeer : !s.peer) && sessionMeta[s.sessionId]?.env?.kind !== 'wsl').map((s) => s.cwd).filter(Boolean))].slice(0, 8)), [sessions, wPeer, wWsl, sessionMeta]);
  const folderChips = useMemo(() => { const m = new Map<string, number>(); for (const f of files) { const top = f.rel.includes('/') ? f.rel.split('/')[0] : null; if (top) m.set(top, (m.get(top) ?? 0) + 1); } return m; }, [files]);

  // the capabilities: on the welcome page the ones the new conversation will get (removable); in a running one
  // what it was started with (fixed — a launch parameter)
  const claudeHere = welcome ? !foreign : sessionAgent === 'claude';

  // 添加文件夹 (+ menu): another working directory for this conversation, picked where its agent runs — the system dialog
  // on the desktop, the server's dialog for a browser on that computer, the page's own folder browser on a phone or
  // another computer (pickFolder). Only a path: no file of it is listed or uploaded. It used to be <input
  // webkitdirectory>, which makes the browser list every file under the folder before the page sees one — a project
  // with node_modules and worktrees took the page down, the desktop app reloaded it, and the draft and pictures in the
  // box went with it (2026-11-17, a community user). Who can: extra-dirs.ts `dirsOff`.
  const dirsAgent: AgentKind = welcome ? wKind : sessionAgent;
  const dirsAgentInfo = dirsAgent !== 'claude' ? agents.find((a) => a.kind === dirsAgent) : undefined;
  const onWsl = welcome ? !!wWsl : !!(active?.info?.wsl || (active && sessionMeta[active.sessionId]?.env?.kind === 'wsl'));
  const dirsWhy = dirsOff({
    remote: welcome ? !!wPeer : remote,
    wsl: onWsl,
    chatOnly: welcome ? wChatOnly : liveChatOnly,
    protocol: dirsAgent === 'claude' ? 'claude' : dirsAgentInfo?.protocol ?? 'acp',
    agentName: dirsAgentInfo?.name ?? dirsAgent,
  });
  const ownDirs = useStore((s) => (!welcome && active ? s.sessionMeta[active.sessionId]?.extraDirs : undefined)) ?? NO_DIRS;
  // no 环境 card to list them on a phone or with the info column switched off: the box shows them (removable) instead
  const dirTags = !welcome && ownDirs.length > 0 && (mobile || settings['ui.infoPanel'] === false);
  const addDir = async () => {
    if (dirsWhy) { toast(dirsWhy); return; }
    const base = welcome ? cwd.trim() : active?.cwd ?? '';
    // opens beside the conversation's folder: it and its subfolders are worked in already, the folder to add is elsewhere
    const p = await pickFolder({ title: welcome ? tr('给新对话加一个工作目录') : tr('给这个对话加一个工作目录'), start: parentDir(base) || undefined }).catch((e) => { toast(String((e as Error)?.message ?? e)); return null; });
    if (!p) return;
    // the conversation's own folder and its project's are worked in already
    const taken = base ? projectRoots(base, useStore.getState().workspaces) : [];
    if (!welcome) { if (active) await addOwnDir(active.sessionId, p, taken); return; }
    const next = withDir(wDirs, p, taken);
    if (next === wDirs) toast(tr('{name} 已经在工作目录里', { name: basename(p) }), true);
    else setWDirs(next);
  };
  const liveFeat = useStore((s) => (active ? s.sessionMeta[active.sessionId]?.liveFeatures : undefined));
  const sessionFeatures = useMemo(() => (liveFeat ? { ...(info?.features ?? NO_FEATURES), ...liveFeat } : info?.features ?? NO_FEATURES), [info?.features, liveFeat]);
  const setSessionFeatures = (f: SessionFeatures) => {
    if (!active) return;
    const patch: { computerUse?: boolean; chrome?: boolean } = {};
    for (const k of LIVE_FEATURES) if (!!f[k] !== !!sessionFeatures[k]) patch[k] = !!f[k];
    if (Object.keys(patch).length) void useStore.getState().setLiveFeatures(active.sessionId, patch).catch((e) => toast(e.message));
  };
  const tags = welcome ? (claudeHere && !wChatOnly ? capabilityTags(featDefaults, capEnv) : []) : capabilityTags(sessionFeatures, capEnv);
  const hasChips = imgs.length > 0 || atts.length > 0 || bundles.length > 0 || files.length > 0 || refs.length > 0 || recordings.length > 0 || !!upload || tags.length > 0 || (welcome && (!!wWorktree || wChatOnly || (wDirs.length > 0 && !dirsWhy))) || (!welcome && liveChatOnly) || dirTags;
  const insertSlash = () => { const v = text.startsWith('/') ? text : `/${text}`; onChange(v); requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(1, 1); } }); };
  const insertGoal = () => { const v = text.trim() ? `/goal ${text.trim()}` : '/goal '; onChange(v); requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(v.length, v.length); } }); };

  // ---- the row's pieces
  const plus = (
    <PlusMenu claude={claudeHere} live={!welcome} remote={remote} disabled={disabled} plain={bot}
      features={welcome ? featDefaults : sessionFeatures} onFeatures={welcome ? setFeatures : setSessionFeatures} selfId={welcome ? undefined : active?.sessionId}
      chatOnly={welcome ? wChatOnly : undefined} onChatOnly={welcome && supportsChatOnly(wKind) && !wPeer && !wWsl ? setWChatOnly : undefined}
      onFiles={() => fileInput.current?.click()} onFolder={() => void addDir()} dirsOff={dirsWhy} onReference={addRef} onGoal={insertGoal} onSlash={insertSlash} onRecord={desktop?.captureSources && !remote ? () => openPicker(recTarget) : undefined} sessionId={!welcome && claudeHere ? active?.sessionId : undefined} />
  );
  // one round button that changes in place (UI refresh §6 「发送键」): faint with nothing to send, ink with something,
  // the stop square while a turn is in flight. Both glyphs are always there and cross-fade on `data-state`
  // (styles/composer.css); `.send.stop`, the labels and the titles are what they were as two buttons
  const face = sendFace({ busy, canSend, working: starting || !!upload || sampling });
  const send_ = (
    <button type="button" className={clsx('send', busy && 'stop')} data-id={BAR_ID.send} data-state={face} disabled={!busy && !canSend}
      onClick={busy ? () => { if (active) void interrupt(active.sessionId); } : () => { if (!mobile) ta.current?.focus({ preventScroll: true }); void doSend(); }} title={busy ? tr('中断 (Esc)') : sampling ? tr('正在取关键帧…') : tr('发送 (Enter)')} aria-label={busy ? tr('中断') : tr('发送')}>
      <span className="send-ic up" aria-hidden><Icon name="send" size={18} /></span>
      <span className="send-ic sq" aria-hidden />
      {face === 'working' && <ProcessGlyph process="start" className="send-glyph" />}
    </button>
  );
  const steer = docked && (dockClick === 'deny' || dockClick === 'blocked') ? (
    <button className="steer deny" data-id={BAR_ID.steer} disabled={dockClick === 'blocked'} title={dockClick === 'blocked' ? DOCK_BLOCKED : tr('拒绝这次请求，并把这段话告诉 {dockAgent}（Enter）', { dockAgent })} onClick={denyDocked}>{DOCK_SEND[dockKind(docked)]} <Icon name="send" size={12} /></button>
  ) : busy && canSend && active ? (
    <button className="steer" data-id={BAR_ID.steer} title={tr('{steer}：不等这一轮结束，马上把这句话告诉 Claude（Ctrl+Enter）', { steer: TERMS.steer })} aria-label={TERMS.steer} onClick={steerNow}>{tr('插话')} <Icon name="send" size={12} /></button>
  ) : null;
  const mic = speechOk && !mobile ? (
    <button data-id={BAR_ID.mic} className={clsx('icon-btn', listening && 'active')} title={listening ? tr('停止语音输入') : tr('语音输入（浏览器识别）')} onClick={toggleVoice} aria-label={tr('语音输入')}><Icon name="mic" size={15} /></button>
  ) : null;

  let model: React.ReactNode = null, subagent: React.ReactNode = null, effort: React.ReactNode = null, permission: React.ReactNode = null, meter: React.ReactNode = null, status: React.ReactNode = null;
  shownMode.current = undefined;
  // Shift+Tab steps only the permission chip drawn below — none drawn (a conversation starting), nothing to step
  permCycle.current = null;
  // 深度编排 on: the placeholder says what to ask for (user report: the switch looked clear, but not how to use it)
  let ultraOn = false;
  if (welcome) {
    // a new conversation on this machine's own login (not another agent's, a provider, a peer or a WSL distro)
    const wRelay = !foreign && !provider && !wPeer && !wWsl ? relaySetup : undefined;
    const wList = wBuiltin ?? relayMenuList(wRelay);
    const t = modelChipText({ agent: wKind, agentName: agent?.name, providers, providerId: provider?.id, model: wModel, builtin: wList, agentDefault: agent?.model || undefined, efforts: wEfforts, effort: wEffortOk, defaultEffort: wView.defaultLevel, ultracode: wUltracode && wUltra, accountDefault: relayDefaultName(wRelay) ?? accountDefault });
    model = (
      <ModelChip
        agent={wKind}
        current={{ providerId: provider ? provider.id : 'claude', model: wModel }}
        label={t.main}
        title={tr("{main}{v}\n用哪个模型：Agent、供应商、模型都在这里", { main: t.main, v: t.isDefault ? tr('（默认）') : '' })}
        builtin={wList}
        builtinTitle={agent ? tr('{name} 账号', { name: agent.name }) : ownName}
        ownRelay={wRelay}
        agentDefault={agent?.model || undefined}
        otherAgents={otherAgents}
        openSignal={modelOpen}
        onPick={pickWelcome}
      />
    );
    // WSL: the distro's own Claude login — the model chip is locked to Claude
    if (wWsl) model = <button type="button" className="cchip" disabled title={tr('WSL 里的对话用发行版自己的 Claude 登录')}><span className="cchip-l">Claude</span></button>;
    if (!foreign && !wWsl) {
      const own = wProviderId === OWN_PROVIDER;
      subagent = <SubagentChip providerId={wProviderId} value={effectiveSubagent(wSubModel, wProviderId, wRelay)} builtin={own ? relayMenuList(wRelay) : undefined} builtinTitle={own ? ownName : undefined} ownRelay={wRelay} follow={own ? relayFollow(wRelay) : undefined} onPick={(m) => setWSub({ providerId: wProviderId, model: m })} />;
    }
    ultraOn = wUltracode && wUltra;
    effort = (
      <EffortChip
        intelligence={{ levels: wEfforts, persistence: wView.persistence, value: wEffortOk, defaultLevel: wView.defaultLevel, mode: wView.mode, onChange: (effort) => { const next = mergeResume({ effort: wEffort || undefined, ultracode: wUltra }, { effort }); setWEffort(effort); setWUltra(!!next.ultracode); } }}
        ultracode={wUltracode ? { on: wUltra, onChange: (on) => { if (on && wEffort === 'persistent') setWEffort(''); setWUltra(on); } } : undefined}
      />
    );
    permCycle.current = () => { modeTouched.current = true; setWMode(nextPermissionMode(wMode, wModes)); };
    permission = <PermissionChip available={wModes} mode={wMode} onPick={(m) => { modeTouched.current = true; setWMode(m); }} />;
  } else if (liveOk) {
    const ultraOk = info.supportsUltracode !== false && !!CATALOG[liveAgent]?.supportsUltracode;
    // a Claude conversation on this machine's own login (not a WSL distro's): the engine's list, with the relay's own
    // models it leaves out (the one it starts on, by name)
    const liveRelay = !remote && liveAgent === 'claude' && liveProvider === 'claude' && !info.wsl ? relaySetup : undefined;
    const liveModels = liveRelay ? withRelayModels(info.models, liveRelay) : info.models;
    const liveView = claudeEffortView({ agent: liveAgent, providers, providerId: remote ? 'claude' : liveProvider, model: info.model, reported: info.models, runtime: info.runtime });
    const defaultEffort = liveView.defaultLevel;
    const t = modelChipText({ agent: liveAgent, agentName: info.agentName, providers, providerId: remote ? 'claude' : liveProvider, providerName: info.providerName, model: info.model, builtin: (!remote && liveProvider === 'claude' && reportedFor(liveAgent)) || (liveProvider === 'claude' && liveModels?.length ? liveModels : undefined), agentDefault: liveAgentDefault, efforts: liveEfforts, effort: info.effort, defaultEffort, ultracode: ultraOk && !!info.ultracode, accountDefault });
    const remoteLabel = `${info.providerName ? `${info.providerName} / ` : ''}${info.models?.find((m) => m.value === info.model)?.displayName ?? (shortModel(info.model) || tr('模型'))}`;
    // 智能路由: 「自动 → 实际：<model>」 — the real model is never hidden behind the strategy (spec §7.2)
    const pol = info.model ? policyOfModel(info.model) : undefined;
    const routedNote = pol && routed ? { label: tr('{policy} → 实际：{model}', { policy: routingPolicyLabel(pol), model: routed.model }), title: tr('智能路由实际用的是 {label}（{reason}）{switched}', { label: routed.label, reason: routed.reason, switched: routed.switched ? tr('，这次换过候选') : '' }) } : undefined;
    model = (
      <ModelChip
        openSignal={modelOpen}
        agent={liveAgent}
        current={{ providerId: remote ? 'claude' : liveProvider, model: info.model }}
        label={routedNote ? routedNote.label : remote ? remoteLabel : t.main}
        title={(remote ? tr('模型（其它机器上的对话：换供应商请在那台机器上操作）') : tr("{main}{v}\n同一供应商直接换模型；换供应商会无感重启对话；选其它 Agent 的模型 = 交给它继续", { main: t.main, v: t.isDefault ? tr('（默认）') : '' })) + (routedNote ? '\n' + routedNote.title : '')}
        builtin={(!remote && liveProvider === 'claude' && reportedFor(liveAgent)) || ((remote || liveProvider === 'claude') && liveModels?.length ? liveModels : undefined)}
        builtinTitle={remote ? info.providerName ?? info.agentName ?? tr('模型') : liveAgent === 'claude' ? ownName : tr('{agentName} 账号', { agentName: info.agentName ?? liveAgent })}
        ownRelay={liveRelay}
        agentDefault={liveAgentDefault}
        lockProvider={remote ? 'claude' : undefined}
        lockNote={tr('其它机器上的对话：只能换模型，换供应商请在那台机器上操作')}
        otherAgents={remote ? undefined : otherAgents}
        busy={swapping}
        disabled={swapping}
        onPick={pickLive}
      />
    );
    if (liveAgent === 'claude' && !remote) {
      const own = liveProvider === 'claude';
      const builtin = own && liveModels?.length ? liveModels : undefined;
      // a pick the relay does not offer is not applied there (the runner says so): the chip shows what is
      subagent = <SubagentChip providerId={liveProvider} value={info.subagentForeign ? '' : info.subagentModel ?? ''} builtin={builtin} builtinTitle={own ? ownName : undefined} ownRelay={liveRelay} follow={own ? relayFollow(liveRelay, info.relaySubagent) : undefined} disabled={swapping} onPick={(m) => void pickSubagent(m, liveProvider, builtin, true)} />;
    }
    ultraOn = ultraOk && !!info.ultracode;
    effort = (
      <EffortChip
        disabled={swapping}
        intelligence={{ levels: liveEfforts, persistence: liveAgent === 'codex' ? 'codex' : liveView.persistence, value: info.effort, defaultLevel: defaultEffort, mode: liveModel?.effortMode ?? liveView.mode, onChange: setEffort }}
        ultracode={ultraOk ? { on: !!info.ultracode, onChange: setUltracode } : undefined}
      />
    );
    permCycle.current = () => setMode(nextPermissionMode(info.permissionMode ?? 'default', info.permissionModes));
    permission = <PermissionChip available={info.permissionModes} mode={info.permissionMode ?? 'default'} onPick={setMode} />;
  } else if (active && nextPick) {
    const v = nextPick;
    const rAgent = sessionAgent;
    const rProvider = remote ? 'claude' : v.providerId;
    const rP = providers.find((p) => p.id === rProvider);
    const rView = claudeEffortView({ agent: rAgent, providers, providerId: rProvider, model: v.model, reported: remote ? undefined : agents.find((a) => a.kind === rAgent)?.reportedModels, agentDefault: resumeAgentDefault, runtime: rP ? effectiveRuntime(rP, engine) : undefined });
    const rEfforts = rView.levels;
    const rUltraOk = !remote && rView.ultracode;
    // this machine's account list: not for a conversation of another machine (rProvider reads 'claude' there too) — on
    // a relay with models of its own (magpie), the relay's, as the engine will list them once it runs
    const rRelay = !remote && rAgent === 'claude' && rProvider === 'claude' && sessionMeta[active.sessionId]?.env?.kind !== 'wsl' ? relaySetup : undefined;
    const rBuiltin = !remote && rProvider === 'claude' ? reportedFor(rAgent) ?? relayMenuList(rRelay) : undefined;
    const t = modelChipText({ agent: rAgent, agentName: agents.find((a) => a.kind === rAgent)?.name, providers, providerId: rProvider, model: v.model, builtin: rBuiltin, agentDefault: resumeAgentDefault, efforts: rEfforts, effort: v.effort, defaultEffort: rView.defaultLevel, ultracode: rUltraOk && v.ultracode, accountDefault: relayDefaultName(rRelay) ?? accountDefault });
    const sid = active.sessionId;
    // nothing picked: the chip names the default the resume will really get; the transcript's last model is a hint
    const lastHint = !v.model && v.lastModel ? tr("\n上次回答用的是 {displayName}", { displayName: modelsFor(rAgent, [{ id: v.lastModel }])[0]?.displayName ?? v.lastModel }) : '';
    model = (
      <ModelChip
        openSignal={modelOpen}
        agent={rAgent}
        current={{ providerId: rProvider, model: v.model }}
        label={t.main}
        title={tr("{main}{v}{lastHint}\n对话没在运行：发送后用这里选的模型继续{v2}", { main: t.main, v: t.isDefault ? tr('（默认）') : '', lastHint, v2: remote ? '' : tr('；选其它 Agent 的模型 = 交给它继续') })}
        builtin={rBuiltin}
        builtinTitle={rAgent === 'claude' ? ownName : tr('{name} 账号', { name: agents.find((a) => a.kind === rAgent)?.name ?? rAgent })}
        ownRelay={rRelay}
        agentDefault={resumeAgentDefault}
        lockProvider={remote ? 'claude' : undefined}
        lockNote={tr('其它机器上的对话：只能换模型，换供应商请在那台机器上操作')}
        otherAgents={remote ? undefined : otherAgents}
        busy={swapping}
        disabled={swapping}
        onPick={(it) => pickResume(it, v)}
      />
    );
    if (rAgent === 'claude' && !remote) {
      const own = rProvider === 'claude';
      const rSub = subagentModelFor({ recorded: sessionMeta[sid]?.subagent, settings, providerId: rProvider });
      subagent = <SubagentChip providerId={rProvider} value={effectiveSubagent(rSub, rProvider, rRelay)} builtin={own ? relayMenuList(rRelay) : undefined} builtinTitle={own ? ownName : undefined} ownRelay={rRelay} follow={own ? relayFollow(rRelay) : undefined} disabled={swapping} onPick={(m) => void pickSubagent(m, rProvider, undefined, false)} />;
    }
    ultraOn = rUltraOk && !!v.ultracode;
    effort = (
      <EffortChip
        disabled={swapping}
        intelligence={{ levels: rEfforts, persistence: rView.persistence, value: v.effort && rEfforts.includes(v.effort) ? v.effort : undefined, defaultLevel: rView.defaultLevel, mode: rView.mode, onChange: (effort) => setResume(sid, { effort }) }}
        ultracode={rUltraOk ? { on: v.ultracode, onChange: (on) => setResume(sid, { ultracode: on }) } : undefined}
      />
    );
    const rModes = rAgent === 'agy' ? info?.permissionModes ?? [...agyModes, 'auto' as const] : undefined;
    permCycle.current = () => setResume(sid, { permissionMode: nextPermissionMode(v.permissionMode, rModes) });
    permission = <PermissionChip available={rModes} mode={v.permissionMode} onPick={(m) => { setModeNotice(null); setResume(sid, { permissionMode: m }); }} />;
    shownMode.current = v.permissionMode;
    // (no 「发送后继续」 any more: the box's placeholder says it — redesign 2026-11 「输入框下面这一行」 ⑦)
    status = modeNotice?.sid === sid ? <span className="cb-status mode-notice" role="status">{modeNotice.text}</span> : null;
  } else if (active) {
    status = <span className="cb-status">{disabled ? tr('对话已删除') : tr('启动中…')}</span>;
  }
  // a bot's conversation: none of what it runs with is picked here
  if (bot) {
    model = subagent = effort = permission = null;
    permCycle.current = null;
    shownMode.current = undefined;
    if (active && !liveOk && !disabled && active.state !== 'starting') status = null;
  }
  if (!welcome && active) meter = <ContextMeter sessionId={active.sessionId} visible={visible} statsTrigger={statsTrigger} asked={usageOpen} setAsked={setUsageOpen} />;
  let delegateLabel: string | undefined;
  const leaveSwarm = isValidElement<EffortChipProps>(effort) && effort.props.ultracode && !effort.props.disabled && !effort.props.ultracode.disabled
    ? effort.props.ultracode.onChange : undefined;
  // the model menu's last row opens the 子代理 menu (the chip is right there, but people look in the model menu)
  if (isValidElement<{ providerId: string; value: string; builtin?: { value: string; displayName: string }[]; follow?: string }>(subagent) && isValidElement(model)) {
    const sp = subagent.props;
    const same = sp.follow ? tr('跟随中转的设置（{name}）', { name: sp.follow }) : tr('跟主模型一样');
    delegateLabel = sp.value ? subagentLabel({ providers, providerId: sp.providerId, model: sp.value, builtin: sp.builtin }) : same;
    model = cloneElement(model as React.ReactElement<{ subagentRow?: { label: string; onOpen: () => void } }>, { subagentRow: { label: delegateLabel, onOpen: () => setSubOpen((n) => n + 1) } });
    subagent = cloneElement(subagent as React.ReactElement<{ openSignal?: number }>, { openSignal: subOpen });
  }
  // and 强度 › / 快速模式 (phase 6 §4), as the official model menu has them
  let persistentControl: { on: boolean; restore: EffortLevel; remember: (level: EffortLevel) => void; change: (level: EffortLevel) => void } | undefined;
  if (isValidElement<EffortChipProps>(effort) && isValidElement(model)) {
    const ep = effort.props;
    const ladder = ep.intelligence;
    const cur = ladder?.value ?? ladder?.defaultLevel;
    // The popovers unmount on Escape. Share the previous fixed level across the
    // chip, the model menu and the phone sheet, scoped to this session and model.
    const scope = JSON.stringify(welcome ? ['draft', wKind, wProviderId, wModel]
      : [active?.sessionId, sessionAgent, convProvider, nextPick ? nextPick.model : info?.model]);
    const remember = (level: EffortLevel) => {
      if (level === 'persistent' && cur && cur !== 'persistent') setLastFixed({ scope, level: cur });
    };
    const intelligence = ladder?.levels.includes('persistent') ? {
      ...ladder,
      restoreLevel: lastFixed?.scope === scope ? lastFixed.level : undefined,
      onChange: (level: EffortLevel) => {
        remember(level);
        ladder.onChange(level);
      },
    } : ladder;
    if (intelligence?.levels.includes('persistent') && !ep.disabled && !intelligence.disabled && !remote && !(welcome && (wPeer || wWsl))) {
      const fixed = intelligence.levels.filter(l => l !== 'persistent');
      const restore = [intelligence.restoreLevel, intelligence.defaultLevel, fixed[0]].find(l => l && l !== 'persistent' && fixed.includes(l));
      if (restore) persistentControl = { on: cur === 'persistent', restore, remember, change: intelligence.onChange };
    }
    const label = ep.ultracode?.on ? ULTRACODE.label : cur ? EFFORT_LABEL[cur] : '';
    const control = !mobile && intelligence && intelligence.levels.length > 1 && !ep.ultracode?.on
      ? { ...intelligence, value: cur ?? null, disabled: ep.disabled || intelligence.disabled } : undefined;
    model = cloneElement(model as React.ReactElement<{ effortRow?: { label: string; onOpen: () => void; control?: EffortSeg } }>, {
      effortRow: { label, control, onOpen: () => setEffortOpen((n) => n + 1) },
    });
    effort = cloneElement(effort as React.ReactElement<EffortChipProps>, { intelligence, openSignal: effortOpen, modelLabel: (model.props as { label?: string }).label });
  }
  if (liveOk && info.fastMode && liveAgent === 'claude' && isValidElement(model) && !FAST_NEVER.has(info.fastModeOff ?? '')) {
    const sid = active!.sessionId;
    const on = info.fastMode !== 'off';
    const note = info.fastMode === 'cooldown' ? tr('额度限速，稍后自动恢复') : info.fastModeOff ? fastOffText(info.fastModeOff) : undefined;
    model = cloneElement(model as React.ReactElement<{ fast?: { on: boolean; note?: string; onToggle: (on: boolean) => void } }>, {
      fast: { on, note, onToggle: (v) => void ws.request({ kind: 'session.fastMode', sessionId: sid, on: v }).catch((e) => toast(tr('快速模式没切换：{e}', { e: e.message }))) },
    });
  }

  // The shortcut and both menus use the same live, draft or resume capabilities.
  const canPersist = !!persistentControl;
  const commands = useMemo(() => buildCommands(engineCommands, slashAgent === 'claude' ? diskCommands : undefined, [
    ...(!welcome ? [{ name: 'btw', description: tr('旁聊：问一个不进对话的小问题'), argumentHint: tr('问题'), source: 'builtin' as const }] : []),
    ...(canPersist ? [{ name: 'persistent', description: tr('开启 Persistent，带上任务可直接执行。用 off 关闭。'), argumentHint: tr('任务或 off'), source: 'builtin' as const }] : []),
  ]), [engineCommands, diskCommands, slashAgent, welcome, canPersist]);
  const menu = useMemo(() => (slashQuery === null ? NO_MENU : slashMenu(commands, slashQuery)), [slashQuery, commands]);
  const matches = menu.flat;
  const palSel = Math.min(palIdx, Math.max(0, matches.length - 1));

  // the light around the box while this conversation runs (the stop button also shows while it waits or starts)
  const glow = glowing({ welcome, state: active?.state, visible });
  // Where the chips go (redesign 2026-11 #pages 「输入框下面这一行」): on a line under the box, every one with its words —
  // a conversation, the new-conversation page (unless 设置 › 新对话页的输入框 puts them back in the box: a desktop only),
  // and a phone always (the box there keeps + · the words · send, the mockup's 框下一行).
  const welcomeUnder = welcome && (mobile || settings['ui.welcomeLayout'] !== 'inbox');
  const under = !welcome || welcomeUnder;
  // 「本机」 joins the folder only when there are other computers (peers, WSL distros): one item, 本机 · acme-shop
  const otherMachines = welcome && (peers.some((p) => p.enabled) || wslDistros.length > 0 || !!wMachine);
  const machineChip = welcome ? <MachineChip peers={peers} wsl={wslDistros} value={wMachine} onPick={pickMachine} onAddSsh={() => setAddSsh(true)} onInstall={(d) => void installWsl(d)} onOpen={loadWsl} hideWhenAlone /> : null;
  const folderChip = welcome ? <ProjectChip cwd={cwd} recent={recentDirs} onPick={setCwd} onBrowse={() => (wPeer ? toast(tr('别的电脑上的文件夹，从它最近用过的里面选')) : void pickDir())} worktree={wWorktree} onWorktree={setWWorktree} branchInSheet={mobile && !wPeer && !wWsl} /> : null;
  const projectChips = welcome ? (otherMachines ? <span className="cb-where">{machineChip}<span className="cb-where-sep" aria-hidden>·</span>{folderChip}</span> : <>{machineChip}{folderChip}</>) : null;
  const branchChip = welcome && !mobile && !wPeer && !wWsl ? <BranchChip cwd={cwd} /> : null;
  // a phone (the mockup's 「模型 · 强度」): the level rides on the model chip, whose sheet has the five levels and the
  // subagents' model; the 子代理 chip stays mounted out of sight (its sheet is what that row opens)
  let offstage: React.ReactNode = null;
  if (mobile && isValidElement<EffortChipProps>(effort) && isValidElement(model)) {
    const ep = effort.props;
    const lv = ep.intelligence?.value ?? ep.intelligence?.defaultLevel;
    const word = ep.ultracode?.on ? ULTRACODE.label : lv ? EFFORT_LABEL[lv] : '';
    const mp = (model as React.ReactElement<{ label: string }>).props;
    model = cloneElement(model as React.ReactElement<{ label: string; effortSeg?: EffortSeg; effortRow?: unknown }>, {
      label: word ? `${mp.label} · ${word}` : mp.label,
      effortSeg: ep.intelligence?.levels.length || ep.ultracode ? {
        modelLabel: mp.label, levels: ep.intelligence?.levels ?? [], persistence: ep.intelligence?.persistence,
        restoreLevel: ep.intelligence?.restoreLevel, value: ep.ultracode?.on ? null : lv ?? null,
        defaultLevel: ep.intelligence?.defaultLevel, onChange: (l) => ep.intelligence?.onChange(l),
        ultracode: ep.ultracode, disabled: ep.disabled || ep.intelligence?.disabled,
      } : undefined,
      effortRow: undefined,
    });
    effort = null;
  }
  if (mobile && subagent) { offstage = subagent; subagent = null; }

  if (!welcome && active && handedOff) return <div className="composer"><div className="composer-inner"><HandedOffBar sessionId={active.sessionId} cwd={active.cwd} info={handedOff} /></div></div>;
  return (
    // data-paused: something lies over the conversation — the looping animations in here (the light, the tab's dot
    // and sweep) hold still until it is back in view (UI refresh §4.5)
    <div className="composer" data-session={!welcome ? active?.sessionId : undefined} data-paused={inView ? undefined : ''}>
      <div className="composer-inner">
        {atOpen && atFiles.length > 0 && (
          <div className="palette at-files" role="listbox" aria-label={tr('文件')}>
            {atFiles.map((f, i) => (
              <div key={f} role="option" aria-selected={i === atIdx} className={`it ${i === atIdx ? 'sel' : ''}`} onMouseDown={(e) => { e.preventDefault(); pickFile(f); }}>
                <span className="n">{f.slice(f.lastIndexOf('/') + 1)}</span>
                <span className="d">{f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''}</span>
              </div>
            ))}
          </div>
        )}
        {matches.length > 0 && <SlashMenu menu={menu} sel={palSel} onPick={pickCmd} onHover={setPalIdx} />}
        {active && !welcome && <SideChat sessionId={active.sessionId} onDraft={(t) => { onChange(t); ta.current?.focus(); }} />}
        {active && !welcome && <StatusStrip sessionId={active.sessionId} />}
        {recoverable && (
          <div className="status-strip">
            <button type="button" className="btn sm ghost" data-act="restore-question" onClick={restoreQuestion}>
              <Icon name="edit" size={13} /> {tr('把上条消息放回输入框')}
            </button>
          </div>
        )}
        {/* what was sent while the turn runs waits here, a card each; 编辑 puts one back into the box */}
        {active && !welcome && <QueueCards key={active.sessionId} sessionId={active.sessionId} queue={active.queue} onEdit={(t) => { setText((cur) => (cur ? `${cur}\n${t}` : t)); ta.current?.focus(); }} />}
        {/* 后台: a workflow / sub-agent / background command still going — the pill opens the 后台 page on it */}
        {active && !welcome && <BackgroundPill sessionId={active.sessionId} />}
        {/* 操控电脑 on here: what it may operate, and 关掉 */}
        {active && !welcome && claudeHere && <ComputerPill sessionId={active.sessionId} on={!!sessionFeatures.computerUse} />}
        {/* a docked card takes the run card's place (spec §4.2: 「等确认时被权限卡替代」) */}
        {active && !welcome && (docked && dockReq
          ? <PermissionDock sessionId={active.sessionId} reason={text} onReasonUsed={() => onChange('')} scope={dockScope} note={dockNote} onDenyQueued={queuedOffer ? denyQueued : undefined} />
          : <RunCard sessionId={active.sessionId} />)}
        {/* Only this tile knows its current agent and machine. A local Claude login cannot fix another login or peer setup. */}
        {welcome && !foreign && !wPeer && !wWsl && <EngineNotice
          account={wProviderId === 'claude'}
          onChoose={usableIds.length ? () => setModelOpen((n) => n + 1) : undefined}
          onConnect={(id) => { providerPicked.current = true; setWProvider(id); setWModel(''); }} />}
        {/* A conversation already going: the wizard opens in place, the draft stays, and an API source added
            there becomes this conversation's (session.setProvider) */}
        {liveNoSource && active && (
          <div className="cmp-add-source" role="status" data-live="1">
            {usableIds.length > 0 && model ? <>
              <span>{tr('原来的来源不可用。')}</span>
              <button type="button" className="link" disabled={swapping} onClick={() => setModelOpen((n) => n + 1)}>{tr('选择模型')}</button>
            </> : <>
              <span>{tr('这个对话没有能用的模型来源。')}</span>
              <button type="button" className="link" onClick={() => openAddSource(undefined, (p) => {
                if (p) void ws.request({ kind: 'session.setProvider', sessionId: active.sessionId, providerId: p.id }).catch((e) => toast(e.message));
              })}>{tr('添加来源')}</button>
            </>}
          </div>
        )}
        <div className={clsx('composer-box', under && 'one-line')} data-state={face} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
          {variant !== 'bot' && <Companions state={welcome ? undefined : active?.state} tuning={ultraOn ? 'swarm' : isValidElement<EffortChipProps>(effort) ? (effort.props.intelligence?.value ?? '') : ''} />}
          {ultraOn && variant !== 'bot' && <SwarmReady seed={text} cwd={onWsl || remote || (welcome && wPeer) ? undefined : welcome ? cwd : active?.cwd}
            delegate={delegateLabel} choose={() => setSubOpen(n => n + 1)}
            off={leaveSwarm ? () => leaveSwarm(false) : undefined} chatOnly={!!(welcome ? wChatOnly : liveChatOnly)} />}
          {glow && <span className="composer-glow" aria-hidden><i /></span>}
          {hasChips && (
            <div className="attach">
              {!welcome && liveChatOnly && (
                <span className="cap-tag fixed" data-cap="chatOnly" title={tr('这个对话从一开始就没有启用工具')}><Icon name="chat" size={12} /> {tr('只聊天')}</span>
              )}
              {welcome && wChatOnly && (
                <span className="cap-tag" data-cap="chatOnly" title={tr('这个新对话不启用任何工具')}>
                  <Icon name="chat" size={12} /> {tr('只聊天')}
                  <button aria-label={tr('关闭{label}', { label: tr('只聊天') })} onClick={() => setWChatOnly(false)}><Icon name="close" size={10} /></button>
                </span>
              )}
              {tags.map((t) => (
                <span key={`t${t.key}`} className={clsx('cap-tag', !welcome && 'fixed')} data-cap={t.key} title={welcome ? t.title : tr("{title}\n这个对话开始时就开着", { title: t.title })}>
                  <Icon name={t.icon} size={12} /> {t.label}
                  {welcome && <button aria-label={tr('关闭{label}', { label: t.label })} onClick={() => setFeatures(withoutTag(featDefaults, t.key))}><Icon name="close" size={10} /></button>}
                </span>
              ))}
              {welcome && wWorktree && (
                <span className="cap-tag" data-cap="worktree" title={tr('新对话在项目的独立副本（git worktree「{wWorktree}」）里运行', { wWorktree })}>
                  <Icon name="branch" size={12} /> {tr('独立副本 · {wWorktree}', { wWorktree })}
                  <button aria-label={tr('不用独立副本')} onClick={() => setWWorktree('')}><Icon name="close" size={10} /></button>
                </span>
              )}
              {/* 添加文件夹: the new conversation's working directories (welcome), or this one's where no 环境 card lists them */}
              {welcome && !dirsWhy && wDirs.map((d) => (
                <span key={`dir${d}`} className="cap-tag" data-cap="dir" title={tr('新对话也在这个文件夹里工作：{d}', { d })}>
                  <Icon name="folder" size={12} /> {basename(d)}
                  <button aria-label={tr('不加 {name}', { name: basename(d) })} onClick={() => setWDirs((cur) => withoutDir(cur, d))}><Icon name="close" size={10} /></button>
                </span>
              ))}
              {dirTags && active && ownDirs.map((d) => (
                <span key={`dir${d}`} className="cap-tag" data-cap="dir" title={tr('这个对话也在这个文件夹里工作：{d}', { d })}>
                  <Icon name="folder" size={12} /> {basename(d)}
                  <button aria-label={tr('从工作目录移除 {name}', { name: basename(d) })} onClick={() => void removeOwnDir(active.sessionId, d)}><Icon name="close" size={10} /></button>
                </span>
              ))}
              {refs.map((r) => (
                <SessionRefChip key={`r${r.id}`} a={{ kind: 'session', name: r.title, sessionId: r.id }} onRemove={() => setRefs((s) => s.filter((x) => x.id !== r.id))} />
              ))}
              {/* click: the big viewer (wheel zoom, ← →); hover: the × that removes it (it used to remove on click) */}
              {imgs.map((im, i) => (
                <span key={i} className="att-img">
                  <button type="button" className="att-img-open" onClick={() => useStore.setState({ viewer: { images: imgs.map((x) => x.url), index: i } })} title={tr('{name} · 点击放大', { name: im.name ?? tr('图片') })} aria-label={tr('放大 {name}', { name: im.name ?? tr('图片') })}>
                    <img src={im.url} alt="" />
                  </button>
                  <button type="button" className="att-img-x" onClick={() => { setImgs((s) => s.filter((_, j) => j !== i)); ta.current?.focus({ preventScroll: true }); }} title={tr('移除')} aria-label={tr('移除 {name}', { name: im.name ?? tr('图片') })}><Icon name="close" size={10} /></button>
                </span>
              ))}
              {/* 页面标注: its picture and its words are one chip (the picture opens big; the words show on hover) */}
              {bundles.map((b) => (
                <span key={b.id} className="att-chip att-bundle" data-att="bundle" title={b.text.slice(0, 600)}>
                  <button type="button" className="att-bundle-img" onClick={() => useStore.setState({ viewer: { images: [b.image.url], index: 0 } })} aria-label={tr('放大 {name}', { name: b.name })}><img src={b.image.url} alt="" /></button>
                  {b.name}
                  <button aria-label={tr('移除 {name}', { name: b.name })} onClick={() => setBundles((s) => s.filter((x) => x.id !== b.id))}><Icon name="close" size={10} /></button>
                </span>
              ))}
              {/* 附件卡片 (AttachmentCard.tsx): long pasted text, pasted folders / files by path (desktop app), and what
                  is uploaded on send — dropped / pasted / picked files and folders */}
              {atts.map((a, i) => (
                <AttachmentCard key={`a${i}`} kind={isPathRef(a) ? (a.kind as 'file' | 'folder') : 'text'} name={a.name} path={isPathRef(a) ? a.path : undefined} size={a.size}
                  title={a.text !== undefined ? a.text.slice(0, 300) : undefined} onRemove={() => setAtts((s) => s.filter((_, j) => j !== i))} />
              ))}
              {[...folderChips].map(([name, n]) => (
                <AttachmentCard key={`d${name}`} kind="folder" name={name} count={n} onRemove={() => setFiles((s) => s.filter((f) => !f.rel.startsWith(name + '/')))} />
              ))}
              {files.filter((f) => !f.rel.includes('/')).map((f, i) => (
                <AttachmentCard key={`f${i}`} kind="file" name={f.file.name} size={f.file.size} onRemove={() => setFiles((s) => s.filter((x) => x !== f))} />
              ))}
              {recordings.map((r) => <RecordingAttachment key={r.id} recording={r} update={setRecordings} inputRef={ta} />)}
              {upload && <span className="att-chip"><span className="spinner" /> {tr('上传 {done}/{total} · {name}', { done: upload.done + 1, total: upload.total, name: upload.name })}</span>}
            </div>
          )}
          {suggestion && mobile && <button className="cmp-suggest" onClick={takeSuggestion}><Icon name="sparkle" size={12} /> {tr('用这句')}</button>}
          <textarea
            ref={ta}
            data-suggestion={suggestion ? '' : undefined}
            rows={1}
            value={text}
            disabled={disabled}
            // a phone (problem 4): a placeholder that fits one line, and never a key — 想做点什么？ / 回复… / 或者告诉 Claude 换个做法
            placeholder={mobile
              ? (suggestion ? suggestion : disabled ? tr('对话已被删除，不能继续') : docked ? tr('或者告诉 Claude 换个做法') : welcome ? tr('想做点什么？') : tr('回复…'))
              : suggestion ? `${suggestion}   ${tr('Tab 采用')}` : disabled ? tr('对话已被删除，不能继续') : docked ? dockPlaceholder(docked, dockAgent) : welcome && !ultraOn ? tr('描述一个任务，或者问个问题。输入 / 查看命令，拖入文件作为附件') : busy ? tr('Enter 排到这一轮之后，Ctrl+Enter 马上插话 · Esc 中断') : ultraOn ? ULTRACODE.placeholder : botName ? tr('跟「{name}」说点什么… 输入 / 查看命令，拖入文件作为附件', { name: botName }) : active?.state === 'history' ? tr('发送即可继续这个对话…') : tr('回复 {agentName}… 输入 / 查看命令，拖入文件作为附件', { agentName: info?.agentName && info.agent !== 'claude' ? info.agentName : 'Claude' })}
            onChange={(e) => { noteComposerInput(); setCaret(e.target.selectionStart ?? e.target.value.length); onChange(e.target.value); }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onKeyDown={onKey}
            onPaste={onPaste}
            // a phone's soft keyboard labels its return key 发送: Enter sends here (Shift+Enter is a new line)
            enterKeyHint={mobile ? 'send' : undefined}
          />
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => { const fl = Array.from(e.target.files ?? []); void addImages(fl.filter((f) => f.type.startsWith('image/'))); if (remote && fl.some((f) => !f.type.startsWith('image/'))) { toast(REMOTE_ATTACH); e.target.value = ''; return; } setFiles((s) => [...s, ...fl.filter((f) => !f.type.startsWith('image/')).map((f) => ({ file: f, rel: f.name }))]); e.target.value = ''; }} />
          <ComposerBar
            plus={plus}
            project={under ? null : projectChips}
            branch={under ? null : branchChip}
            status={under ? undefined : status}
            meter={under ? undefined : meter}
            model={under ? undefined : model}
            subagent={under ? undefined : subagent}
            effort={under ? undefined : effort}
            permission={under ? undefined : permission}
            mic={mic}
            steer={steer}
            send={send_}
          />
        </div>
        {!welcome && active?.info?.wsl && active.info.wsl.dropped.length > 0 && <div className="sub cmp-wsl-note">{tr('Windows 互通已关：记忆、联网、操控电脑在这个对话里不可用')}</div>}
        {under && <ComposerUnder lead={welcomeUnder ? <>{projectChips}{branchChip}</> : undefined} permission={permission} stats={!welcome && active && !mobile ? <ConvStatsLine sessionId={active.sessionId} trigger={statsTrigger} open={usageOpen} onToggle={() => setUsageOpen((v) => !v)} /> : undefined} status={status} model={model} subagent={subagent} effort={effort} meter={meter} offstage={offstage} />}
      </div>
      {addSsh && <Suspense fallback={null}><AddSshDialog onClose={() => setAddSsh(false)} onJoined={(id) => { ws.request<PeerInfo[]>({ kind: 'peers.list' }).then((l) => setPeers(Array.isArray(l) ? l : [])).catch(() => {}); pickMachine(id); }} /></Suspense>}
    </div>
  );
}
