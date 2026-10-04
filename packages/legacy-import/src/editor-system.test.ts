import { expect, test } from 'vitest';
import {
  addSubsystem,
  assignSubsystem,
  editorSystemOf,
  modelDocumentSchema,
  newDocument,
  removeSystemChild,
  systemFields,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';

test('native Editor system settings/children and hierarchy use the same canonical edit path as native drafts', () => {
  const xml = `<System Name="imported" Version="1" Remarks="line#EOL#two" DatabaseName="jdbc:derby://localhost/db" Future="root">
    <Subsystem ID="B" Name="last" Remarks="old#EOL#body" Future="group"><Unknown Keep="yes"/></Subsystem>
    <Subsystem ID="A" Name="first"/>
    <SubDB ID="R" Name="jdbc:h2:tcp://localhost/sub" Password="secret" Future="db"><Unknown Keep="child"/></SubDB>
    <PrintFont ID="P" FontName="serif" PDFFontName="Times" PDFEncoding="Identity-H" Future="font"/>
    <Table ID="T" SubsystemID="A" Name="Record"><Field ID="ID" Type="CHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table>
    <Function ID="F" SubsystemID="A" Name="Search" Type="XF100" PrimaryTable="T"/>
  </System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'editor',
    files: [{ name: 'editor.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const doc = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  expect(doc.diagrams.map((item) => item.id)).toEqual(['B', 'A']);
  expect(editorSystemOf(doc).subDBs[0]).toMatchObject({ attributes: { ID: 'R', Future: 'db' } });
  expect(editorSystemOf(doc).printFonts[0]).toMatchObject({
    attributes: { PDFEncoding: 'Identity-H', Future: 'font' },
  });
  expect(removeSystemChild(doc, 'subDBs', 'R')).toBeNull();
  const native = assignSubsystem(addSubsystem(doc, 'C', 'new')!, 'function', 'F', 'C')!;
  expect(native.functions[0]?.attributes.SubsystemID).toBe('C');
  expect(native.functions[0]?.sourceNodeId).toBe(doc.functions[0]?.sourceNodeId);
  expect(native.tables[0]?.group).toBe('A');
  expect(native.diagrams[0]?.attributes.Future).toBe('group');
  expect(JSON.parse(native.sourceTree).children[0].children[0].attributes.Keep).toBe('yes');
  expect(modelDocumentSchema.parse(JSON.parse(JSON.stringify(native)))).toEqual(native);

  // The same canonical child/attribute update is applied to a Web-created and an imported
  // document; imported unknown siblings/attributes remain in provenance and projection.
  const edited = [native, newDocument('runtime', 'web', 'Web')].map((document) => {
    const all = Object.values(systemFields).flat();
    const attributes = Object.fromEntries(
      all.map((key) => [
        key,
        key === 'HashFormat'
          ? 'SHA-256;10;true'
          : key === 'DateFormat'
            ? 'jp11'
            : key === 'LoggingSize'
              ? '0'
              : ['ProxyPort', 'SmtpPort'].includes(key)
                ? '2525'
                : key.startsWith('Skip') || key === 'AutoConnectToEdit'
                  ? 'T'
                  : `edited-${key}`,
      ]),
    );
    const settings = editorSystemOf(document);
    const subDBs = [
      ...settings.subDBs.map((child) => ({
        ...child,
        attributes: { ...child.attributes, Description: 'edited' },
      })),
      {
        id: 'ADDED',
        attributes: {
          ID: 'ADDED',
          Name: 'jdbc:h2:tcp://localhost/new',
          Description: 'new',
          User: 'reader',
          Password: 'protected',
          DBCP: 'MaxActive=2',
        },
      },
    ];
    const printFonts = [
      ...settings.printFonts.map((child) => ({
        ...child,
        attributes: { ...child.attributes, PDFEncoding: 'UTF-8' },
      })),
      {
        id: 'NEWFONT',
        attributes: {
          ID: 'NEWFONT',
          FontName: 'Sans',
          PDFFontName: 'Helvetica',
          PDFEncoding: 'Identity-H',
        },
      },
    ];
    return modelDocumentSchema.parse(
      JSON.parse(
        JSON.stringify({
          ...document,
          attributes: { ...document.attributes, ...attributes },
          editorSystem: { format: 1, subDBs, printFonts },
        }),
      ),
    );
  });
  for (const document of edited) {
    expect(document.editorSystem?.subDBs.at(-1)?.attributes.Password).toBe('protected');
    expect(document.editorSystem?.printFonts.at(-1)?.attributes.PDFFontName).toBe('Helvetica');
    expect(document.attributes.HashFormat).toBe('SHA-256;10;true');
    expect(
      removeSystemChild(document, 'subDBs', 'ADDED')?.editorSystem?.subDBs.some(
        (child) => child.id === 'ADDED',
      ),
    ).toBe(false);
    expect(
      removeSystemChild(document, 'printFonts', 'NEWFONT')?.editorSystem?.printFonts.some(
        (child) => child.id === 'NEWFONT',
      ),
    ).toBe(false);
  }
  expect(edited[0]!.attributes.Future).toBe('root');
  expect(edited[0]!.editorSystem?.subDBs[0]?.attributes.Future).toBe('db');
  expect(edited[0]!.editorSystem?.printFonts[0]?.attributes.Future).toBe('font');
  expect(edited[0]!.sourceTree).toBe(doc.sourceTree);
});
