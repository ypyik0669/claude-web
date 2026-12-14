/** Serializable records. A run holds profile references and receipts only, never credentials. */
export type HostMode = 'inspect' | 'edit';
export type CheckId = 'node' | 'npm' | 'typecheck' | 'cargo' | 'go' | 'pytest';
export type HostRole = 'plan' | 'probe' | 'produce' | 'gate' | 'apply' | 'check' | 'repair' | 'review' | 'deliver';
/** Reserved selection for a deterministic, project-only lookup. It is not
 * a provider and cannot be passed through the model port. */
export const LOCAL_LOOKUP = '@local-lookup';
export interface LocalLookup {
  protocol: 'proof';
  pin: typeof LOCAL_LOOKUP;
  name: '';
  model: '';
}
export interface HostProfile {
  providerId: string;
  name: string;
  model: string;
  protocol: 'messages' | 'chat' | 'responses' | 'gemini';
  origin: string;
  pin: string;
}
export interface HostOptions {
  models: HostProfile[];
  checks: { id: CheckId; command: string }[];
  parallel: number;
}
/** Explicit work assignments. Only the user can select different model
 * profiles. Links are 1-based and may refer only to earlier roles. */
export interface HostBranch {
  title: string;
  task: string;
  after: number[];
  profile?: string;
  /** Optional user-previewed evidence for this investigator only. */
  quotation?: string;
}
export interface HostInput {
  exactReview?: boolean;
  localAnswer?: boolean;
  reference?: string;
  branches?: HostBranch[];
  objective: string;
  cwd: string;
  mode: HostMode;
  profile: string;
  reviewer?: string;
  check?: CheckId;
  maxCalls: number;
  tokenLimit: number;
  maxRepairs: number;
  minutes: number;
}
export interface HostStep {
  /** Current line supporting a request for another independent review. */
  citation?: { path: string; line: number };
  branch?: number;
  kind: 'host';
  id: string;
  title: string;
  role: HostRole;
  dependsOn: string[];
  instruction?: string;
  source?: string;
}
export interface HostUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  unknown: boolean;
  costUsd: number;
  costUnknown: boolean;
  /** Some endpoints report input and output but no cache counter. */
  cacheUnknown?: boolean;
}
export interface HostCall {
  id: string;
  nodeId: string;
  at: number;
  pin: string;
  durationMs?: number;
  usage?: HostUsage;
  status: 'started' | 'ok' | 'failed' | 'interrupted';
}
export interface HostTool {
  nodeId: string;
  at: number;
  kind: 'list' | 'read' | 'search';
  target: string;
  ok: boolean;
  /** User/model-selected line windows must survive future retrieval hints. */
  explicitLine?: boolean;
  profiledRows?: number;
  spans?: [number, number][];
  shared?: boolean;
  digest?: string;
  line?: number;
  lines?: number;
  bytes: number;
}
export interface HostChange {
  path: string;
  before: string | null;
  after: string;
  find: string;
  replace: string;
  line: number;
}
export interface HostPatch {
  id: string;
  nodeId: string;
  changes: HostChange[];
  choice?: 'approve' | 'revise' | 'reject';
  decidedAt?: number;
  feedback?: string;
  applyingAt?: number;
  appliedAt?: number;
}
export interface CheckResult {
  id: CheckId;
  command: string;
  startedAt: number;
  durationMs: number;
  exitCode: number | null;
  signal?: string;
  timeout: boolean;
  empty?: boolean;
  output: string;
  outputHash: string;
  version: string;
  readThrough?: number;
  ok: boolean;
}
export interface HostRecord {
  seq: number;
  at: number;
  nodeId?: string;
  kind: 'start' | 'run' | 'result' | 'decision' | 'pause' | 'resume' | 'stop' | 'check' | 'retry' | 'waiting' | 'done';
  message: string;
}
export interface HostFact {
  path: string;
  expression: string;
  result: string;
}
export interface HostState {
  exactReview?: boolean;
  localAnswer?: boolean;
  proof?: { kind: 'expression' | 'cell'; path: string; nodeId: string; line?: number };
  reference?: string;
  branches?: (Omit<HostBranch, 'profile'> & { profile?: HostProfile })[];
  fact?: HostFact;
  version: 1;
  revision: number;
  rootId: string;
  mode: HostMode;
  profile: HostProfile | LocalLookup;
  reviewer?: HostProfile;
  check?: CheckId;
  limits: { maxCalls: number; tokenLimit: number; maxRepairs: number; minutes: number };
  repairs: number;
  elapsedMs: number;
  activeAt?: number;
  paused?: boolean;
  gate?: string;
  uncertain?: boolean;
  usage: HostUsage;
  calls: HostCall[];
  tools: HostTool[];
  events: HostRecord[];
  patches: HostPatch[];
  checks: CheckResult[];
  draft?: string;
  verdict?: string;
  answer?: string;
}
export type HostDecision = {
  runId: string;
  gate: string;
  decision: 'approve' | 'revise' | 'reject';
  feedback?: string;
};
export type HostRequest =
  | { kind: 'orchestra.host.options' }
  | { kind: 'orchestra.host.start'; input: HostInput }
  | { kind: 'orchestra.host.pause'; runId: string }
  | ({ kind: 'orchestra.host.decide' } & HostDecision);
