import {
  newDocument,
  newTable,
  newField,
  newFunction,
  type ApplicationDefinition,
  type ModelTable,
  type ModelDocument,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { reportRule } from './report-pdf';

const xmlAttributes = (attributes: Record<string, string>) =>
  Object.entries(attributes)
    .map(
      ([name, value]) =>
        `${name}="${value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('\n', '#EOL#')}"`,
    )
    .join(' ');

/** XF290:220–299,634–710: report uses the same edited composite dependency graph.
 * No dialogs or writes: this fixture isolates reference initialization/read timing. */
function addReferenceReport(doc: ModelDocument) {
  doc.editorSystem = {
    format: 1,
    subDBs: [],
    printFonts: [
      {
        id: 'BODY',
        attributes: {
          ID: 'BODY',
          FontName: 'Body',
          PDFFontName: 'Helvetica',
          PDFEncoding: 'Cp1252',
        },
      },
    ],
  };
  const entry = doc.tables[0]!;
  const report = newFunction(doc.id + '_PDF', entry, 'XF290');
  report.fields = [];
  report.phrases = [
    {
      id: 'result',
      attributes: {
        Order: '0010',
        Block: 'PARAGRAPH',
        FontSize: '12',
        FontID: 'BODY',
        Value: '&Text(Reference result:)&DataSource(destination.NAME)',
      },
    },
  ];
  report.scripts = [
    reportRule(
      'BR',
      'BR',
      '',
      "instance.setVariant('trace','BR|');catalog_REGION.value='initial';",
    ),
    ...['BR()', 'BR(catalog)', 'AR(catalog)', 'BR(destination)', 'AR(destination)', 'AR()'].map(
      (phase) =>
        reportRule(
          phase,
          'AR',
          phase,
          `instance.setVariant('trace',instance.getVariant('trace')+'${phase}|');`,
        ),
    ),
  ];
  report.scripts.find((rule) => rule.phase === 'BR(catalog)')!.text +=
    `if(catalog_REGION.value!=='initial') throw Error('reference cleared before BR(alias)');` +
    `if(instance.parmMap.get('REPAIR')==='T') ${entry.id}_CODE.value='A';`;
  report.scripts.find((rule) => rule.phase === 'BR(destination)')!.text +=
    "destination_NAME.value='must clear';";
  report.scripts.at(-1)!.text +=
    "instance.returnMap.put('EVENTS',instance.getVariant('trace'));instance.returnMap.put('NAME',destination_NAME.value);instance.returnMap.put('REGION',catalog_REGION.value);";
  const root = newFunction(doc.id + '_RunReferences', entry, 'XF000');
  root.table = '';
  root.scripts = [
    reportRule(
      'execute',
      'execute',
      '',
      `instance.parmMap.put('ID',instance.parmMap.get('ROW') || 'one');instance.callFunction('${report.id}');`,
    ),
  ];
  doc.functions.push(root, report);
}

export function referenceEditorFixture(prefix = 'Mappings', report = false): ApplicationDefinition {
  const doc = newDocument('runtime', prefix, prefix);
  const table = (id: string, fields: string[], keys: string[]): ModelTable => {
    const value = newTable(prefix + '_' + id, id);
    value.fields = fields.map((id) => ({
      ...newField(id, id),
      type: 'VARCHAR',
      size: 8,
      nullable: !keys.includes(id),
    }));
    value.keys = [{ type: 'PK', fields: keys }];
    return value;
  };
  const entry = table('Entry', ['ID', 'TENANT', 'CODE'], ['ID']);
  const catalog = table('Catalog', ['SPACE', 'TOKEN', 'REGION', 'NUMBER'], ['SPACE', 'TOKEN']);
  const destination = table('Destination', ['ZONE', 'NO', 'NAME', 'STATE'], ['ZONE', 'NO']);
  doc.tables = [entry, catalog, destination];
  doc.tables.forEach((table, index) => {
    table.position = { x: index * 660, y: 0 };
  });
  doc.functions = doc.tables.map((table) => newFunction(table.id + '_Edit', table, 'XF200'));
  const browse = newFunction(prefix + '_Browse', entry, 'XF100');
  browse.columns.push({
    source: 'destination.NAME',
    caption: 'Destination name',
    visible: true,
    options: '',
  });
  doc.functions.push(browse);
  if (report) addReferenceReport(doc);
  return { formatVersion: 2, documents: [doc], mappings: [] };
}

export function importedReferenceEditorFixture(
  prefix = 'NativeMappings',
  report = false,
): ApplicationDefinition {
  const definition = referenceEditorFixture(prefix, report);
  const doc = definition.documents[0]!;
  const xml = `<System Name="${prefix}" Future="system"><Extension>untouched</Extension>${(doc.editorSystem?.printFonts ?? []).map((font) => `<PrintFont ${xmlAttributes(font.attributes)}/>`).join('')}${doc.tables.map((table, index) => `<Table ID="${table.id}" Name="${table.name}" Future="table"><Extension>table child</Extension>${table.fields.map((field) => `<Field ID="${field.id}" Name="${field.name}" Type="VARCHAR" Size="8" Nullable="${field.nullable ? 'T' : 'F'}"/>`).join('')}<Key Type="PK" Fields="${table.keys[0]!.fields.join(';')}" Future="key"><Extension>key child</Extension></Key>${index === 0 ? `<Refer Order="0010" ToTable="${doc.tables[1]!.id}" TableAlias="catalog" WithKeyFields="${table.id}.TENANT;${table.id}.CODE" ToKeyFields="SPACE;TOKEN" Fields="REGION;NUMBER" Optional="T" Future="reference"><Extension>reference child</Extension></Refer>` : ''}</Table>`).join('')}${doc.functions.map((fn) => `<Function ID="${fn.id}" Name="${fn.name}" Type="${fn.type}" PrimaryTable="${fn.table}">${(fn.type === 'XF100' ? fn.columns : fn.fields).map((field) => `<${fn.type === 'XF100' ? 'Column' : 'Field'} DataSource="${field.source}"/>`).join('')}${(fn.phrases ?? []).map((phrase) => `<Phrase ${xmlAttributes(phrase.attributes)}/>`).join('')}${fn.scripts.map((script, i) => `<Script ${xmlAttributes({ Name: script.name, Order: String(i).padStart(4, '0'), EventP: script.event, EventR: script.phase, Text: script.text })}/>`).join('')}</Function>`).join('')}</System>`;
  const imported = importLegacyFiles({
    name: prefix,
    files: [{ name: 'references.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
}

export function completeReferenceFixture(prefix = 'Mappings'): ApplicationDefinition {
  const definition = referenceEditorFixture(prefix);
  const [entry, catalog, destination] = definition.documents[0]!.tables;
  entry!.references = [
    {
      id: 'first',
      target: catalog!.id,
      alias: 'catalog',
      fields: [entry!.id + '.TENANT', entry!.id + '.CODE'],
      targetFields: ['SPACE', 'TOKEN'],
      displayFields: ['REGION', 'NUMBER'],
      enforce: false,
      attributes: { Order: '0010', Optional: 'T' },
    },
    {
      id: 'second',
      target: destination!.id,
      alias: 'destination',
      fields: ['catalog.REGION', 'catalog.NUMBER'],
      targetFields: ['ZONE', 'NO'],
      displayFields: ['NAME'],
      enforce: false,
      attributes: { Order: '0020', Optional: 'T', FixedWhere: "STATE = 'active'" },
    },
  ];
  return definition;
}
