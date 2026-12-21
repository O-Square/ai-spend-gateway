import type { MonthlyReport } from './report.service.js';

type Row = Record<string, string | number | null>;

/** A plain-text table with aligned columns, for terminals and emails. */
export function table(rows: Row[], title: string): string {
  if (rows.length === 0) return `${title}\n  (none)\n`;
  const columns = Object.keys(rows[0]!);
  const cell = (v: Row[string]) => (v === null ? '-' : String(v));
  const widths = columns.map((c) =>
    Math.max(c.length, ...rows.map((r) => cell(r[c] ?? null).length)),
  );
  const line = (values: string[]) =>
    '  ' +
    values
      .map((v, i) =>
        // Numbers right-aligned, text left-aligned.
        /^-?[\d.,]+%?$/.test(v) ? v.padStart(widths[i]!) : v.padEnd(widths[i]!),
      )
      .join('  ')
      .trimEnd();
  return [
    title,
    line(columns),
    line(widths.map((w) => '-'.repeat(w))),
    ...rows.map((r) => line(columns.map((c) => cell(r[c] ?? null)))),
    '',
  ].join('\n');
}

/** The report as text: the five sections finance asks about. */
export function reportAsText(r: MonthlyReport): string {
  const t = r.totals;
  return [
    `AI spend report: ${r.tenantId}, ${r.month} (USD, prices ${r.priceVersions.join(', ') || 'n/a'})`,
    '',
    `Total: $${t.costUsd} over ${t.calls} calls (${t.okCalls} ok, ${t.failedCalls} failed, ${t.refusedCalls} refused)`,
    `Tokens: ${t.inputTokens} in (${t.cachedInputTokens} cached), ${t.outputTokens} out`,
    `Budget refusals: ${t.budgetRefusals}, downgraded at a cap: ${t.downgradedCalls}, served by a fallback: ${t.fallbackCalls}, with masked data: ${t.maskedCalls}`,
    '',
    table(r.spendByTeam, 'Spend per team'),
    table(r.budgets, 'Budgets'),
    table(r.costByFeature, 'Cost per task (successful calls, per feature)'),
    table(r.costByTaskType, 'Cost per task type (auto-routed calls)'),
    table(r.topModels, 'Models'),
    `Recomputed with today's prices (${r.recomputed.priceVersion}): $${r.recomputed.costUsd} (difference $${r.recomputed.differenceUsd})` +
      (r.recomputed.unpricedModels.length
        ? `; no current price for ${r.recomputed.unpricedModels.join(', ')}`
        : ''),
    '',
  ].join('\n');
}

/** One CSV section per table, for a spreadsheet. */
export function reportAsCsv(r: MonthlyReport): string {
  const csv = (name: string, rows: Row[]) => {
    if (rows.length === 0) return `# ${name}\n`;
    const columns = Object.keys(rows[0]!);
    const escape = (v: Row[string]) => {
      const s = v === null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    };
    return [
      `# ${name}`,
      columns.join(','),
      ...rows.map((row) =>
        columns.map((c) => escape(row[c] ?? null)).join(','),
      ),
    ].join('\n');
  };
  return (
    [
      csv('totals', [{ month: r.month, tenant: r.tenantId, ...r.totals }]),
      csv('spend_by_team', r.spendByTeam),
      csv('budgets', r.budgets),
      csv('cost_by_feature', r.costByFeature),
      csv('cost_by_task_type', r.costByTaskType),
      csv('models', r.topModels),
    ].join('\n\n') + '\n'
  );
}
