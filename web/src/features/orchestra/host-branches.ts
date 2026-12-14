import type { HostBranch, HostState, HostInput, OrchRun } from '@shared';

/** Only user-authored configuration. Never replay grants, results, receipts,
 * generated plans, discussions, or a previously approved patch. */
export function reuseInput(run: Pick<OrchRun, 'input' | 'cwd'>, h: HostState): HostInput {
  // A transferred objective may ask the model to check the very quotes
  // removed here. Require a fresh task before it can be submitted.
  const transferred = !!h.reference || h.branches?.some((b) => !!b.quotation);
  return {
    cwd: run.cwd,
    objective: transferred ? '' : run.input,
    mode: h.mode,
    profile: h.profile.pin,
    reviewer: h.reviewer?.pin,
    exactReview: h.exactReview,
    localAnswer: h.localAnswer,
    check: h.check,
    maxRepairs: h.limits.maxRepairs,
    maxCalls: h.limits.maxCalls,
    minutes: h.limits.minutes,
    tokenLimit: h.limits.tokenLimit,
    branches: h.branches?.map(({ title, task, after, profile }) => ({
      title,
      task,
      after: [...after],
      profile: profile?.pin,
    })),
  };
}

export function withoutBranch(rows: HostBranch[], number: number) {
  return rows
    .filter((_, i) => i + 1 !== number)
    .map((row) => ({
      ...row,
      after: row.after.filter((n) => n !== number).map((n) => (n > number ? n - 1 : n)),
    }));
}

export function validateBranches(rows: HostBranch[], available: string[], limit: number) {
  const titles = new Set<string>();
  const depth: number[] = [];
  for (const [i, row] of rows.entries()) {
    const title = row.title.trim().toLowerCase();
    if ((row.quotation?.length ?? 0) > 8000) return { error: 'quote' } as const;
    if (!title || !row.task.trim()) return { error: 'empty' } as const;
    if (
      title.length > 64 ||
      row.task.length > 640 ||
      rows.length > 6 ||
      new Set(row.after).size !== row.after.length ||
      row.after.some((n) => n < 1 || n > i || !Number.isInteger(n))
    )
      return { error: 'invalid' } as const;
    if (titles.has(title)) return { error: 'duplicate' } as const;
    if (row.profile && !available.includes(row.profile)) return { error: 'model' } as const;
    titles.add(title);
    depth.push(1 + Math.max(0, ...row.after.map((n) => depth[n - 1])));
  }
  if (rows.length && limit < rows.length + 2) return { error: 'calls' } as const;
  return { depth } as const;
}
