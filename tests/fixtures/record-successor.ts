import {
  newFunction,
  newTable,
  newField,
  newDetail,
  type ModelScript,
  type ScreenField,
} from '@xtea/model';
import { headerDetailFixture } from './header-detail';
import { reportFixture } from './report-pdf';
import { legacyHeaderDetailXml } from './header-detail-report-legacy';

/** Composite-key insertion followed by a real common-runtime successor. */
export function recordSuccessorFixture(
  prefix: string,
  type: 'XF110' | 'XF310' | 'XF290' | 'XF390',
) {
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const [table, detail] = document.tables;
  const form = document.functions.find((fn) => fn.id === prefix + '_PROJECT_EDIT')!;
  const child =
    type === 'XF310'
      ? document.functions.find((fn) => fn.type === 'XF310')!
      : newFunction(
          prefix + (['XF290', 'XF390'].includes(type) ? '_AFTER_REPORT' : '_AFTER_BATCH'),
          table!,
          type,
        );
  if (type === 'XF310')
    child.details[0]!.columns = child.details[0]!.columns.filter((column) =>
      column.source.startsWith(detail!.id + '.'),
    );
  child.name = type + ' 登録後の編集';
  child.attributes.InitialListing = 'T';
  if (type === 'XF110') {
    child.buttons = [
      { caption: '選択した対象を編集', action: 'NEXT' },
      { caption: '更新', action: 'UPDATE' },
      { caption: '閉じて戻る', action: 'EXIT' },
    ];
    document.functions.push(child);
  }
  if (type === 'XF290' || type === 'XF390') {
    const report = reportFixture(prefix);
    document.editorSystem = report.document.editorSystem;
    child.attributes = { ...report.report.attributes };
    child.phrases = [
      { ...report.report.phrases![0]!, attributes: { ...report.report.phrases![0]!.attributes } },
      {
        ...report.report.phrases![1]!,
        attributes: {
          ...report.report.phrases![1]!.attributes,
          Value: `&DataSource(${table!.id}.TENANT)&Text( / )&DataSource(${table!.id}.CODE)&Text( / )&DataSource(${table!.id}.TITLE)`,
        },
      },
    ];
    if (type === 'XF390') {
      const block = newDetail('inserted-lines', table!, detail!);
      block.name = 'Inserted lines';
      block.attributes = { FontID: 'BODY', FontSize: '10', RowNoWidth: '5' };
      block.columns = [
        {
          source: detail!.id + '.LABEL',
          caption: 'Inserted detail',
          visible: true,
          options: '',
          attributes: { Width: '95', Alignment: 'LEFT' },
        },
      ];
      child.details = [block];
    }
    document.functions.push(child);
  }
  form.name = '後続処理付き登録';
  form.attributes = { ContinueAdd: 'T', FunctionAfterInsert: child.id };
  const log = newTable(prefix + '_LOG', '後続の書込');
  log.fields = [{ ...newField('ID', '識別子'), nullable: false }];
  log.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables.push(log);
  const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
    id,
    name: id,
    event,
    phase,
    text,
    attributes: {},
  });
  table!.scripts.push(
    script(
      'seed-detail',
      'AC',
      '',
      `var op=instance.createTableOperator('Insert','${detail!.id}');
      op.addValue('YEAR',${table!.id}_TENANT.value);op.addValue('OWNER',${table!.id}_CODE.value);
      op.addValue('SEQ',1);op.addValue('LABEL','inserted detail');op.execute();`,
    ),
  );
  (['XF290', 'XF390'].includes(type) ? table!.scripts : child.scripts).push(
    script(
      'key-exchange',
      'AR',
      'AR()',
      `if(String(instance.parmMap.get('TENANT'))!=='2026' || String(instance.parmMap.get('CODE')).trim()!=='NEW') throw Error('inserted composite key missing');
      if(instance.parmMap.containsKey('TITLE') || instance.parmMap.containsKey('INSTANCE_MODE')) throw Error('not key-only');
      instance.returnMap.put('CODE','child-key');instance.returnMap.put('CHILD_ONLY','ignored');`,
    ),
  );
  document.menus = [{ id: 'main', name: '登録', functions: [form.id] }];
  return { definition, document, table: table!, detail: detail!, form, child, log, script };
}

/** Native fixture syntax (XF310 owns top-level DetailTable/Column, not XF300 Detail nodes). */
export function recordSuccessorXml(f: ReturnType<typeof recordSuccessorFixture>) {
  if (f.child.type === 'XF390') return legacyHeaderDetailXml(f.document);
  const escape = (text: string) =>
    text
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('\n', '&#10;');
  const attributes = (values: Record<string, string>) =>
    Object.entries(values)
      .map(([key, value]) => ` ${key}="${escape(value)}"`)
      .join('');
  const scripts = (items: ModelScript[]) =>
    items
      .map(
        (s) =>
          `<Script${attributes({ Name: s.id, EventP: s.event, EventR: s.phase, Text: s.text })}/>`,
      )
      .join('');
  const fields = (kind: string, items: ScreenField[]) =>
    items
      .map(
        (field, index) =>
          `<${kind}${attributes({ DataSource: field.source, Order: String(index), FieldOptions: field.options })}/>`,
      )
      .join('');
  const tables = f.document.tables
    .map(
      (table) =>
        `<Table${attributes({ ID: table.id, Name: table.name })}>${table.fields
          .map(
            (field) =>
              `<Field${attributes({ ID: field.id, Name: field.name, Type: field.type, Size: String(field.size), Decimal: String(field.scale), Nullable: field.nullable ? 'T' : 'F' })}/>`,
          )
          .join(
            '',
          )}${table.keys.map((key) => `<Key${attributes({ Type: key.type, Fields: key.fields.join(';') })}/>`).join('')}${scripts(table.scripts)}</Table>`,
    )
    .join('');
  const functions = [f.form, f.child]
    .map((fn) => {
      const detail = fn.details[0];
      return `<Function${attributes({ ID: fn.id, Name: fn.name, Type: fn.type, ...fn.attributes, ...(detail ? { HeaderTable: fn.table, HeaderKeyFields: detail.headerFields.join(';'), DetailTable: detail.table, DetailKeyFields: detail.keyFields.join(';') } : { PrimaryTable: fn.table }) })}>${fields('Field', fn.fields)}${fields('Column', detail?.columns ?? fn.columns)}${fn.buttons.map((button, index) => `<Button${attributes({ Caption: button.caption, Action: button.action, Order: String(index) })}/>`).join('')}${(fn.phrases ?? []).map((phrase) => `<Phrase${attributes(phrase.attributes)}/>`).join('')}${scripts(fn.scripts)}</Function>`;
    })
    .join('');
  const fonts = (f.document.editorSystem?.printFonts ?? [])
    .map((font) => `<PrintFont${attributes(font.attributes)}/>`)
    .join('');
  return `<System Name="Imported successors">${fonts}${tables}${functions}</System>`;
}
