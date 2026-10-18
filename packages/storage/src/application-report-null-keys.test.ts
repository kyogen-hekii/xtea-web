import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newField } from '@xtea/model';
import { reportFixture, reportRule } from '../../../tests/fixtures/report-pdf';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';

// XF290:690,1665–1693 asks any-key-nullable AND any-component-isNull.
// XFUtility:374–380 compares INTERNAL STRINGS, not getter numbers or raw SQL NULL.
const cases = [
  { type: 'INTEGER', scale: 0, nullable: true, composite: '', skip: true },
  { type: 'INTEGER', scale: 0, nullable: false, composite: '', skip: false },
  { type: 'DECIMAL', scale: 0, nullable: true, composite: '', skip: true },
  { type: 'DECIMAL', scale: 1, nullable: true, composite: '', skip: true },
  { type: 'DECIMAL', scale: 2, nullable: true, composite: '', skip: false },
  { type: 'DECIMAL', scale: 7, nullable: true, composite: '', skip: false },
  { type: 'INTEGER', scale: 0, nullable: false, composite: 'nullable-other', skip: true },
  { type: 'INTEGER', scale: 0, nullable: false, composite: 'required-other', skip: false },
  { type: 'INTEGER', scale: 0, nullable: true, composite: 'required-other', skip: true },
];

test.each(cases)(
  'RV-S03-04: $type/$scale nullable=$nullable composite=$composite skip=$skip uses retained component null meaning for events and effects',
  async ({ type, scale, nullable, composite, skip }) => {
    const f = reportFixture('ComponentNullKey');
    const t = f.table.id;
    Object.assign(
      f.table.fields.find((field) => field.id === 'LOOKUP')!,
      { type, size: 20, scale, nullable },
    );
    Object.assign(
      f.lookup.fields.find((field) => field.id === 'CODE')!,
      { type, size: 20, scale },
    );
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "insert.setValueOf('CODE','P')",
      "insert.setValueOf('CODE','0')",
    ).replace("row.setValueOf('LOOKUP','P')", "row.setValueOf('LOOKUP','0')");
    if (composite) {
      f.table.fields.push({
        ...newField('LINK', 'Other component'),
        nullable: composite === 'nullable-other',
      });
      f.lookup.fields.push({ ...newField('PART', 'Other key'), nullable: false });
      f.lookup.keys[0]!.fields.push('PART');
      f.table.references[0]!.fields.push(t + '.LINK');
      f.table.references[0]!.targetFields.push('PART');
      f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
        'insert.execute();',
        "insert.setValueOf('PART','x');insert.execute();",
      ).replace('row.execute();', "row.setValueOf('LINK','x');row.execute();");
    }
    const componentNull = type === 'INTEGER' || scale <= 1;
    f.report.scripts.push(
      reportRule(
        'nullMeaning',
        'AR',
        'BR()',
        `
      if(${t}_LOOKUP.value!==0 || ${t}_LOOKUP.oldValue!==0 || ${t}_LOOKUP.valueChanged || ${t}_LOOKUP.isNull()!==${componentNull}) throw Error('component numeric zero meaning');
      instance.returnMap.put('COMPONENT_NULL',${t}_LOOKUP.isNull());
    `,
      ),
      reportRule(
        'referenceEffect',
        'AR',
        'AR(party)',
        `
      const op=instance.createTableOperator('Update','${f.lookup.id}');
      op.addKeyValue('CODE','0');${composite ? "op.addKeyValue('PART','x');" : ''}
      op.setValueOf('LABEL','reference read side effect');op.execute();
    `,
      ),
    );
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-null-key-')));
    const id = store.create({ name: 'Component null keys' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    for (const fn of [f.root, f.report]) {
      const state = await store.startExecution(id, fn.id, {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { KEY: 'one' },
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.result!.COMPONENT_NULL).toBe(componentNull);
      expect(String(state.result!.EVENTS).includes('AR(party)')).toBe(!skip);
      const pdf = await inspectPdf(
        store.executionOutput(id, state.id, state.outputs![0]!.id).bytes,
      );
      expect(
        pdf.text.includes(fn === f.root ? 'Reference party' : 'reference read side effect'),
      ).toBe(!skip);
    }
    // XF100 lists deliberately use another null contract, so they can observe key 0
    // and tell whether the report AR(alias) actually mutated the physical target.
    const row = store.applicationList(id, 'ComponentNullKey_List', {}).records[0]!;
    expect(row.values['party.LABEL']).toBe(skip ? 'Reference party' : 'reference read side effect');
    expect(row.values[t + '.LOOKUP']).toBe(type === 'INTEGER' ? '0' : (0).toFixed(scale));
  },
);
