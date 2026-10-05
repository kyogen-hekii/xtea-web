import { expect, test } from 'vitest';
import {
  deleteTableIO,
  deleteWebPage,
  functionTableIO,
  saveTableIO,
  saveWebPage,
  tableIOValues,
  webPages,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'integrated IO',
    files: [{ name: 'integrated.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}

test('M24 guards protect M29/M30 IO editors against unprojected source references', () => {
  const doc = imported(`<System Name="Integration"><Table ID="T" Name="Table"/>
    <Function ID="F" Name="Function"><IOWebPage ID="W" Name="Web"/>
    <IOTable ID="I" TableID="T" SortKey="0010"/></Function>
    <Future><Use FunctionID="F" IOID="W"/><Use FunctionID="F" IOID="I"/></Future></System>`);
  const page = webPages(doc, 0)[0]!;
  const io = functionTableIO(doc, 0)[0]!;
  const unchanged = JSON.stringify(doc);
  expect(() => deleteWebPage(doc, 0, page.id)).toThrow(/参照/);
  expect(() =>
    saveWebPage(
      doc,
      0,
      {
        ID: 'RENAMED',
        Name: 'Web',
        SortKey: '',
        Descriptions: '',
        FileName: '',
      },
      page.id,
    ),
  ).toThrow(/参照/);
  expect(() => deleteTableIO(doc, 0, io.id)).toThrow(/参照/);
  expect(() => saveTableIO(doc, 0, { ...tableIOValues(io), ID: 'RENAMED' }, io.id)).toThrow(/参照/);
  expect(JSON.stringify(doc)).toBe(unchanged);
});

test('IO deletion does not guess among duplicate imported identities', () => {
  const doc = imported(`<System Name="Ambiguous"><Table ID="T" Name="Table"/>
    <Function ID="F" Name="Function"><IOWebPage ID="X" Name="Web"/>
    <IOTable ID="X" TableID="T" SortKey="0010"/></Function></System>`);
  expect(() => deleteWebPage(doc, 0, webPages(doc, 0)[0]!.id)).toThrow(/曖昧/);
  expect(() => deleteTableIO(doc, 0, functionTableIO(doc, 0)[0]!.id)).toThrow(/曖昧/);
});
