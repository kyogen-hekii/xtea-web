import type { StatementLocation, SqlInput } from './application-operator-input';
import type { BoundDiagnostic } from './application-operator-bound';

export type OperatorReadDiagnostic = OperatorLayoutDiagnostic | BoundDiagnostic;

export type OperatorLayoutDiagnostic = Readonly<{
  clause: 'SELECT' | 'ORDER BY' | 'JOIN' | 'SET' | 'CTE';
  reason:
    | 'LANG_EMPTY_COLUMN_LIST'
    | 'LANG_COLUMN_OUT_OF_RANGE'
    | 'LANG_EXPOSED_NAME_NOT_FOUND'
    | 'LANG_INVALID_JOIN_COLUMN'
    | 'LANG_UNION_UNMATCHED_COLUMNS'
    | 'LANG_INVALID_COL_REF_COUNT'
    | 'LANG_NON_SINGLE_COLUMN_SUBQUERY'
    | 'LANG_NO_STAR_IN_SUBQUERY';
  span: StatementLocation;
}>;

export type OperatorFromRoute = Readonly<{
  root: string;
  implicitQualifier?: string;
  /** Installed, visible SQL columns in physical wildcard order. */
  columns?: readonly string[];
}>;
export type OperatorRenderScope = Readonly<{
  names: ReadonlyMap<string, string | null>;
  ctes: ReadonlySet<string>;
}>;

export function fromSpelling(route: OperatorFromRoute, explicitAlias: boolean) {
  return {
    root:
      !explicitAlias && route.implicitQualifier
        ? route.root + ' AS ' + route.implicitQualifier
        : route.root,
    qualifier: explicitAlias ? null : (route.implicitQualifier ?? route.root),
  };
}

export type OperatorLayoutHost = {
  route: (name: string) => OperatorFromRoute;
  legacyRoute: (name: string) => OperatorFromRoute;
  /** Reuses the exact token pass used on executable SQL, with old FROM scopes. */
  renderName: (expr: string, scopes: readonly OperatorRenderScope[]) => string;
  read: (route: OperatorFromRoute, columns: readonly string[]) => void;
};

export function layoutSpan(span: StatementLocation, input: SqlInput): StatementLocation {
  return {
    ...span,
    offset: Math.min(input.text.length, Math.max(0, span.offset - (input.statementOffset ?? 0))),
  };
}

// Same visible order as the model predicate relationOutputs: each comma
// operand owns its join chain. Each natural/USING step removes its keys from
// the qualified stars of both operands and puts the representatives first.
export type JoinSlot = { name?: string };
export function derbyJoinSlots<T extends JoinSlot>(
  left: readonly T[],
  right: readonly T[],
  names: readonly string[],
  rightOuter: boolean,
) {
  const joinKeys = new Set(names);
  const pairs: { left: T; right: T }[] = [];
  for (const name of names) {
    const l = left.filter((slot) => slot.name === name);
    const r = right.filter((slot) => slot.name === name);
    if (l.length !== 1 || r.length !== 1 || names.length !== joinKeys.size) return undefined;
    pairs.push({ left: l[0]!, right: r[0]! });
  }
  const remainder = (slots: readonly T[]) =>
    slots.filter(({ name }) => name === undefined || !joinKeys.has(name));
  return {
    pairs,
    remainder,
    output: [
      ...pairs.map((pair) => (rightOuter ? pair.right : pair.left)),
      ...remainder(left),
      ...remainder(right),
    ],
  };
}
