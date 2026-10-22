import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import { headerDetailFixture } from '../../fixtures/header-detail';
import { numberingFixture } from '../../fixtures/numbering';
import { batchFixture } from '../../fixtures/batch-list';

/** Browser-only applications: no production dispatch knows these identifiers. */
export function authoredCalendar() {
  const document = newDocument('runtime', 'PersonalDates', '個人の予定');
  const table = newTable('Appointments', '予定');
  table.fields = [
    { ...newField('DAY', '日付'), type: 'DATE', size: 10, nullable: false },
    { ...newField('NOTE', '記録'), size: 80, nullable: false },
  ];
  table.keys = [{ type: 'PK', fields: ['DAY'] }];
  const form = newFunction('AppointmentEdit', table, 'XF200');
  form.scripts = [
    {
      id: 'reject',
      name: '業務検査',
      event: 'BC;BU',
      phase: 'AR()',
      attributes: {},
      text: "if(Appointments_NOTE.value==='reject') Appointments_NOTE.setError('業務上の拒否: 記録を修正してください');",
    },
  ];
  const unsupported = newFunction('ExternalProgram', table, 'XF000');
  unsupported.scripts = [
    {
      id: 'external',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "session.executeProgram('not-executed');",
    },
  ];
  document.tables = [table];
  document.functions = [form, unsupported];
  return { formatVersion: 2 as const, documents: [document], mappings: [] };
}

/** Compose existing source-backed modules into one project, so output/restore
 * observe the data changed earlier in the journey rather than a fresh fixture. */
export function journeyApplication(imported: boolean) {
  const prefix = imported ? 'Expedition' : 'Workshop';
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const numbers = numberingFixture(prefix + 'Tickets');
  const batch = batchFixture(prefix + 'Stock');
  batch.batch.scripts.push(
    {
      id: 'o01-reject',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if(${batch.table.id}_COUNT.value===9) ${batch.table.id}_COUNT.setError('O01 batch rejected');`,
    },
    {
      id: 'o01-selected-race',
      name: '',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `if(${batch.table.id}_ID.value===2 && ${batch.table.id}_COUNT.value===5) { var op=instance.createTableOperator('Update','${batch.table.id}'); op.addKeyValue('TENANT','2026'); op.addKeyValue('ID',1); op.setValueOf('NOTE','must roll back'); op.execute(); }`,
    },
  );
  document.functions
    .find((fn) => fn.type === 'XF310')!
    .scripts.push({
      id: 'o01-late-reject',
      name: '',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `if(${prefix}_PROJECT_TITLE.value==='late-reject') throw Error('O01 aggregate late rejection');`,
    });
  const control = newFunction(prefix + 'Control', numbers.numbers, 'XF200');
  document.tables.push(...numbers.document.tables, ...batch.document.tables);
  document.functions.push(...numbers.document.functions, ...batch.document.functions, control);
  document.attributes.NumberingTable = numbers.numbers.id;
  document.menus = [];
  document.editorSystem = {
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
  const list = document.functions.find((fn) => fn.id === prefix + '_LIST')!;
  list.buttons.push({ caption: 'Excelへ出力', action: 'OUTPUT', number: '6', position: 4 });
  const pdf = newFunction(prefix + 'PDF', document.tables[0]!, 'XF290');
  pdf.phrases = [
    {
      id: 'title',
      attributes: {
        Block: 'PARAGRAPH',
        Value: `&DataSource(${prefix}_PROJECT.TITLE)`,
        Order: '10',
        FontID: 'BODY',
        FontSize: '12',
        FontStyle: 'NORMAL',
        Alignment: 'LEFT',
      },
    },
  ];
  const output = newFunction(prefix + 'Outputs', document.tables[0]!, 'XF000');
  output.scripts = [
    {
      id: 'output',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    instance.parmMap.put('TENANT','2026'); instance.parmMap.put('CODE','P9');
    instance.callFunction('${pdf.id}'); instance.callFunction('${list.id}');
  `,
    },
  ];
  document.functions.push(pdf, output);
  // A different structure and key type in the imported application, not just renamed IDs.
  if (imported) {
    document.tables[0]!.fields[0]!.type = 'VARCHAR';
    document.tables[1]!.fields[0]!.type = 'VARCHAR';
    const extra = newTable('TravelDates', '旅程');
    extra.fields = [{ ...newField('DAY', '日付'), type: 'DATE', nullable: false }];
    extra.keys = [{ type: 'PK', fields: ['DAY'] }];
    document.tables.push(extra);
  }
  return { definition, document, numbers, control, batch, prefix, list, output };
}

// Dedicated native-format input, not a hand-rewritten CONCEPTWARE application.
export const importedLoans = `<?xml version="1.0" encoding="UTF-8"?>
<System ID="LibraryLoans" Name="図書の貸出" Custom="keep-source">
  <Table ID="READERS" Name="読者" UpdateCounter="UPDCOUNTER">
    <Field ID="CODE" Name="読者番号" Type="VARCHAR" Size="10" Nullable="F" Order="10"/>
    <Field ID="NAME" Name="読者名" Type="VARCHAR" Size="80" Nullable="F" Order="20"/>
    <Key Type="PK" Fields="CODE"/>
  </Table>
  <Table ID="LOANS" Name="貸出" UpdateCounter="UPDCOUNTER">
    <Field ID="BORROWER" Name="借主" Type="VARCHAR" Size="10" Nullable="F" Order="10"/>
    <Field ID="SEQ" Name="貸出番号" Type="INTEGER" Size="10" Nullable="F" Order="20"/>
    <Field ID="TITLE" Name="書名" Type="VARCHAR" Size="80" Nullable="F" Order="30"/>
    <Key Type="PK" Fields="BORROWER;SEQ"/>
    <Refer ID="reader" ToTable="READERS" TableAlias="borrower" WithKeyFields="LOANS.BORROWER" ToKeyFields="CODE" Fields="NAME"/>
  </Table>
  <Function ID="ReaderEdit" Name="読者の編集" Type="XF200" PrimaryTable="READERS">
    <Field DataSource="READERS.CODE"/><Field DataSource="READERS.NAME"/>
  </Function>
  <Function ID="LoanEdit" Name="貸出の編集" Type="XF200" PrimaryTable="LOANS">
    <Field DataSource="LOANS.BORROWER"/><Field DataSource="LOANS.SEQ"/><Field DataSource="LOANS.TITLE"/>
    <Field DataSource="borrower.NAME" FieldOptions="NON_EDITABLE"/>
    <Script Name="業務検査" EventP="BC;BU" EventR="AR()"><![CDATA[if(LOANS_TITLE.value==='reject') LOANS_TITLE.setError('業務上の拒否: 記録を修正してください');]]></Script>
  </Function>
  <Function ID="ExternalProgram" Name="外部プログラム" Type="XF000" PrimaryTable="LOANS">
    <Script Name="external" EventP="execute"><![CDATA[session.executeProgram('not-executed');]]></Script>
  </Function>
  <Unknown Payload="retain-not-execute"/>
</System>`;
