import { useState, useRef } from 'react';
import { checkCommand } from '@shared';
import type { HostInput, HostPatch, HostState, HostDecision, OrchRun, CheckResult } from '@shared';
import { tr } from '@/i18n';
import { useStore } from '@/store';
import { Icon } from '@/ui/icons';
import { copyText } from '@/ui/clipboard';
import { dlg } from '@/ui/dialog';
import { useRunTime } from '@/ui/useRunTime';
import { basename, fmtMs } from '@/util';
import { Markdown } from '@/features/chat/Markdown';
import { STATE_L } from './orch-graph';
import { reuseInput } from './host-branches';
import { HostMetrics, StepUsage } from './HostMetrics';
import { usageTitle } from './host-usage';
import { HostMap } from './HostMap';
import { orchAct } from './state';
import { HostFace } from './HostFace';
import './host.css';

interface Props {
  onReuse?: (value: HostInput) => void;
  run: OrchRun;
  host: HostState;
  busy: boolean;
  remove: () => Promise<void>;
  close: () => void;
}
const count = (u: HostState['usage']) => u.input + u.output + u.cacheRead + u.cacheWrite;
function Meter({ host: h }: { host: HostState }) {
  const ref = useRef<HTMLDivElement>(null);
  const now = useRunTime(ref, h.activeAt !== undefined);
  const time = h.elapsedMs + (h.activeAt ? Math.max(0, now - h.activeAt) : 0);
  const usage = h.usage;
  const tokens = count(usage).toLocaleString();
  return (
    <div className="host-meter" ref={ref}>
      <span>
        <Icon name="gauge" size={13} />
        {h.profile.protocol === 'proof'
          ? tr('本机查值')
          : tr('{n}/{max} 次调用', { n: h.calls.length, max: h.limits.maxCalls })}
      </span>
      <span title={usage.unknown ? tr('部分用量未知') : usageTitle(h.calls)}>
        {tr('{n} Token', {
          n:
            (usage.unknown ? '≥ ' : '') +
            tokens +
            (h.limits.tokenLimit ? ' / ' + h.limits.tokenLimit.toLocaleString() : ''),
        })}
      </span>
      {h.profile.protocol !== 'proof' && (
        <span>{tr('{n}/{max} 次修正', { n: h.repairs, max: h.limits.maxRepairs })}</span>
      )}
      <span>{fmtMs(time)}</span>
    </div>
  );
}

function Changes({ patch }: { patch: HostPatch }) {
  return (
    <div className="host-patch">
      {patch.changes.map((c, i) => (
        <div key={i}>
          <div className="host-file">
            <Icon name="diff" size={13} />
            <bdi>{c.path}</bdi>
            <span>{c.before === null ? tr('新文件') : tr('第 {line} 行', { line: c.line })}</span>
          </div>
          {c.find && (
            <pre className="minus" dir="ltr">
              <code>{c.find}</code>
            </pre>
          )}
          {c.replace && (
            <pre className="plus" dir="ltr">
              <code>{c.replace}</code>
            </pre>
          )}
        </div>
      ))}
    </div>
  );
}
function Approval({ run, host: h, busy, patch }: Pick<Props, 'run' | 'host' | 'busy'> & { patch: HostPatch }) {
  const [editing, revise] = useState(false);
  const [feedback, write] = useState('');
  const decide = async (decision: HostDecision['decision']) => {
    if (
      decision === 'reject' &&
      !(await dlg.confirm(tr('拒绝本次修改并停止任务？'), {
        okLabel: tr('拒绝并停止'),
        danger: true,
        focusCancel: true,
      }))
    )
      return;
    await orchAct(run.id, {
      kind: 'orchestra.host.decide',
      runId: run.id,
      gate: patch.id,
      decision,
      feedback: decision === 'revise' ? feedback : undefined,
    });
  };
  return (
    <section className="host-approval">
      <h4>
        <Icon name="approval" size={16} />
        {tr('确认这次修改')}
      </h4>
      <p>{h.draft}</p>
      <Changes patch={patch} />
      <div className="host-check-line">
        <Icon name="terminal" size={14} />
        <code>{checkCommand(h.check!)}</code>
      </div>
      <p className="host-caption">{tr('确认后会写入下方目录并运行项目代码。验证失败不会自动撤销修改。')}</p>
      <div className="host-path" dir="ltr">
        {run.cwd}
      </div>
      {editing && (
        <textarea
          autoFocus
          maxLength={2000}
          rows={3}
          className="field"
          aria-label={tr('修改意见')}
          placeholder={tr('哪些地方需要调整？')}
          value={feedback}
          onChange={(e) => write(e.currentTarget.value)}
        />
      )}
      <div className="host-actions">
        {editing ? (
          <>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => revise(false)}>
              {tr('返回')}
            </button>
            <button
              type="button"
              className="btn sm primary"
              disabled={busy || !feedback.trim()}
              onClick={() => void decide('revise')}
            >
              {tr('提交修改意见')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void decide('reject')}>
              {tr('拒绝')}
            </button>
            {h.repairs < h.limits.maxRepairs && (
              <button type="button" className="btn sm" disabled={busy} onClick={() => revise(true)}>
                {tr('要求修改')}
              </button>
            )}
            <button type="button" className="btn sm primary" disabled={busy} onClick={() => void decide('approve')}>
              <Icon name="check" size={13} />
              {tr('写入并验证')}
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function Check({ receipt: r }: { receipt: CheckResult }) {
  const status = r.timeout
    ? tr('超时')
    : r.empty
      ? tr('未发现测试')
      : r.signal || tr('退出码 {n}', { n: r.exitCode ?? '?' });
  return (
    <details className="host-check" data-ok={r.ok} open={!r.ok}>
      <summary>
        <Icon name={r.ok ? 'checkCircle' : 'alert'} size={15} />
        <code>{r.command}</code>
        <span>{status}</span>
        <Icon name="chevronDown" size={13} />
      </summary>
      <p>{tr('文件版本 {version} · 耗时 {time}', { version: r.version.slice(0, 12), time: fmtMs(r.durationMs) })}</p>
      {r.output && <pre dir="ltr">{r.output}</pre>}
    </details>
  );
}

function Steps({ run, host: h }: Pick<Props, 'run' | 'host'>) {
  const [focus, select] = useState<string | null>(null);
  const [map, toggle] = useState(false);
  const current =
    run.workflow.find((n) => run.nodes[n.id].state === 'waiting') ??
    run.workflow.find((n) => run.nodes[n.id].state === 'running') ??
    run.workflow.find((n) => run.nodes[n.id].state === 'failed') ??
    [...run.workflow].reverse().find((n) => run.nodes[n.id].state === 'done') ??
    run.workflow.at(-1);
  const step = run.workflow.find((n) => n.id === focus) ?? current;
  if (!step) return null;
  const result = run.nodes[step.id];
  const seen = h.tools.filter((t) => t.nodeId === step.id);
  const calls = h.calls.filter((c) => c.nodeId === step.id);
  const branch = step.kind === 'host' && step.branch ? h.branches?.[step.branch - 1] : undefined;
  const prior = h.patches.find((p) => p.nodeId === step.id);
  return (
    <section className="host-steps">
      <div className="host-subheading">
        <h4>{tr('执行路径')}</h4>
        <button type="button" className="btn xs ghost" aria-pressed={map} onClick={() => toggle(!map)}>
          <Icon name={map ? 'tasks' : 'orchestra'} size={13} />
          {map ? tr('步骤') : tr('分工图')}
        </button>
      </div>
      {map ? (
        <HostMap run={run} selected={step.id} onSelect={select} />
      ) : (
        <ol>
          {run.workflow.map((s, i) => {
            const n = run.nodes[s.id];
            return (
              <li key={s.id} data-state={n.state}>
                <button type="button" onClick={() => select(s.id)} aria-current={step.id === s.id ? 'step' : undefined}>
                  <span className="host-point">
                    {n.state === 'done' ? <Icon name="check" size={11} /> : String(i + 1)}
                  </span>
                  <span>{s.title}</span>
                  <small>{n.queued ? tr('排队中') : STATE_L[n.state]}</small>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <div className="host-detail">
        <div className="host-subheading">
          <strong>{step.title}</strong>
          {focus && focus !== current?.id && (
            <button type="button" className="btn xs ghost" onClick={() => select(null)}>
              {tr('跟随最新')}
            </button>
          )}
        </div>
        {step.kind === 'host' && step.instruction && <p>{step.instruction}</p>}
        {branch?.quotation && (
          <details className="host-quote" key={step.id}>
            <summary>
              <Icon name="quote" size={14} />
              {tr('该角色的公开引用')}
              <Icon name="chevronDown" size={13} />
            </summary>
            <blockquote className="host-output" dir="auto">
              {branch.quotation}
            </blockquote>
          </details>
        )}
        {result.error && <p>{result.error}</p>}
        {result.output && !(step.kind === 'host' && step.role === 'deliver') && (
          <div className="host-output">{result.output}</div>
        )}
        {!!calls.length && (
          <p className="host-caption">
            {tr('{n} 次调用', { n: calls.length })} ·{' '}
            {step.kind === 'host' && step.role === 'review' && h.reviewer
              ? h.reviewer.model
              : (branch?.profile?.model ?? h.profile.model)}
          </p>
        )}
        {!!calls.length && <StepUsage calls={calls} />}
        {seen.map((r, i) => (
          <div className="host-read" key={i}>
            <Icon
              name={r.ok ? (r.kind === 'list' ? 'folder' : r.kind === 'read' ? 'read' : 'search') : 'alert'}
              size={13}
            />
            <bdi>{r.target}</bdi>
            {r.shared && <small>{tr('共用查询')}</small>}
            <small>
              {!r.ok
                ? tr('不可用')
                : r.profiledRows
                  ? tr('已核对 {n} 条记录', { n: r.profiledRows })
                  : r.spans
                    ? tr('第 {line} 行', { line: r.spans.map(([a, b]) => (a === b ? a : a + '–' + b)).join(', ') })
                    : r.line
                      ? tr('第 {line} 行', { line: r.line })
                      : tr('{n} 字节', { n: r.bytes })}
            </small>
          </div>
        ))}
        {prior && prior.choice && (
          <details className="host-subdetails">
            <summary>{prior.appliedAt ? tr('已写入的修改') : tr('修改提案')}</summary>
            <Changes patch={prior} />
            {prior.feedback && <p>{prior.feedback}</p>}
          </details>
        )}
      </div>
    </section>
  );
}

export default function HostRunView({ run, host: h, busy, remove, close, onReuse }: Props) {
  const live = run.state === 'running' || run.state === 'waiting';
  const local = run.state === 'done' && !!h.proof && h.localAnswer && !h.calls.length;
  const gate = h.gate ? h.patches.find((p) => p.id === h.gate) : undefined;
  const paused = !!h.paused;
  const canPause =
    run.state === 'running' &&
    !run.workflow.some(
      (s) =>
        s.kind === 'host' &&
        ['apply', 'check', 'gate'].includes(s.role) &&
        ['pending', 'running'].includes(run.nodes[s.id].state),
    );
  const status = paused ? tr('已暂停') : gate ? tr('等待确认') : STATE_L[run.state];
  const stop = async () => {
    if (
      await dlg.confirm(tr('取消这次运行？'), {
        message: tr('会停止后续步骤，已经写入的文件会保留。'),
        danger: true,
        focusCancel: true,
        okLabel: tr('取消运行'),
      })
    )
      await orchAct(run.id, { kind: 'orchestra.run.cancel', runId: run.id });
  };
  const copy = async () => {
    try {
      await copyText(h.answer!);
      useStore.getState().toast(tr('已复制'), true);
    } catch {
      useStore.getState().toast(tr('复制失败'));
    }
  };
  return (
    <section className="host-scope">
      <div className="host-run host-inner" data-state={run.state}>
        <div className="host-heading">
          <HostFace
            pose={
              gate
                ? 'note'
                : paused
                  ? 'coffee'
                  : run.state === 'running'
                    ? 'type'
                    : run.state === 'done'
                      ? 'star'
                      : run.state === 'failed'
                        ? 'stun'
                        : 'idle'
            }
          />
          <div>
            <div className="host-state" role="status">
              {status} · {basename(run.cwd)}
            </div>
            <h3>{run.name}</h3>
          </div>
          <button type="button" className="icon-btn" aria-label={tr('关闭')} onClick={close}>
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="host-actions host-controls">
          <details className="host-goal">
            <summary>
              {tr('任务详情')}
              <Icon name="chevronDown" size={13} />
            </summary>
            <p className="host-output">{run.input}</p>
            {h.reference && (
              <p className="host-output">
                <strong>{tr('引用群聊发言')}</strong>
                {'\n'}
                {h.reference}
              </p>
            )}
            <p className="host-path">{run.cwd}</p>
            {h.profile.protocol === 'proof' ? (
              <p>{tr('本机查值')}</p>
            ) : (
              <>
                <p>
                  {tr('执行模型')} · {h.profile.name} · {h.profile.model}
                </p>
                <p>
                  {h.proof ? (
                    tr('已在本机复核')
                  ) : (
                    <>
                      {h.exactReview && !h.verdict ? tr('本机优先复核') : tr('复核模型')} ·{' '}
                      {(h.reviewer ?? h.profile).name} · {(h.reviewer ?? h.profile).model}
                    </>
                  )}
                </p>
              </>
            )}
            <p>
              {tr('时间上限 {n} 分钟', { n: h.limits.minutes })} ·{' '}
              {h.profile.protocol === 'proof'
                ? tr('未调用模型')
                : local
                  ? tr('本机完成，未调用模型')
                  : h.usage.costUnknown || !h.calls.length
                    ? tr('费用未知')
                    : tr('估计费用 ${price}', { price: h.usage.costUsd.toFixed(4) })}
            </p>
          </details>
          {canPause && (
            <button
              type="button"
              className="btn sm ghost"
              disabled={busy}
              onClick={() => void orchAct(run.id, { kind: 'orchestra.host.pause', runId: run.id })}
            >
              <Icon name="pause" size={13} />
              {tr('暂停')}
            </button>
          )}
          {paused && (
            <button
              type="button"
              className="btn sm primary"
              disabled={busy}
              onClick={() => void orchAct(run.id, { kind: 'orchestra.run.resume', runId: run.id })}
            >
              <Icon name="play" size={13} />
              {tr('继续')}
            </button>
          )}
          {live && !gate && (
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void stop()}>
              <Icon name="stop" size={13} />
              {tr('取消')}
            </button>
          )}
          {!live && onReuse && (
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => onReuse(reuseInput(run, h))}>
              <Icon name="copy" size={13} />
              {tr('复用任务设置')}
            </button>
          )}
          {!live && (
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              aria-label={tr('删除运行记录')}
              onClick={() => void remove()}
            >
              <Icon name="trash" size={14} />
            </button>
          )}
        </div>
        <div>
          <Meter host={h} />
          <HostMetrics run={run} h={h} />
        </div>
        {run.error && (
          <div className="host-error" role="status">
            {run.error}
          </div>
        )}
        {gate && <Approval key={gate.id} patch={gate} run={run} host={h} busy={busy} />}
        {h.answer && run.state === 'done' && (
          <section className="host-result">
            <div className="host-subheading">
              <h4>{tr('交付结果')}</h4>
              <button type="button" className="btn xs ghost" onClick={() => void copy()}>
                <Icon name="copy" size={13} />
                {tr('复制')}
              </button>
            </div>
            {local ? (
              <>
                <code className="host-output">{h.answer}</code>
                <p className="host-caption">{tr('本机完成，未调用模型')}</p>
              </>
            ) : (
              <Markdown text={h.answer} />
            )}
            {h.fact && (
              <p className="host-caption">
                {tr('静态核对')} ·{' '}
                <code>
                  {h.fact.expression} = {h.fact.result}
                </code>
              </p>
            )}
            {h.verdict && (
              <p className="host-verdict">
                <Icon name="checkCircle" size={15} />
                <span>{h.verdict}</span>
              </p>
            )}
          </section>
        )}
        {h.checks.length > 0 && (
          <div className="host-checks">
            {h.checks.map((r, i) => (
              <Check receipt={r} key={i} />
            ))}
          </div>
        )}
        <Steps run={run} host={h} />
        <details className="host-journal">
          <summary>
            {tr('执行记录')}
            <small>{h.events.length}</small>
            <Icon name="chevronDown" size={14} />
          </summary>
          {h.events.map((e) => (
            <div key={e.seq}>
              <time>{new Date(e.at).toLocaleTimeString()}</time>
              <span>{e.message}</span>
            </div>
          ))}
        </details>
      </div>
    </section>
  );
}
