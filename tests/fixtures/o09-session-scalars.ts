import { readO09CapturedInput } from './o09-captured-input';
import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
  parseXml,
} from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-session-scalars-1113a-reference.json';
export type ScalarCase = (typeof reference.binary.scalarApiCases)[number];
const clean = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(clean)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([k]) => !['sourceTree', 'sourceId', 'sourceNodeId'].includes(k))
            .map(([k, v]) => [k, clean(v)]),
        )
      : value;
export function o09SessionScalar(imported: boolean, item: ScalarCase) {
  const xml = readO09CapturedInput(reference, 'tests/fixtures/o09-session-scalars-input.xml'),
    tree = parseXml(xml),
    entry = tree.children.find((n) => n.name === 'ProbeScalar' && n.attributes.ID === item.case)!;
  const { bundle, sources } = importLegacyFiles({
    name: 'Scalar API',
    files: [{ name: 'scalars.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const parsed = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
  const document = imported
    ? parsed
    : (Object.assign(
        newDocument('runtime', 'AuthoredScalars', 'Scalar API'),
        clean(parsed),
      ) as ModelDocument);
  for (const setting of entry.children.filter((n) => n.name === 'Setting'))
    document.attributes[setting.attributes.Name!] = setting.attributes.Value!;
  const root = newFunction('API_SCALAR', document.tables[0]!, 'XF000');
  root.scripts = [
    {
      id: 'execute',
      name: 'Captured API expression',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.returnMap.put('VALUE',${item.webExpression});`,
    },
  ];
  document.functions.push(root);
  let resultDocument = document;
  if (imported) {
    const final = importLegacyFiles({
      name: 'Imported scalar expression',
      files: [
        {
          name: 'scalar-execute.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    resultDocument = applicationFromLegacy(
      final.bundle,
      Object.fromEntries(final.sources.map((s) => [s.document.id, s.tree])),
    ).documents[0]!;
  }
  // Export preserves legacy source attributes; settings edits are applied through
  // the shared editable model after reimport, just as in the authoring route.
  for (const setting of entry.children.filter((n) => n.name === 'Setting'))
    resultDocument.attributes[setting.attributes.Name!] = setting.attributes.Value!;
  return {
    definition: { formatVersion: 2 as const, documents: [resultDocument], mappings: [] },
    document: resultDocument,
    root: resultDocument.functions.find((fn) => fn.id === root.id)!,
    seeds: tree.children
      .filter((n) => n.name === 'ProbeSeed')
      .map((n) => ({
        table: n.attributes.Table!,
        rows: n.children.filter((r) => r.name === 'Row').map((r) => r.attributes),
      })),
    changes: entry.children.filter((n) => n.name === 'Change').map((n) => n.attributes.SQL!),
  };
}
// Keep finding IDs on fixed assertions as well as unresolved/recorded outcomes.
export const scalarRecordedDifferences = new Set([
  'annual-duplicate',
  'monthly-duplicate',
  'tax-duplicate',
  'code-duplicate',
  'tax-int-overflow',
  // The uncategorized two-row tie has the same unordered selection boundary
  // as -17, not a portable tax coercion rule (see FIX-1113b).
  'tax-ambiguous',
]);
// ADR 0009 / D18(a): preserve empty dates rather than inventing today's date.
export const scalarD18Differences = new Set(['format-date-input-57', 'format-date-input-61']);
export const scalarDifference: Record<string, string> = {
  'monthly-previous-year': 'O09-1113A-16',
  'annual-missing': 'O09-1113A-16',
  'monthly-missing-currency': 'O09-1113A-16',
  'annual-unconfigured': 'O09-1113A-16',
  'monthly-wrong-table': 'O09-1113A-16',
  'monthly-unconfigured': 'O09-1113A-16',
  'monthly-malformed': 'O09-1113A-16',
  'annual-malformed-fallback': 'O09-1113A-16',
  'tax-malformed-rate': 'O09-1113A-16',
  'tax-malformed-stored-date': 'O09-1113A-16',
  'code-wrong-table': 'O09-1113A-16',
  'annual-duplicate': 'O09-1113A-17',
  'monthly-duplicate': 'O09-1113A-17',
  'tax-duplicate': 'O09-1113A-17',
  'code-duplicate': 'O09-1113A-17',
  'annual-empty-currency': 'O09-1113A-18',
  'monthly-zero-sequence': 'O09-1113A-18',
  'annual-string-year': 'O09-1113A-18',
  'tax-ambiguous': 'O09-1113A-18',
  'tax-invalid-date': 'O09-1113A-18',
  'tax-int-overflow': 'O09-1113A-18',
  'guest-invalid-period': 'O09-1113A-18',
  'calendar-missing-offset': 'O09-1113A-19',
  'calendar-missing-days': 'O09-1113A-19',
  'calendar-missing-off': 'O09-1113A-19',
  'format-pre-era': 'O09-1113A-20',
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => [
      i < 6 ? 'format-date-input-' + (57 + i) : 'format-code-input-' + (63 + i - 6),
      'O09-1113A-21',
    ]),
  ),
};
