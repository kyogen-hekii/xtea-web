import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { o09Option } from '../../../tests/fixtures/o09-interactive';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { RuleExecution } from './application-rule-execution';

for (const imported of [false, true]) {
  test(`FIX-1113b dialog getters share native coercion/refusal in synchronous guest imported=${imported}`, async () => {
    const f = o09Option(imported, '0');
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'fix-dialog-sync-')));
    const id = store.create({ name: 'Unrelated dialog getter controls' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
    const rules = new RuleExecution(db, f.document, f.root);
    try {
      rules.run(
        [
          {
            id: 'getters',
            name: '',
            event: '',
            phase: '',
            attributes: {},
            text: `
        var options=session.getOptionDialog();options.addOption('Left');options.addOption('Right');
        instance.returnMap.put('INDEXES',[options.getOptionAt(0.75),options.getOptionAt('other'),options.getOptionAt(-0.75),options.getOptionAt('1.75'),options.getOptionAt(-1),options.getOptionAt(2)]);
        var dialog=session.getInputDialog(),empty=dialog.addField('Unselected','LISTBOX',0,'empty');
        var refused=false;try{empty.getValue();}catch(e){refused=true;}
        if(!refused)throw Error('empty getter did not refuse');
        var aliasRefused=false;try{dialog.getValueOfFieldByParmID('empty');}catch(e){aliasRefused=true;}
        empty.addItem('A real null',null);
        instance.returnMap.put('REFUSED',refused && aliasRefused);
        instance.returnMap.put('SELECTED_NULL',empty.getValue());
        instance.returnMap.put('ITEM',empty.getItem());
      `,
          },
        ],
        'getters',
      );
      expect(rules.returnMap()).toMatchObject({
        INDEXES: ['Left', 'Left', 'Left', 'Right', '', ''],
        REFUSED: true,
        SELECTED_NULL: null,
        ITEM: 'A real null',
      });
    } finally {
      rules.close();
      db.close();
      await store.closeExecutions();
      rmSync(store.root, { recursive: true, force: true });
    }
  });

  test(`FIX-1113b unhandled empty LISTBOX getter is visible and rolls back SQL/audit/versions imported=${imported}`, async () => {
    const f = o09Option(imported, '0');
    const root = f.definition.documents[0]!.functions.find((fn) => fn.id === f.root)!;
    const table = f.definition.documents[0]!.tables[0]!;
    root.scripts[0]!.text = `var op=instance.createTableOperator('Insert','${table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',7);op.execute();var d=session.getInputDialog();d.addField('Empty choice','LISTBOX',0,'empty').getValue();instance.returnMap.put('AFTER',true);instance.commit();`;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'fix-dialog-async-')));
    const id = store.create({ name: 'Atomic ordinary getter failure' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    const effects = () => ({
      history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
    });
    const before = effects();
    try {
      const done = await store.startExecution(
        id,
        f.root,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      // The getter still throws and stops the body; XF000.execute catches that
      // ordinary script exception and publishes99 (FIX-1113c), not a failed VM.
      expect(done.status, done.error).toBe('completed');
      expect(done.result?.RETURN_CODE).toBe('99');
      expect(done.logs.join('\n')).toContain('候補');
      expect(done.result?.AFTER).toBeUndefined();
      expect(done.commits).toBe(0);
      expect(done.outputs ?? []).toEqual([]);
      expect(
        store.applicationList(
          id,
          f.definition.documents[0]!.functions.find((fn) => fn.type === 'XF100')!.id,
          {},
          'owner',
        ).records,
      ).toEqual([]);
      expect(effects()).toEqual(before);
    } finally {
      db.close();
      await store.closeExecutions();
      rmSync(store.root, { recursive: true, force: true });
    }
  });
}
