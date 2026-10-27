import { expect, test } from 'vitest';
import {
  editFunctionAttribute,
  functionDefinitionProblems,
  modelDocumentSchema,
  newDocument,
  newFunction,
  newTable,
  type ModelDocument,
} from '@xtea/model';
import { applicationFromLegacy, exportRuntimeFunctionsXml, importLegacyFiles } from './index';

function imported(xml: string): ModelDocument {
  const { bundle, sources } = importLegacyFiles({
    name: 'Timer definition',
    files: [{ name: 'timer.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const source = `<System Name="Timer import" Future="root"><Function ID="ImportedWork" Name="Imported" Type="XF000" TimerOption="NOW" TimerMessage="開始前" Future="retain" Script="instance.returnMap.put('X','one');"><Extension token="preserve"/></Function></System>`;

test.each(['imported', 'web'] as const)(
  'R02 C1.2 %s: native import/export and canonical JSON retain timer attributes and extensions',
  (origin) => {
    for (const option of [
      '',
      'CONSOLE',
      'NOW',
      '20:00',
      'LIST(08:00,12:00) REPEAT(09:00,18:00,300)',
    ]) {
      const document =
        origin === 'imported' ? imported(source) : newDocument('runtime', 'NewWork', 'New');
      if (origin === 'web') {
        const fn = newFunction('WebWork', newTable('', 'Process'), 'XF000');
        fn.attributes.Future = 'retain';
        document.functions = [fn];
      }
      const fn = document.functions[0]!;
      document.functions[0] = editFunctionAttribute(
        editFunctionAttribute(fn, 'TimerOption', option),
        'TimerMessage',
        '処理中',
      );
      const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(document)));
      expect(functionDefinitionProblems(saved, saved.functions[0]!)).toEqual([]);
      const xml = exportRuntimeFunctionsXml(saved);
      const again = imported(xml).functions[0]!;
      expect(again.attributes.TimerOption ?? '').toBe(option);
      expect(again.attributes.TimerMessage).toBe('処理中');
      expect(again.attributes.Future).toBe('retain');
      if (origin === 'imported') expect(xml).toContain('<Extension token="preserve"');
    }
  },
);

test('R02 C1.7: an unknown or malformed imported timer is diagnosed but not destroyed on save/native export', () => {
  for (const option of ['FUTURE_TIMER', 'LIST(08:00']) {
    const doc = imported(source);
    doc.functions[0] = editFunctionAttribute(doc.functions[0]!, 'TimerOption', option);
    const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
    expect(functionDefinitionProblems(saved, saved.functions[0]!)).toHaveLength(1);
    const xml = exportRuntimeFunctionsXml(saved);
    const again = imported(xml);
    expect(again.functions[0]!.attributes).toMatchObject({ TimerOption: option, Future: 'retain' });
    expect(xml).toContain('<Extension token="preserve"');
    expect(functionDefinitionProblems(again, again.functions[0]!)).toHaveLength(1);
  }
});
