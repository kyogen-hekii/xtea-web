import type { ModelDocument, ModelTable } from './application';
import type { SqlCompatibilityContext } from './sql-compatibility-context';
import { parseSqlPredicate, SqlParseError } from './sql-predicate';

type PredicateDefinition = {
  path: (string | number)[];
  owner: string;
  text: string;
  table: string;
};
export type DefinitionSqlProblem = PredicateDefinition & { error: SqlParseError; message: string };
/** Canonical runtime predicates only. Invocation maps, order lists and opaque metadata are not SQL. */
export function definitionSqlPredicates(document: ModelDocument): PredicateDefinition[] {
  if (document.kind !== 'runtime') return [];
  const result: PredicateDefinition[] = [];
  const add = (
    path: (string | number)[],
    owner: string,
    table: string,
    text: string | undefined,
  ) => {
    if (text !== undefined) result.push({ path, owner, table, text });
  };
  const attributes = (
    value: { attributes: Record<string, string> },
    path: (string | number)[],
    owner: string,
    table: string,
    names: string[],
  ) => {
    for (const key of names) add([...path, 'attributes', key], owner, table, value.attributes[key]);
  };
  document.functions.forEach((fn, i) => {
    const path = ['functions', i],
      owner = `function:${fn.id}`;
    attributes(fn, path, owner, fn.table, ['FixedWhere', 'HeaderFixedWhere']);
    attributes(fn, path, owner, fn.details[0]?.table ?? fn.table, ['DetailFixedWhere']);
    fn.details.forEach((detail, j) =>
      attributes(detail, [...path, 'details', j], `${owner}/detail:${detail.id}`, detail.table, [
        'FixedWhere',
      ]),
    );
    if (fn.addRowList)
      add(
        [...path, 'addRowList', 'fixedWhere'],
        `${owner}/addRowList`,
        fn.addRowList.table,
        fn.addRowList.fixedWhere,
      );
  });
  document.tables.forEach((table, i) =>
    table.references.forEach((ref, j) =>
      attributes(
        ref,
        ['tables', i, 'references', j],
        `table:${table.id}/reference:${ref.id}`,
        ref.target,
        ['FixedWhere'],
      ),
    ),
  );
  return result;
}
function tableSnapshot(document: ModelDocument, id?: string): Pick<ModelTable, 'id' | 'fields'>[] {
  return document.tables
    .filter((table) => id === undefined || table.id === id)
    .map(({ id, fields }) => ({ id, fields }));
}
function parseDefinitionPredicate(
  document: ModelDocument,
  entry: PredicateDefinition,
  sqlContext?: SqlCompatibilityContext | null,
): void {
  if (!entry.text.trim()) return;
  const tables = tableSnapshot(document, entry.table);
  if (tables.length !== 1)
    throw new SqlParseError(
      '一次テーブルを特定できません: ' + entry.table,
      { start: 0, end: entry.text.length },
      'reference',
    );
  parseSqlPredicate(entry.text, { table: tables[0]!, tables: tableSnapshot(document), sqlContext });
}
/** Complete E14 diagnostics, also used by ordinary editing and publication.
 * Pure: no principal, attribute substitution, database or business rules. */
export function definitionSqlProblems(
  document: ModelDocument,
  sqlContext?: SqlCompatibilityContext | null,
): DefinitionSqlProblem[] {
  return definitionSqlPredicates(document).flatMap((entry) => {
    try {
      parseDefinitionPredicate(document, entry, sqlContext);
      return [];
    } catch (error) {
      if (!(error instanceof SqlParseError)) throw error;
      return [
        { ...entry, error, message: `${entry.owner} / ${entry.path.at(-1)}: ${error.message}` },
      ];
    }
  });
}
/** Validate only changed text/context: unrelated retained unsupported definitions remain editable.
 * A changed unsupported predicate is never grandfathered merely because its old error was similar. */
export function changedDefinitionSqlProblems(
  before: ModelDocument,
  after: ModelDocument,
  sqlContext?: SqlCompatibilityContext | null,
): DefinitionSqlProblem[] {
  const previous = definitionSqlPredicates(before);
  return definitionSqlPredicates(after).flatMap((entry) => {
    const old = previous.find(
      (candidate) => JSON.stringify(candidate.path) === JSON.stringify(entry.path),
    );
    const tables = tableSnapshot(after, entry.table);
    const references = (list: typeof tables) =>
      list.map((table) => ({
        id: table.id,
        fields: table.fields.map(({ id, type, virtual }) => ({ id, type, virtual })),
      }));
    if (
      old &&
      old.text === entry.text &&
      old.table === entry.table &&
      JSON.stringify(references(tableSnapshot(before))) ===
        JSON.stringify(references(tableSnapshot(after)))
    )
      return [];
    try {
      parseDefinitionPredicate(after, entry, sqlContext);
      return [];
    } catch (error) {
      if (!(error instanceof SqlParseError)) throw error;
      // An unrelated field's options/type may change beside a retained invalid predicate.
      // Keep that pre-existing diagnostic, but never excuse changed SQL or a retargeted table.
      if (old?.text === entry.text && old.table === entry.table) {
        const oldTables = tableSnapshot(before, old.table);
        if (oldTables.length === 1)
          try {
            parseDefinitionPredicate(before, old, sqlContext);
          } catch (previousError) {
            if (previousError instanceof SqlParseError && previousError.message === error.message)
              return [];
          }
      }
      return [
        { ...entry, error, message: `${entry.owner} / ${entry.path.at(-1)}: ${error.message}` },
      ];
    }
  });
}
