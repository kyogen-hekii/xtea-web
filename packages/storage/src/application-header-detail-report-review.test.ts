import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { inspectPdf, spacedPdfText } from '../../../tests/fixtures/pdf-inspection';
import { reportRule } from '../../../tests/fixtures/report-pdf';

function setup(change: (f: ReturnType<typeof headerDetailReportFixture>) => void) {
  const f = headerDetailReportFixture('BindingReview', false, 2);
  change(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r24-review-')));
  const id = store.create({ name: 'Review regression' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = () =>
    store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  return { ...f, store, id, start };
}

for (const access of ['getter', 'direct'] as const)
  test(`RV-01 ${access}: only declared local columns shadow header aliases, and reference reads cannot load into inherited header cells`, async () => {
    const f = setup((f) => {
      f.table.references[0]!.displayFields = ['CODE', 'LABEL'];
      f.table.scripts.at(-1)!.text +=
        "instance.setVariant('headerCode',party_CODE);instance.setVariant('headerLabel',party_LABEL);party_CODE.setColor('blue');";
      f.lines.references[0]!.alias = 'party';
      f.first.columns[1]!.source = 'party.LABEL';
      f.first.attributes.OrderBy = 'party.LABEL(A)';
      f.report.details = [f.first];
      f.report.phrases!.at(-1)!.attributes.Value = '&DataSource(party.CODE)';
      f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
        "line.setValueOf('LOOKUP','P')",
        "line.setValueOf('LOOKUP','D')",
      ).replace(
        'insert.execute();',
        `insert.execute();var detailLookup=instance.createTableOperator('Insert','${f.lookup.id}');detailLookup.setValueOf('CODE','D');detailLookup.setValueOf('LABEL','Detail label');detailLookup.execute();`,
      );
      const check = `var inherited=${access === 'direct' ? 'party_CODE' : "instance.getFieldObjectByID('party','CODE')"};
      if(inherited!==instance.getVariant('headerCode'))throw Error('undeclared local CODE shadowed header object');
      if(inherited.value!=='P' || inherited.getColor()!=='blue')throw Error('detail read changed inherited header');
      if(instance.getFieldObjectByID('party','LABEL')!==party_LABEL || party_LABEL===instance.getVariant('headerLabel'))throw Error('declared LABEL did not shadow header');
      if(instance.getVariant('headerLabel').value!=='Reference party')throw Error('detail read changed header LABEL');`;
      f.lines.scripts = [
        reportRule(
          'identity-before',
          'BR',
          '',
          check +
            `
          var rows=typeof rows==='undefined'?0:rows;rows++;
          if(party_LABEL.value!=='' || party_LABEL.getColor()!=='black')throw Error('local LABEL not initialized');
          if(rows===1){var localLabel=party_LABEL;}else if(localLabel!==party_LABEL)throw Error('local LABEL replaced between rows');`,
        ),
        reportRule(
          'identity-after',
          'AR',
          'AR()',
          check +
            `if(party_LABEL.value!=='Detail label')throw Error('local LABEL not loaded');
          party_LABEL.setColor(rows===1?'red':'green');
          ${f.lines.id}_TEXT.value='Row '+rows+': '+party_LABEL.value+' / '+inherited.value;
          instance.returnMap.put('INHERITED',inherited.value);instance.returnMap.put('ROWS',rows);`,
        ),
      ];
    });
    const state = await f.start();
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ INHERITED: 'P', ROWS: 2 });
    const pdf = await inspectPdf(
      f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
    );
    expect(spacedPdfText(pdf)).toContain('Row 1: Detail label / P');
    expect(spacedPdfText(pdf)).toContain('Row 2: Detail label / P');
    expect(pdf.text).toContain('Reference party');
    const operators = pdf.operators.join('\n');
    expect(operators).toContain('1 0 0 rg'); // first row's local LABEL snapshot
    expect(operators).toContain(`0 ${178 / 255} 0 rg`); // second row, same local object
    expect(operators).toMatch(/0 0 1 rg(?:(?!\brg\b)[\s\S])*?<50> Tj/); // inherited footer CODE=P remains blue
  });

test('RV-02: retained declaration functions resolve their mutable declaration binding, not a private self name', async () => {
  const f = setup((f) => {
    f.report.details = [f.first];
    f.lines.scripts = [
      reportRule(
        'self-binding',
        'AR',
        'AR()',
        `
      var count=typeof count==='undefined'?0:count;count++;
      if(count===1){function mutable(){return mutable;}var held=mutable;mutable=7;}
      if(held()!==7)throw Error('function acquired private self binding');
      instance.returnMap.put('SELF',held());${f.lines.id}_TEXT.value='self='+held();
    `,
      ),
    ];
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.SELF).toBe(7);
  expect(
    (
      await inspectPdf(
        f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
      )
    ).text,
  ).toContain('self=7');
});

test('RV-04: empty ScriptText skips shared execution, whitespace evaluates, and Hold skips both', async () => {
  const f = setup((f) => {
    f.report.details = [f.first];
    f.document.scripts.push(
      reportRule(
        'shared-side-effect',
        'ScriptFunctions',
        '',
        "instance.setVariant('sharedCount',Number(instance.getVariant('sharedCount')||0)+1);instance.returnMap.put('SHARED',instance.getVariant('sharedCount'));",
      ),
    );
    const rules = (prefix: string) => [
      reportRule(prefix + '-empty', 'BR', '', ''),
      reportRule(prefix + '-whitespace', 'BR', '', ' \n\t'),
      { ...reportRule(prefix + '-held', 'BR', '', ' '), attributes: { Hold: 'T' } },
      reportRule(
        prefix + '-real',
        'AR',
        'AR()',
        `instance.returnMap.put('${prefix}_BEFORE',instance.getVariant('sharedCount'));`,
      ),
    ];
    f.table.scripts = rules('HEADER');
    f.lines.scripts = rules('DETAIL');
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ HEADER_BEFORE: 1, DETAIL_BEFORE: 5, SHARED: 6 });
  expect(
    (
      await inspectPdf(
        f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
      )
    ).text,
  ).toContain('Item 1');
});

test('RV-03: valid legacy KeyFields selects a non-PK header and the cloned detail, while HeaderKeyFields maps the relation', async () => {
  const xml = `<System Name="Legacy header keys"><PrintFont ID="BODY" PDFFontName="Helvetica" PDFEncoding="Cp1252"/>
    <Table ID="H" Name="Header"><Field ID="ID" Type="VARCHAR" Size="40"/><Field ID="CODE" Type="VARCHAR" Size="40"/><Field ID="LINK" Type="VARCHAR" Size="40"/><Field ID="TITLE" Type="VARCHAR" Size="80"/><Key Type="PK" Fields="ID"/></Table>
    <Table ID="D" Name="Detail"><Field ID="CODE" Type="VARCHAR" Size="40"/><Field ID="SEQ" Type="INTEGER" Size="10"/><Field ID="TEXT" Type="VARCHAR" Size="80"/><Key Type="PK" Fields="CODE;SEQ"/></Table>
    <Function ID="Print" Type="XF390" HeaderTable="H" KeyFields="CODE" HeaderKeyFields="LINK" DetailTable="D" TableFontID="BODY" TableFontSize="10"><HeaderPhrase Block="PARAGRAPH" FontID="BODY" FontSize="10" Value="&amp;DataSource(H.TITLE)"/><Column DataSource="D.TEXT" Width="100" Alignment="LEFT"/></Function>
    <Function ID="HeaderEdit" Type="XF200" PrimaryTable="H"><Field DataSource="H.ID"/><Field DataSource="H.CODE"/><Field DataSource="H.LINK"/><Field DataSource="H.TITLE"/></Function>
    <Function ID="DetailEdit" Type="XF200" PrimaryTable="D"><Field DataSource="D.CODE"/><Field DataSource="D.SEQ"/><Field DataSource="D.TEXT"/></Function></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'Legacy keys',
    files: [{ name: 'keys.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  );
  const normalized = definition.documents[0]!.functions.find((fn) => fn.id === 'Print')!;
  expect(normalized.headerKeys).toEqual(['CODE']);
  expect(normalized.details[0]).toMatchObject({ headerFields: ['LINK'], keyFields: ['CODE'] });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r24-keys-')));
  const id = store.create({ name: 'Legacy non-PK keys' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
    definitionRevision: 1,
    values: {
      ID: 'physical-id',
      CODE: 'business-key',
      LINK: 'child-key',
      TITLE: 'Selected non-PK header',
    },
  });
  store.writeApplicationRecord(id, 'DetailEdit', 'create', {
    definitionRevision: 1,
    values: { CODE: 'child-key', SEQ: '1', TEXT: 'Selected linked detail' },
  });
  const state = await store.startExecution(
    id,
    'Print',
    { requestId: randomUUID(), definitionRevision: 1, parameters: { CODE: 'business-key' } },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(
    store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes,
  );
  expect(pdf.text).toContain('Selected non-PK header');
  expect(pdf.text).toContain('Selected linked detail');
});
