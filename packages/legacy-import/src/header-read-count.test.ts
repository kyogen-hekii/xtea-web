import { expect, test } from 'vitest';
import { applicationSchema, headerInitialReadCount, validateApplication } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'NativeRead',
    files: [{ name: 'native.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}
test('XF300 imported and web-edited read controls round-trip through the canonical model without losing unknown metadata', () => {
  const definition = imported(
    `<System Name="Read"><Table ID="P" Name="Parent"><Field ID="ID" Name="ID" Type="VARCHAR" Size="10"/><Key Type="PK" Fields="ID"/></Table><Table ID="C" Name="Child"><Field ID="PID" Name="Parent" Type="VARCHAR" Size="10"/><Field ID="SEQ" Name="Seq" Type="INTEGER" Size="10"/><Key Type="PK" Fields="PID;SEQ"/></Table><Function ID="H" Name="Header" Type="XF300" HeaderTable="P"><Field DataSource="P.ID"/><Detail Table="C" HeaderKeyFields="ID" KeyFields="PID;SEQ" InitialReadCount="+01" InitialListing="T" UnrecognizedReadControl="keep"><Column DataSource="C.SEQ"/></Detail></Function></System>`,
  );
  const doc = definition.documents[0]!;
  const detail = doc.functions[0]!.details[0]!;
  expect(headerInitialReadCount(detail)).toBe(1);
  expect(detail.attributes.UnrecognizedReadControl).toBe('keep');
  detail.attributes.InitialReadCount = '7';
  detail.attributes.InitialListing = '';
  expect(validateApplication(definition).filter((issue) => issue.severity === 'error')).toEqual([]);
  const restored = applicationSchema.parse(JSON.parse(JSON.stringify(definition))).documents[0]!
    .functions[0]!.details[0]!;
  expect(headerInitialReadCount(restored)).toBe(7);
  expect(restored.attributes).toMatchObject({
    InitialListing: '',
    UnrecognizedReadControl: 'keep',
  });
});
