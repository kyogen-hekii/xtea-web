import { expect, test } from 'vitest';
import { subsystemDBTrace } from '@xtea/model';
import { applicationFromLegacy, exportNativeDefinitionsXml, importLegacyFiles } from './index';

function load(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Trace',
    files: [{ name: 'trace.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}

test('DB tabs aggregate relative to the selected subsystem, retain exact IO rows and rederive after export', () => {
  const document =
    load(`<System Name="Trace"><Subsystem ID="A"><SubsystemTable TableID="DiagramOnly"/></Subsystem><Subsystem ID="B"/>
  <Table ID="Own" Name="Owned" SubsystemID="A"/><Table ID="Foreign" Name="Foreign" SubsystemID="B"/><Table ID="DiagramOnly" Name="Diagram only" SubsystemID="B"/>
  <Function ID="X" Name="Local" SubsystemID="A"><IOTable ID="1" TableID="Own" OpC="+"/><IOTable ID="2" TableID="Own" OpU="+"/><IOTable ID="3" TableID="Foreign" OpD="+"/><IOTable ID="4" TableID="Missing" OpD="+"/></Function>
  <Function ID="Y" Name="Visitor" SubsystemID="B"><IOTable ID="1" TableID="Own" OpR="+"/><IOTable ID="2" TableID="Foreign" OpC="+"/></Function></System>`);
  for (const doc of [document, load(exportNativeDefinitionsXml(document))]) {
    const trace = subsystemDBTrace(doc, 'A');
    expect(
      trace.owned.map(({ table, local, incoming, uses }) => [
        table.id,
        local,
        incoming,
        uses.length,
      ]),
    ).toEqual([['Own', 'CU', 'R', 3]]);
    expect(trace.foreign.map(({ table, local, uses }) => [table.id, local, uses.length])).toEqual([
      ['Foreign', 'D', 1],
      ['DiagramOnly', '', 0],
    ]);
    expect(trace.foreign[0]?.uses[0]?.io.attributes.ID).toBe('3');
  }
  expect(subsystemDBTrace(document, 'A').diagnostics.join()).toContain('Missing');
});
