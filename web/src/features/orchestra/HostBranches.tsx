import { useRef, useState } from 'react';
import type { HostBranch } from '@shared';
import { tr } from '@/i18n';
import { Icon } from '@/ui/icons';
import { Select } from '@/ui/Select';
import { validateBranches, withoutBranch } from './host-branches';

interface Props {
  rows: HostBranch[];
  initiallyOpen?: boolean;
  set: (rows: HostBranch[]) => void;
  models: { label: string; value: string; description: string }[];
  maxCalls: number;
}

function checks(): HostBranch[] {
  return [
    { title: tr('实现调查'), task: tr('找出相关实现和调用关系。引用具体文件，说明现有行为。'), after: [] },
    { title: tr('边界审查'), task: tr('独立寻找反例、边界条件和缺失的测试。区分事实与猜测。'), after: [] },
    {
      title: tr('交叉核对'),
      task: tr('核对两份调查的冲突与遗漏。保留未解决的分歧，提出可验证的验收条件。'),
      after: [1, 2],
    },
  ];
}
export function HostBranches({ rows, set, models, maxCalls, initiallyOpen }: Props) {
  const [undo, stash] = useState<HostBranch[]>();
  const change = (next: HostBranch[], remember = false) => {
    stash(remember ? rows : undefined);
    set(next);
  };
  const panel = useRef<HTMLDetailsElement>(null);
  const [showTeam] = useState(() => initiallyOpen || rows.some((r) => r.quotation !== undefined));
  const { error, depth } = validateBranches(
    rows,
    models.map((m) => m.value),
    maxCalls,
  );
  const message =
    error === 'empty'
      ? tr('请填写每个角色的名称和调查任务。')
      : error === 'duplicate'
        ? tr('角色名称需要各不相同。')
        : error === 'quote'
          ? tr('每份角色引用最多 8,000 字，请缩短后再开始。')
          : error === 'model'
            ? tr('分工中的模型已变更，请重新选择。')
            : error === 'calls'
              ? tr('至少需要 {n} 次调用，请提高上限或减少角色。', { n: rows.length + 2 })
              : error
                ? tr('请检查角色之间的依赖关系。')
                : '';
  const update = (i: number, p: Partial<HostBranch>) => change(rows.map((r, j) => (i === j ? { ...r, ...p } : r)));
  const add = () => {
    const n = rows.length + 1;
    change([...rows, { title: '', task: '', after: [] }]);
    requestAnimationFrame(() =>
      panel.current?.querySelector<HTMLInputElement>('[data-row="' + n + '"] input')?.focus(),
    );
  };
  return (
    <div className="host-team">
      <details ref={panel} open={showTeam || undefined}>
        <summary>
          <Icon name="branch" size={15} />
          <span>{tr('调查分工')}</span>
          <small>{rows.length ? tr('{n} 个角色', { n: rows.length }) : tr('自动拆解')}</small>
          <Icon name="chevronDown" size={14} />
        </summary>
        <div className="host-team-body">
          <p className="host-caption">{tr('角色独立只读调查，按选中的依赖接收结论。执行模型汇总全部结果。')}</p>
          {undo && (
            <button type="button" className="btn xs ghost" onClick={() => change(undo)}>
              {tr('撤销移除，恢复 {n} 个角色', { n: undo.length })}
            </button>
          )}
          {!rows.length ? (
            <button type="button" className="host-example" onClick={() => change(checks())}>
              <Icon name="orchestra" size={18} />
              <span>
                <b>{tr('并行调查与交叉核对')}</b>
                <small>{tr('两路独立调查，第三位核对分歧')}</small>
              </span>
              <Icon name="plus" size={15} />
            </button>
          ) : (
            <div className="host-actions">
              {depth && (
                <small>
                  {tr('{n} 轮调查 · 至少 {calls} 次调用', { n: Math.max(...depth), calls: rows.length + 2 })}
                </small>
              )}
              <button type="button" className="btn ghost xs" onClick={() => change([], true)}>
                {tr('恢复自动拆解')}
              </button>
            </div>
          )}
          {rows.map((row, i) => (
            <section key={i} data-row={i + 1} className="host-role">
              <div className="host-row">
                <span className="host-index">{i + 1}</span>
                <input
                  className="field"
                  value={row.title}
                  maxLength={64}
                  placeholder={tr('角色名称')}
                  aria-label={tr('角色 {n} 的名称', { n: i + 1 })}
                  onChange={(e) => update(i, { title: e.target.value })}
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => change(withoutBranch(rows, i + 1), true)}
                  aria-label={tr('移除角色 {n}', { n: i + 1 })}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
              <textarea
                className="field"
                rows={2}
                maxLength={640}
                value={row.task}
                placeholder={tr('这位角色负责查清什么？')}
                aria-label={tr('角色 {n} 的任务', { n: i + 1 })}
                onChange={(e) => update(i, { task: e.target.value })}
              />
              {row.quotation !== undefined && (
                <div className="host-quote">
                  <div className="host-subheading">
                    <small>
                      {tr('角色 {n} 的公开引用', { n: i + 1 })} · {row.quotation.length.toLocaleString()} / 8,000
                    </small>
                    <button
                      type="button"
                      className="btn ghost xs"
                      onClick={() =>
                        change(
                          rows.map((r, j) => (i === j ? { ...r, quotation: undefined } : r)),
                          true,
                        )
                      }
                    >
                      {tr('移除引用')}
                    </button>
                  </div>
                  <textarea
                    className="field"
                    rows={3}
                    maxLength={8000}
                    value={row.quotation}
                    aria-label={tr('角色 {n} 的公开引用', { n: i + 1 })}
                    onChange={(e) => update(i, { quotation: e.target.value })}
                  />
                </div>
              )}
              <Select
                className="field"
                searchable
                value={row.profile ?? ''}
                aria-label={tr('角色 {n} 的模型', { n: i + 1 })}
                options={[{ value: '', label: tr('沿用执行模型') }, ...models]}
                onValueChange={(v) => update(i, { profile: String(v) || undefined })}
              />
              {i > 0 && (
                <div className="host-links" role="group" aria-label={tr('角色 {n} 等待的调查', { n: i + 1 })}>
                  <small>{tr('等待')}</small>
                  {rows.slice(0, i).map((prev, j) => {
                    const active = row.after.includes(j + 1);
                    return (
                      <button
                        key={j}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          update(i, {
                            after: active
                              ? row.after.filter((n) => n !== j + 1)
                              : [...row.after, j + 1].sort((a, b) => a - b),
                          })
                        }
                      >
                        {active && <Icon name="check" size={11} />}
                        <bdi>{prev.title.trim() || tr('角色 {n}', { n: j + 1 })}</bdi>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          ))}
          {rows.length < 6 && (
            <button className="btn sm ghost" type="button" onClick={add}>
              <Icon name="plus" size={14} />
              {tr('添加调查角色')}
            </button>
          )}
        </div>
      </details>
      {message && (
        <p className="host-issue" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
