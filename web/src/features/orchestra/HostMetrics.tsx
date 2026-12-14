import { useState } from 'react';
import type { HostCall, HostState, OrchRun } from '@shared';
import { tr } from '@/i18n';
import { useStore } from '@/store';
import { Icon } from '@/ui/icons';
import { Segmented } from '@/ui/Segmented';
import { copyText } from '@/ui/clipboard';
import { fmtMs } from '@/util';
import { afterFirstPerModel, anonymousStats, byProfile, callUsage } from './host-usage';

const number = (n: number) => n.toLocaleString();
const label = (u: ReturnType<typeof callUsage>) =>
  u.percent == null ? tr('未报告缓存') : tr('缓存 {n}%', { n: u.percent.toFixed(2) });
const amount = (u: ReturnType<typeof callUsage>) => (u.known === u.calls ? '' : '≥ ') + number(u.input + u.output);
const ratio = (u: ReturnType<typeof callUsage>) =>
  u.covered
    ? tr('读取 {read} / 输入 {total} Token', { read: number(u.read), total: number(u.coveredInput) })
    : tr('未报告缓存');

export function StepUsage({ calls }: { calls: HostCall[] }) {
  const u = callUsage(calls);
  return (
    <p className="host-caption host-step-usage">
      <span>{tr('{n} Token', { n: amount(u) })}</span>
      <span title={ratio(u)}>{label(u)}</span>
      {u.covered !== u.calls && u.covered > 0 && (
        <span>{tr('{n}/{total} 次有缓存数据', { n: u.covered, total: u.calls })}</span>
      )}
      {u.durationMs > 0 && <span>{fmtMs(u.durationMs)}</span>}
    </p>
  );
}

function Breakdown({ run, h }: { run: OrchRun; h: HostState }) {
  const [mode, group] = useState<'model' | 'step'>('step');
  const all = callUsage(h.calls),
    warm = callUsage(afterFirstPerModel(h.calls));
  const profiles = byProfile(h);
  const byModel = mode === 'model' && profiles.length > 1;
  const rows = byModel
    ? profiles
    : run.workflow.flatMap((step, index) => {
        const calls = h.calls.filter((c) => c.nodeId === step.id);
        return calls.length
          ? [{ title: step.title, num: index + 1, u: callUsage(calls), provider: '', warm: null }]
          : [];
      });
  const scale = Math.max(1, ...rows.map(({ u }) => u.input + u.output));
  const shared = h.tools.filter((t) => t.shared && t.ok).length;
  async function share() {
    try {
      await copyText(JSON.stringify(anonymousStats(run, h), null, 2));
      useStore.getState().toast(tr('已复制统计，不含模型名称、路径或对话内容'), true);
    } catch {
      useStore.getState().toast(tr('复制失败'));
    }
  }
  return (
    <div className="host-breakdown">
      {profiles.length > 1 && (
        <Segmented
          value={mode}
          onChange={group}
          label={tr('用量分组')}
          arrows
          options={[
            { value: 'step', label: tr('按步骤') },
            { value: 'model', label: tr('按模型') },
          ]}
        />
      )}
      <div className="host-legend">
        <span>{tr('输入 {n}', { n: number(all.input) })}</span>
        <span>{tr('其中缓存读取 {n}', { n: all.covered ? number(all.read) : '—' })}</span>
        <span>{tr('输出 {n}', { n: number(all.output) })}</span>
      </div>
      {rows.map(({ title, num, u, provider, warm: w }) => (
        <div className="host-bill-row" key={num}>
          <bdi title={provider ? provider + ' · ' + title : title}>
            {num} · {title}
          </bdi>
          <div className="host-bar" aria-hidden="true">
            {[u.input - u.read, u.read, u.output].map((n, i) => (
              <i key={i} style={{ width: (100 * n) / scale + '%' }} />
            ))}
          </div>
          <span title={tr('{n} 次调用', { n: u.calls })}>{amount(u)}</span>
          <span title={ratio(u)}>{u.percent == null ? '—' : u.percent.toFixed(2) + '%'}</span>
          {byModel && (
            <small className="host-model-meter">
              <bdi>{provider}</bdi>
              <span>{tr('{n}/{total} 次有缓存数据', { n: u.covered, total: u.calls })}</span>
              {w && w.percent != null && <span>{tr('首次成功后 {n}%', { n: w.percent.toFixed(2) })}</span>}
            </small>
          )}
        </div>
      ))}
      <p className="host-caption">
        {ratio(all)} · {tr('{n}/{total} 次有缓存数据', { n: all.covered, total: all.calls })}
        {warm.percent != null && (
          <>
            {' '}
            · {tr('各模型首次成功后 {n}%', { n: warm.percent.toFixed(2) })} ({warm.covered}/{warm.calls})
          </>
        )}
      </p>
      {all.covered > 0 && (
        <p className="host-caption">
          {tr('未从缓存读取的输入 {n} Token', { n: number(all.coveredInput - all.read) })}
          {all.written > 0 && <> · {tr('其中写入缓存 {n}', { n: number(all.written) })}</>}
        </p>
      )}
      {all.covered !== all.calls && (
        <p className="host-caption">{tr('命中率只统计同时返回输入量和缓存读取量的请求。缺失数据不计为零。')}</p>
      )}
      {shared > 0 && (
        <p className="host-caption">{tr('并行步骤共用文件查询 {n} 次，不计入模型缓存。', { n: shared })}</p>
      )}
      <button className="btn xs ghost" type="button" onClick={() => void share()}>
        <Icon name="copy" size={13} />
        {tr('复制脱敏统计')}
      </button>
    </div>
  );
}

export function HostMetrics({ run, h }: { run: OrchRun; h: HostState }) {
  const [open, setOpen] = useState(false);
  if (!h.calls.length) return null;
  const u = callUsage(h.calls);
  return (
    <details className="host-metrics" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {tr('用量明细')}
        <small>
          {label(u)}
          {u.covered > 0 && u.covered !== u.calls ? ' · ' + tr('部分数据') : ''}
        </small>
        <Icon name="chevronDown" size={14} />
      </summary>
      {open && <Breakdown run={run} h={h} />}
    </details>
  );
}
