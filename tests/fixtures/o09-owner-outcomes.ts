import reference from '../../docs/inventory/driver-owner-outcomes-1113b-reference.json';
import {
  newDocument,
  newFunction,
  newTable,
  newField,
  newDetail,
  type ModelDocument,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
export { reference as ownerOutcomeReference };
export type FunctionOutcome = (typeof reference.binary.functionOutcomes)[number];
export type HandlerOutcome = (typeof reference.binary.screenHandlerOutcomes)[number];
export type RecordOutcome = (typeof reference.binary.recordEntryOutcomes)[number];
const parse = (text: string) => {
  const { bundle, sources } = importLegacyFiles({
    name: 'Owner outcomes',
    files: [{ name: 'owners.xeaf', base64: Buffer.from(text).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
};
const clean = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(clean)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => !['sourceTree', 'sourceId', 'sourceNodeId'].includes(key))
            .map(([key, v]) => [key, clean(v)]),
        )
      : value;
export const outcomeViewScript =
  "function view(){var rows=[],pending=[],op=instance.createTableOperator('Select','OUTCOME_ROWS');op.setOrderBy('ID');while(op.next())rows.push({ID:Number(op.getValueOf('ID')),LABEL:String(op.getValueOf('LABEL')),UPDCOUNTER:Number(op.getValueOf('UPDCOUNTER'))});op=instance.createTableOperator('Select','OUTCOME_PENDING');op.setOrderBy('ID');while(op.next())pending.push({ID:Number(op.getValueOf('ID'))});return {rows:rows,pending:pending};}";
function base() {
  const document = Object.assign(
    newDocument('runtime', 'AuthoredOwnerOutcomes', 'Owner outcomes'),
    clean(parse(reference.binary.outcomeDefinitionXml)),
  ) as ModelDocument;
  document.functions = [];
  return document;
}
function fn(
  document: ModelDocument,
  id: string,
  type: 'XF000' | 'XF100' | 'XF110' | 'XF200' | 'XF300' | 'XF310',
) {
  const table = document.tables.find((t) => t.id === 'OUTCOME_ROWS')!,
    f = newFunction(id, table, type);
  if (type === 'XF000') {
    f.table = '';
    f.fields = [];
    f.columns = [];
    f.filters = [];
  }
  if (type === 'XF100' || type === 'XF110') f.attributes.DetailFunction = 'NONE';
  if (type === 'XF300' || type === 'XF310') {
    let detail = document.tables.find((t) => t.id === 'OUTCOME_DETAIL');
    if (!detail) {
      detail = newTable('OUTCOME_DETAIL', 'Unrelated empty detail');
      detail.fields = [
        { ...newField('OWNER', 'Owner'), type: 'INTEGER', nullable: false },
        { ...newField('SEQ', 'Sequence'), type: 'INTEGER', nullable: false },
      ];
      detail.keys = [{ type: 'PK', fields: ['OWNER', 'SEQ'] }];
      document.tables.push(detail);
    }
    f.details = [
      { ...newDetail('items', table, detail), headerFields: ['ID'], keyFields: ['OWNER', 'SEQ'] },
    ];
  }
  f.fields = f.fields.filter((field) => !field.source.endsWith('.UPDCOUNTER'));
  document.functions.push(f);
  return f;
}
const script = (text: string, event = 'execute', phase = '') => ({
  id: event + phase,
  name: event,
  event,
  phase,
  text,
  attributes: {},
});
function route(document: ModelDocument, imported: boolean) {
  document.menus = [{ id: 'MAIN', name: 'Main', functions: document.functions.map((f) => f.id) }];
  if (imported) document = parse(exportRuntimeFunctionsXml(document));
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    root: 'OUTCOME_ROOT',
    rows: 'OUTCOME_ROWS',
    pending: 'OUTCOME_PENDING',
  };
}
export function o09FunctionOutcome(imported: boolean, item: FunctionOutcome) {
  const document = base(),
    root = fn(document, 'OUTCOME_ROOT', 'XF000'),
    child = fn(document, 'OUTCOME_CHILD', 'XF000');
  root.scripts = [script(item.rootScript)];
  child.scripts = [script(item.childScript)];
  // Explicit Web-only pre-close observer, never supplied as original GUI evidence.
  if (!item.nested && !['script-error', 'sql-error', 'cancel', 'return99'].includes(item.action))
    root.scripts[0]!.text +=
      outcomeViewScript +
      "var observer=session.getOptionDialog();observer.addOption('Close root');observer.request(JSON.stringify({snapshot:view(),map:instance.returnMap.toJSON()}));";
  return route(document, imported);
}
export function o09ScreenOutcome(imported: boolean, item: HandlerOutcome | RecordOutcome) {
  const document = base(),
    owner = 'owner' in item ? item.owner : 'XF200',
    target = fn(document, 'OUTCOME_OWNER', owner as Parameters<typeof fn>[2]),
    root = fn(document, 'OUTCOME_ROOT', 'XF000'),
    table = document.tables.find((t) => t.id === 'OUTCOME_ROWS')!;
  const staged = reference.binary.functionOutcomes.find(
    (c) => !c.nested && c.action === 'unresolved' && c.checkpoint === item.checkpoint,
  )!.rootScript;
  root.scripts = [
    script(
      staged +
        outcomeViewScript +
        "var stage=session.getOptionDialog();stage.addOption('Enter owner');stage.request(JSON.stringify(view()));instance.parmMap.put('ID',1);instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('OUTCOME_OWNER');instance.returnMap.put('CALLER_AFTER','yes');instance.returnMap.put('CALLER_INSIDE',JSON.stringify(view()));instance.rollback();",
    ),
  ];
  const text =
    'kind' in item
      ? item.kind === 'script'
        ? "throw Error('native owner handler');"
        : // Native capture enters cancelWithException directly with the failed
          // SQL exception. TableOperator.execute itself returns -1 (1113B-26),
          // so explicitly enter that handler counterpart after the real rejection;
          // this is not claimed as an automatic upstream SQL catch capture.
          "if(instance.createTableOperator('INSERT INTO OUTCOME_PENDING (ID) VALUES(8)').execute()===-1) throw Error('UNIQUE constraint / native owner handler');"
      : item.rule;
  table.scripts = [
    script(
      text,
      'operation' in item && item.operation.startsWith('write') ? 'BU' : 'BR',
      'rulePhase' in item ? item.rulePhase : '',
    ),
  ];
  return { ...route(document, imported), target: target.id };
}
export function logicalOutcome(value: {
  rows: Record<string, unknown>[];
  pending: Record<string, unknown>[];
}) {
  return {
    rows: value.rows.map((row) => ({
      ID: BigInt(String(row.ID)).toString(),
      LABEL: row.LABEL,
      UPDCOUNTER: BigInt(String(row.UPDCOUNTER)).toString(),
    })),
    pending: value.pending.map((row) => ({ ID: BigInt(String(row.ID)).toString() })),
  };
}
