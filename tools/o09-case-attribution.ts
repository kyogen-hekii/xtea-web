import type { Comparison, Outcome } from './o09-comparison';

type Case = Record<string, unknown>;
type Classify = (value: Case) => Outcome | undefined;
const labels: Outcome[] = ['normal', 'failure', 'cancel', 'conflict'];
function scripted({ action }: Case): Outcome | undefined {
  if (action === 'script-error' || action === 'return99') return 'failure';
  if (action === 'cancel') return 'cancel';
  if (action === 'normal' || action === 'miss') return 'normal';
}
// These classify the exercised inputs/events, not the reader verdict or a
// claim that original and Web both terminated the same way. A live 99 is a
// failure-code input (not an exception); a missing optional reference is not.
const cohorts = {
  'reference-phase-endings': ['referencePhaseEndings', scripted],
  'selection-null-menu': [
    'selectionNullMenu',
    ({ initialCode }) =>
      initialCode === '99'
        ? 'failure'
        : initialCode === '00' || initialCode === '10'
          ? 'normal'
          : undefined,
  ],
  'jdbc-read-endings': [
    'jdbcReadEndings',
    ({ sqlState, missing }) =>
      sqlState === '42X05' && missing
        ? 'failure'
        : missing === '' && sqlState === ''
          ? 'normal'
          : undefined,
  ],
  'single-selection-actions': [
    'singleSelectionActions',
    ({ action, outcome }) => {
      if (action === 'cancel' || action === 'close') return 'cancel';
      if (outcome === 'error') return 'failure';
      if (outcome === 'commit' || outcome === 'menu') return 'normal';
    },
  ],
  'write-summary-endings': ['writeSummaryEndings', scripted],
  'detail-reference-endings': ['detailReferenceEndings', scripted],
  'twenty-tab-rows': [
    'twentyTabRows',
    ({ case: name }) => (name === 'forward' || name === 'reverse-revisit' ? 'normal' : undefined),
  ],
  'jdbc-write-endings': [
    'jdbcWriteEndings',
    ({ phase }) =>
      phase === 'control'
        ? 'normal'
        : ['header-update', 'detail-update', 'detail-insert'].includes(String(phase))
          ? 'failure'
          : undefined,
  ],
  'check-summary-endings': ['checkSummaryEndings', scripted],
  'removal-endings': ['removalEndings', scripted],
  'batch-update-endings': [
    'batchUpdateEndings',
    ({ scenario }) =>
      scenario === 'update-multiple'
        ? 'normal'
        : ['bu-error', 'au-error', 'ac-error'].includes(String(scenario))
          ? 'failure'
          : undefined,
  ],
} satisfies Record<string, [string, Classify]>;

/** Derive the exact assertion names and outcomes from the original case bindings. */
export function comparisonCaseAttribution(comparison: Comparison, value: unknown) {
  const prefix = 'docs/inventory/driver-';
  const suffix = '-1118-reference.json';
  const slug =
    comparison.capture.startsWith(prefix) && comparison.capture.endsWith(suffix)
      ? comparison.capture.slice(prefix.length, -suffix.length)
      : '';
  if (!Object.hasOwn(cohorts, slug)) return undefined;
  const [section, classify] = cohorts[slug as keyof typeof cohorts];
  const fail = (error: string) => ({ error: `${error}: ${comparison.id}` }) as const;
  const raw = value as Partial<Record<'binary' | 'pinned', Record<string, Case[]>>> | undefined;
  const binary = raw?.binary?.[section];
  const pinned = raw?.pinned?.[section];
  if (
    !Array.isArray(binary) ||
    !Array.isArray(pinned) ||
    !binary.length ||
    binary.length !== pinned.length
  )
    return fail('missing paired original case section');
  const names: string[] = [];
  const outcomes: Outcome[] = [];
  for (const [index, entry] of binary.entries()) {
    const name = entry?.case;
    const outcome = classify(entry ?? {});
    if (
      typeof name !== 'string' ||
      !name ||
      names.includes(name) ||
      pinned[index]?.case !== name ||
      !outcome ||
      classify(pinned[index]) !== outcome
    )
      return fail('original case name or outcome differs between versions');
    names.push(name);
    outcomes.push(outcome);
  }
  const paths = new Set(comparison.pointers);
  const selected = names.flatMap((_, index) =>
    paths.has(`/binary/${section}/${index}`) ? [index] : [],
  );
  if (
    selected.length === 0 ||
    paths.size !== comparison.pointers.length ||
    paths.size !== selected.length * 2 ||
    selected.some((index) => !paths.has(`/pinned/${section}/${index}`))
  )
    return fail('comparison must bind each named case once in both versions');
  if (
    !comparison.test.name.endsWith('${item.case} imported=%s') ||
    comparison.test.count !== selected.length * 2
  )
    return fail('named cases require both Web route selectors');
  let pattern: RegExp;
  try {
    pattern = new RegExp(comparison.test.pattern);
  } catch {
    return fail('invalid named case pattern');
  }
  const chosen = new Set(selected);
  const assertions: string[] = [];
  for (const [index, name] of names.entries()) {
    for (const imported of [false, true]) {
      const title = comparison.test.name
        .replace('${item.case}', name)
        .replace('%s', String(imported));
      if (pattern.test(title) !== chosen.has(index))
        return fail(
          `case pointer does not match ${imported ? 'imported' : 'authored'} selector for ${name}`,
        );
      if (chosen.has(index)) assertions.push(title);
    }
  }
  const measured = labels.filter((outcome) =>
    selected.some((index) => outcomes[index] === outcome),
  );
  return { assertions, measured } as const;
}
