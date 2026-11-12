import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-workbook-owners-1113a-reference.json';
export type WorkbookOwnerCase = (typeof reference.binary.excelOutputs)[number];
export function workbookOwnerModel(imported: boolean, item: WorkbookOwnerCase) {
  const document = newDocument(
    'runtime',
    imported ? 'ImportedOwnerSheet' : 'AuthoredOwnerSheet',
    'Original workbook owner',
  );
  document.attributes.DateFormat = item.dateFormat;
  const table = newTable('SHEET_ROWS', 'Rows');
  table.attributes.UpdateCounter = '*NONE';
  table.fields = [
    { ...newField('ID', 'ID'), type: 'VARCHAR', size: 8, nullable: false },
    { ...newField('TITLE', 'TITLE'), type: 'VARCHAR', size: 100, nullable: false },
    { ...newField('AMOUNT', 'AMOUNT'), type: 'DECIMAL', size: 12, scale: 2, nullable: true },
    { ...newField('DAY', 'DAY'), type: 'DATE', size: 10, nullable: true },
    { ...newField('SECRET', 'SECRET'), type: 'VARCHAR', size: 20, nullable: false },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const type = item.case.startsWith('XF110') ? 'XF110' : 'XF200',
    target = newFunction('OWNER_SHEET', table, type);
  target.name = 'Owner sheet';
  target.buttons = [
    { caption: 'Excel', action: 'OUTPUT', number: '6', position: 4 },
    ...(type === 'XF110' ? [{ caption: 'Next', action: 'NEXT', number: '8', position: 5 }] : []),
  ];
  if (type === 'XF110') target.attributes.OrderBy = table.id + '.ID(D)';
  const items = type === 'XF110' ? target.columns : target.fields,
    ordered = item.columnOrder.map((id) => {
      const field = items.find((f) => f.source === table.id + '.' + id);
      if (!field) throw Error('Missing modeled field ' + id);
      return { ...field, options: 'WIDTH(150)', visible: true };
    });
  if (type === 'XF110') target.columns = ordered;
  else target.fields = ordered;
  const form = newFunction('SHEET_FORM', table, 'XF200'),
    root = newFunction('SHEET_ROOT', table, 'XF000');
  root.table = '';
  root.fields = [];
  const parameters = type === 'XF200' ? { ...item.parameters, INSTANCE_MODE: 'EDIT' } : {};
  root.scripts = [
    {
      id: 'execute',
      name: 'execute',
      event: 'execute',
      phase: '',
      attributes: {},
      text:
        Object.entries(parameters)
          .map(
            ([key, value]) =>
              `instance.parmMap.put(${JSON.stringify(key)},${JSON.stringify(value)});`,
          )
          .join('') +
        `instance.callFunction('${target.id}');instance.returnMap.put('SURVIVES','yes');`,
    },
  ];
  document.tables = [table];
  document.functions = [root, target, form];
  const definition = (() => {
    if (!imported) return { formatVersion: 2 as const, documents: [document], mappings: [] };
    const { bundle, sources } = importLegacyFiles({
      name: document.name,
      files: [
        {
          name: 'owner-workbook.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    return applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  })();
  return {
    definition,
    document: definition.documents[0]!,
    table: table.id,
    root: root.id,
    target: target.id,
    form: form.id,
    type,
    rows: item.rowsBefore,
  };
}
