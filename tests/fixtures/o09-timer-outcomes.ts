import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-timer-outcomes-1113b-reference.json';
export { reference as timerReference };
export type TimerOutcome = (typeof reference.binary.timerOutcomes)[number];
function parse(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Original timer tables',
    files: [{ name: 'timer.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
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
export function o09TimerOutcome(imported: boolean, item: TimerOutcome) {
  let document = Object.assign(
    newDocument('runtime', 'AuthoredTimerOutcomes', 'Timer outcomes'),
    clean(parse(reference.binary.timerDefinitionXml)),
  ) as ModelDocument;
  const root = newFunction('TIMER_JOB', document.tables[0]!, 'XF000');
  root.table = '';
  root.fields = [];
  root.columns = [];
  root.filters = [];
  root.attributes.TimerOption = item.option;
  root.attributes.TimerMessage = item.message;
  root.scripts = [
    { id: 'tick', name: 'tick', event: 'execute', phase: '', attributes: {}, text: item.script },
  ];
  document.functions = [root];
  document.menus = [{ id: 'MAIN', name: 'Main', functions: [root.id] }];
  if (imported) document = parse(exportRuntimeFunctionsXml(document));
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    root: root.id,
  };
}
/** Declared physical/logical alias only; KEY is a Derby-reserved word, not rewritten business logic. */
export function nativeTimerData(item: TimerOutcome) {
  return {
    rows: item.durable.rows,
    nativeRows: item.durable.nativeRows,
    webRows: item.durable.webRows.map((r) => ({ KEY: r.ROW_KEY, TEXT: r.TEXT })),
  };
}
export const nativeTimerCase = (id: string, capture = reference) => {
  const item = capture.binary.timerOutcomes.find((c) => c.case === id);
  if (!item) throw new Error('Unknown captured timer case ' + id);
  return item;
};
