import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { HostBranches } from './HostBranches';
import { validateBranches } from './host-branches';
import { LOCAL_LOOKUP } from '@shared';
import type { HostBranch, HostOptions, HostInput, CheckId, HostMode, OrchRun } from '@shared';
import { tr } from '@/i18n';
import { useStore } from '@/store';
import { ws } from '@/ws/client';
import { Icon } from '@/ui/icons';
import { Select } from '@/ui/Select';
import { pickFolder } from '@/ui/pick-folder';
import { folderLabels } from '../sidebar/folders';
import { orchAct, trackEditor, useOrch, useOrchBusy } from './state';
import { HostFace } from './HostFace';
import './host.css';

interface Props {
  team?: HostBranch[];
  draft?: HostInput;
  cwd: string;
  seed: string;
  reference?: string;
  page: boolean;
  started: (id: string) => void;
  close: () => void;
}

export default function HostForm({ cwd: initial, seed, draft, reference: quote, team, page, started, close }: Props) {
  const workspaces = useStore((s) => s.workspaces);
  const providers = useStore((s) => s.providers);
  const [cwd, folder] = useState(initial);
  const [reference, setReference] = useState(quote ?? '');
  const [objective, write] = useState(seed);
  const field = useRef<HTMLTextAreaElement>(null);
  const selectExample = useRef('');
  // Select the sample path, ready to be replaced. Only an empty goal or a
  // pristine example may be replaced. Switching tabs never clears a goal.
  useLayoutEffect(() => {
    const file = selectExample.current;
    if (!file || !field.current) return;
    selectExample.current = '';
    const begin = objective.indexOf(file);
    field.current.focus();
    if (begin >= 0) field.current.setSelectionRange(begin, begin + file.length);
  }, [objective]);
  const [mode, selectMode] = useState<HostMode>(draft?.mode ?? 'inspect');
  const initialOffline = draft?.profile === LOCAL_LOOKUP;
  const [offline, setOffline] = useState(initialOffline);
  const initialPin = initialOffline ? '' : (draft?.profile ?? '');
  const [profile, model] = useState(initialPin);
  const initialReviewer = draft?.reviewer ?? (!draft || draft.localAnswer ? 'local' : draft.exactReview ? 'exact' : '');
  const [reviewChoice, review] = useState(initialReviewer);
  const [branches, setBranches] = useState<HostBranch[]>(draft?.branches ?? team ?? []);
  const [check, choose] = useState<CheckId>(draft?.check ?? 'node');
  const [maxRepairs, repairs] = useState(draft?.maxRepairs ?? 1);
  const [tokenLimit, tokens] = useState(draft?.tokenLimit ?? 0);
  const [maxCalls, calls] = useState(draft?.maxCalls ?? 20);
  const [minutes, time] = useState(draft?.minutes ?? 15);
  const [options, received] = useState<HostOptions>();
  const [error, failed] = useState('');
  const [refresh, load] = useState(0);
  const busy = useOrchBusy((s) => !!s.keys['host-start']);
  const edit = !offline && mode === 'edit';
  const canLookup = !branches.length && quote === undefined;
  const examples = offline
    ? [
        { path: 'prices.csv', name: tr('表格'), text: tr('读取 prices.csv，查询 sku 为 HP-01 的 price，只输出值。') },
        { path: 'item.json', name: tr('JSON 字段'), text: tr('读取 item.json，只返回 shipment 的值。') },
        { path: 'price.mjs', name: tr('计算'), text: tr('读取 price.mjs，计算 sum(7,5) 的结果，只输出数字。') },
      ]
    : [];
  const sample = examples.find((x) => x.text === objective);
  const allowExact = !edit && !branches.length && !reference.trim();
  const local = allowExact && reviewChoice === 'local';
  const exact = local || (allowExact && reviewChoice === 'exact');
  const reviewer = reviewChoice === 'exact' || reviewChoice === 'local' ? '' : reviewChoice;
  const dirty =
    reference !== (quote ?? '') ||
    JSON.stringify(branches) !== JSON.stringify(draft?.branches ?? team ?? []) ||
    objective !== seed ||
    mode !== (draft?.mode ?? 'inspect') ||
    offline !== initialOffline ||
    profile !== initialPin ||
    cwd !== initial ||
    minutes !== (draft?.minutes ?? 15) ||
    maxCalls !== (draft?.maxCalls ?? 20) ||
    maxRepairs !== (draft?.maxRepairs ?? 1) ||
    tokenLimit !== (draft?.tokenLimit ?? 0) ||
    reviewChoice !== initialReviewer ||
    check !== (draft?.check ?? 'node');
  useEffect(() => trackEditor(page, dirty), [page, dirty]);
  useEffect(() => {
    let alive = true;
    failed('');
    void ws
      .request<HostOptions>({ kind: 'orchestra.host.options' })
      .then((data) => {
        if (!alive) return;
        received(data);
        // Never silently switch a stale reviewer to the execution profile.
      })
      .catch((e) => {
        if (alive) {
          received(undefined);
          failed(e.message);
        }
      });
    return () => {
      alive = false;
    };
  }, [providers, refresh]);
  const models =
    options?.models.map((m) => ({ label: m.model, value: m.pin, description: m.name + ' · ' + m.origin })) ?? [];
  const selected = options?.models.find((m) => m.pin === profile);
  const second = options?.models.find((m) => m.pin === reviewer);
  const extras = branches.map((b) => options?.models.find((m) => m.pin === b.profile)?.origin);
  const sources = [...new Set([selected?.origin, second?.origin, ...extras].filter(Boolean))].join(' · ');
  const valid = !validateBranches(
    branches,
    models.map((m) => m.value),
    maxCalls,
  ).error;
  const paths = [...new Set([cwd, ...workspaces.map((w) => w.path)])].filter(Boolean);
  const labels = folderLabels(paths);
  const pick = async () => {
    try {
      const p = await pickFolder({ start: cwd || undefined, title: tr('选择项目文件夹') });
      if (p) folder(p);
    } catch (e) {
      useStore.getState().toast((e as Error).message);
    }
  };
  const missing = !offline && !!options && ((!!profile && !selected) || (!!reviewer && !second));
  const canStart =
    (offline ? canLookup : !!selected) &&
    !missing &&
    (!edit || options?.checks.some((c) => c.id === check)) &&
    reference.length <= 8000 &&
    valid &&
    !!cwd &&
    !!objective.trim() &&
    objective.length <= 8000 &&
    !busy;
  const needed = !objective.trim()
    ? tr('填写任务目标')
    : !cwd
      ? tr('选择项目文件夹')
      : !selected && !offline
        ? tr('选择执行模型')
        : !valid
          ? tr('检查调查分工')
          : '';
  const launch = async () => {
    if (!canStart) return;
    const assignments = branches.map(({ quotation, ...row }) => ({
      ...row,
      quotation: quotation?.trim() || undefined,
    }));
    const input: HostInput = offline
      ? {
          cwd,
          mode: 'inspect',
          objective: objective.trim(),
          profile: LOCAL_LOOKUP,
          localAnswer: true,
          exactReview: true,
          maxCalls: 4,
          maxRepairs: 0,
          tokenLimit: 0,
          minutes: 1,
        }
      : {
          cwd,
          mode,
          reference: reference.trim() || undefined,
          branches: assignments.length ? assignments : undefined,
          objective: objective.trim(),
          profile,
          reviewer: reviewer || undefined,
          exactReview: exact || undefined,
          localAnswer: local || undefined,
          check: edit ? check : undefined,
          maxRepairs,
          maxCalls,
          minutes,
          tokenLimit,
        };
    const run = await orchAct<OrchRun>('host-start', { kind: 'orchestra.host.start', input });
    if (!run) return;
    useOrch.setState((s) => (s.full[run.id] ? s : { full: { ...s.full, [run.id]: run } }));
    started(run.id);
  };
  return (
    <section className="host-scope">
      <div className="host-form host-inner">
        <div className="host-heading">
          <HostFace pose={edit ? 'code' : 'book'} />
          <div>
            <h3>{tr('自主任务')}</h3>
            <p>{tr('拆解目标，按需并行，再独立复核。')}</p>
          </div>
          <button type="button" className="icon-btn" aria-label={tr('关闭')} onClick={close}>
            <Icon name="close" size={16} />
          </button>
        </div>
        {draft && (
          <p className="host-caption">
            {!draft.objective
              ? tr('已移除旧发言和相关目标。请填写新目标，并核对每个角色的任务。')
              : tr('已带入任务设置。请核对目标和模型，旧的引用、结果与写入许可不会沿用。')}
          </p>
        )}
        <div className="host-mode" data-lookup={canLookup || undefined}>
          <button
            type="button"
            aria-pressed={!edit && !offline}
            onClick={() => {
              setOffline(false);
              selectMode('inspect');
            }}
          >
            <Icon name="search" size={15} />
            {tr('只读调研')}
          </button>
          <button
            type="button"
            aria-pressed={edit}
            onClick={() => {
              setOffline(false);
              selectMode('edit');
            }}
          >
            <Icon name="diff" size={15} />
            {tr('修改并验证')}
          </button>
          {canLookup && (
            <button type="button" aria-pressed={offline} onClick={() => setOffline(true)}>
              <Icon name="shield" size={15} />
              {tr('本机查值')}
            </button>
          )}
        </div>
        <div className="host-brief">
          <textarea
            ref={field}
            className="field"
            aria-label={tr('任务目标')}
            rows={4}
            maxLength={8000}
            value={objective}
            onChange={(e) => write(e.currentTarget.value)}
            placeholder={
              offline
                ? tr('读取 prices.csv，查询 sku 为 HP-01 的 price，只输出值。')
                : edit
                  ? tr('要改什么，怎样才算完成？可以写明文件和边界。')
                  : tr('想查清什么？可以写明问题、相关文件和期望的结论。')
            }
          />
          <div className="host-row">
            <Icon name="folder" size={15} />
            <Select
              searchable
              className="field"
              value={cwd}
              onValueChange={(v) => folder(String(v))}
              options={paths.map((p) => ({ value: p, label: labels.get(p) ?? p, description: p }))}
              title={cwd}
              aria-label={tr('工作目录')}
              placeholder={tr('选择项目文件夹')}
            />
            <button
              type="button"
              className="icon-btn"
              aria-label={tr('浏览文件夹')}
              title={tr('浏览文件夹')}
              onClick={() => void pick()}
            >
              <Icon name="more" size={16} />
            </button>
          </div>
        </div>
        {quote !== undefined && (
          <div className="host-quote">
            <div className="host-subheading">
              <h4>
                <Icon name="quote" size={14} />
                {tr('引用群聊发言')}
              </h4>
              <button type="button" className="btn xs ghost" onClick={() => setReference(reference ? '' : quote)}>
                {reference ? tr('移除引用') : tr('恢复引用')}
              </button>
            </div>
            {!!reference && (
              <>
                <textarea
                  className="field"
                  rows={3}
                  aria-label={tr('引用群聊发言')}
                  value={reference}
                  onChange={(e) => setReference(e.currentTarget.value)}
                />
                <p className={reference.length > 8000 ? 'host-issue' : 'host-caption'}>
                  {reference.length > 8000
                    ? tr('引用超过 8000 字，请节选后再开始。')
                    : branches.some((b) => b.quotation !== undefined)
                      ? tr('这段总结供未单独引用的角色、执行与复核模型核对。开始前可编辑或移除。')
                      : tr('仅带入这段公开发言供核对。开始后发送给所选模型，不读取私人笔记。')}
                </p>
              </>
            )}
          </div>
        )}
        {objective.length >= 7600 && (
          <small className="host-caption" role="status">
            {tr('{count} / 8000 字', { count: objective.length })}
          </small>
        )}
        {edit && (
          <div>
            <div className="host-field">
              <span>{tr('验证命令')}</span>
              <Select
                className="field"
                value={check}
                onValueChange={(v) => choose(v as CheckId)}
                aria-label={tr('验证命令')}
                options={options?.checks.map((c) => ({ label: c.command, value: c.id })) ?? []}
              />
            </div>
            <p className="host-caption">{tr('每次先展示修改，确认后才写入文件，并在本机执行项目代码。')}</p>
          </div>
        )}
        {offline ? (
          <div className="host-note">
            <Icon name="shield" size={15} />
            <span>
              {tr('只读取项目内的一个文件，不调用模型，不执行代码。没有唯一答案就停止。')}
              {(!objective.trim() || sample) && (
                <span className="host-examples" role="group" aria-label={tr('本机查值示例')}>
                  {examples.map((x) => (
                    <button
                      type="button"
                      key={x.path}
                      className="btn ghost xs"
                      title={x.text}
                      aria-pressed={x === sample}
                      onClick={() => {
                        if (x === sample) {
                          const start = objective.indexOf(x.path);
                          field.current?.focus();
                          if (start >= 0) field.current?.setSelectionRange(start, start + x.path.length);
                        } else {
                          selectExample.current = x.path;
                          write(x.text);
                        }
                      }}
                    >
                      {x.name}
                    </button>
                  ))}
                </span>
              )}
              {sample && <strong>{tr('这是示例，请把文件名和查询条件换成项目里的内容。')}</strong>}
            </span>
          </div>
        ) : !options || !models.length ? (
          <div className="host-connect">
            <Icon name="gateway" size={18} />
            <div>
              {error || (options ? tr('先添加支持文本对话的 API 模型，或连接本机模型。') : tr('加载中…'))}
              <p>{tr('支持 OpenAI、Anthropic、Gemini 和 Grok 的 API 配置。不会借用客户端登录。')}</p>
              <div className="host-actions">
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => useStore.getState().openSettings({ section: 'model', tab: 'models' })}
                >
                  {tr('模型设置')}
                  <Icon name="arrowRight" size={14} />
                </button>
                <button type="button" className="btn sm ghost" onClick={() => load((n) => n + 1)}>
                  <Icon name="refresh" size={13} />
                  {tr('刷新')}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="host-fields">
            <div className="host-field">
              <span>{tr('执行模型')}</span>
              <Select
                className="field"
                searchable
                value={profile}
                placeholder={tr('选择模型')}
                aria-label={tr('执行模型')}
                options={models}
                onValueChange={(v) => model(String(v))}
              />
            </div>
            <div className="host-field">
              <span>{tr('复核模型')}</span>
              <Select
                className="field"
                searchable
                value={exact ? reviewChoice : reviewer}
                aria-label={tr('复核模型')}
                options={[
                  ...(allowExact
                    ? [
                        {
                          value: 'local',
                          label: tr('本机优先解答'),
                          description: tr('只要一个值时，先尝试在本机查表或计算。无法确定时再调用模型。'),
                        },
                        {
                          value: 'exact',
                          label: tr('本机优先复核'),
                          description: tr('单文件查值或简单计算可在本机核对，其余交给执行模型独立复核。'),
                        },
                      ]
                    : []),
                  { value: '', label: tr('同一模型，独立复核') },
                  ...models,
                ]}
                onValueChange={(v) => review(String(v))}
              />
            </div>
          </div>
        )}
        {!offline && exact && !!selected && (
          <p className="host-caption">
            {local
              ? tr('只要一个值时，先尝试在本机查表或计算。无法确定时再调用模型。')
              : tr('单文件查值或简单计算可在本机核对，其余交给执行模型独立复核。')}
          </p>
        )}
        {missing && (
          <p role="status" className="host-issue">
            {tr('执行或复核模型已变更，请重新选择。')}
          </p>
        )}
        {branches.some((b) => b.quotation !== undefined) && (
          <p className="host-caption">
            {tr('每份角色引用只发给对应的调查模型。调查结论会交给后续角色、执行和复核模型。')}
          </p>
        )}
        {!offline && (
          <>
            <HostBranches
              initiallyOpen={!!team?.length}
              rows={branches}
              set={setBranches}
              models={models}
              maxCalls={maxCalls}
            />
            <details className="host-budget">
              <summary>
                <Icon name="gauge" size={15} />
                <span>{tr('预算与重试')}</span>
                <small>{tr('{n} 次调用 · {min} 分钟', { n: maxCalls, min: minutes })}</small>
                <Icon name="chevronDown" size={13} />
              </summary>
              <div className="host-fields">
                {(
                  [
                    [tr('最多调用'), maxCalls, calls, [6, 12, 20, 32, 48, 80]],
                    [tr('最多修正'), maxRepairs, repairs, [0, 1, 2, 3]],
                    [tr('运行分钟数'), minutes, time, [3, 5, 15, 30, 60, 120]],
                    [tr('Token 预算'), tokenLimit, tokens, [0, 8000, 24000, 64000, 128000, 256000]],
                  ] as const
                ).map(([label, value, set, choices]) => (
                  <div key={label} className="host-field">
                    <span>{label}</span>
                    <Select
                      className="field"
                      value={String(value)}
                      aria-label={label}
                      onValueChange={(v) => set(Number(v))}
                      options={[...new Set<number>([...choices, value])]
                        .sort((a, b) => a - b)
                        .map((n) => ({
                          value: String(n),
                          label: label === tr('Token 预算') && !n ? tr('不设上限') : n.toLocaleString(),
                        }))}
                    />
                  </div>
                ))}
                <p className="host-caption">
                  {tokenLimit
                    ? tr('设置 Token 预算后逐次请求。每次调用前核算，单次可能超出。用量未知时停止。')
                    : tr('最多同时运行 {n} 个步骤。等待确认不计时。', { n: options?.parallel ?? 1 })}
                </p>
              </div>
            </details>
          </>
        )}
        {!offline && selected && (
          <div className="host-note">
            <Icon name="shield" size={15} />
            <span>
              {edit
                ? tr('目标、相关文件片段、修改和验证摘要将发给所选模型。')
                : tr('目标和相关文件片段将发给所选模型。不会写文件或运行项目命令。')}
              <strong>{sources}</strong>
            </span>
          </div>
        )}
        {needed && !busy && !missing && (offline || !!models.length) && (
          <p className="host-caption" role="status">
            {tr('开始前还需要{action}。', { action: needed })}
          </p>
        )}
        <button type="button" className="btn primary host-go" disabled={!canStart} onClick={() => void launch()}>
          {busy ? tr('启动中…') : offline ? tr('在本机查询') : edit ? tr('生成修改方案') : tr('开始调研')}
          <Icon name="arrowRight" size={15} />
        </button>
      </div>
    </section>
  );
}
