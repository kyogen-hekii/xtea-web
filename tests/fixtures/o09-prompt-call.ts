import reference from '../../docs/inventory/driver-prompt-call-1113a-reference.json';
import { newDocument, newTable, newField, newFunction, type ModelScript } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
export { reference as promptCallReference };
export function o09PromptCall(imported: boolean, scenario: string) {
  const native = reference.binary.xf200Prompts.find((item) => item.case === scenario);
  if (!native) throw Error('Missing native prompt case');
  let document = newDocument('runtime', 'NativePrompt', 'Native prompt inputs');
  const table = newTable('PROBE_ROWS', 'Rows');
  table.fields = [
    { ...newField('ID', 'ID'), size: 40, nullable: false },
    { ...newField('LABEL', 'Label'), size: 80 },
    { ...newField('MEASURE', 'Getter observer trigger'), size: 10, virtual: true },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const form = newFunction('PROBE_PARENT', table, 'XF200'),
    child = newFunction('PROBE_LOOKUP', table, 'XF000');
  child.table = '';
  child.fields = [];
  child.columns = [];
  child.filters = [];
  form.fields.find((field) => field.source === 'PROBE_ROWS.LABEL')!.options =
    'PROMPT_CALL(PROBE_LOOKUP),PROMPT_CALL_TO_PUT(PROBE_ROWS.ID),PROMPT_CALL_TO_PUT_TO(LOOKUP.ID),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(PROBE_ROWS.LABEL)';
  const script = (event: string, phase: string, text: string): ModelScript => ({
    id: event + phase,
    name: event,
    event,
    phase,
    text,
    attributes: {},
  });
  form.scripts = [
    script('AR', 'AR()', "instance.setVariant('held',PROBE_ROWS_LABEL);"),
    script(
      'BU',
      '',
      "if(PROBE_ROWS_MEASURE.getValue()==='yes'){var d=session.getOptionDialog();d.addOption('Read getters');d.request(JSON.stringify({value:PROBE_ROWS_LABEL.getValue(),oldValue:PROBE_ROWS_LABEL.getOldValue(),sameField:instance.getVariant('held')===PROBE_ROWS_LABEL}));}",
    ),
  ];
  child.scripts = [
    script(
      'execute',
      '',
      `var d=session.getOptionDialog();d.addOption('Return captured input');d.request(JSON.stringify({function:instance.getFunctionID(),parameters:instance.parmMap.toJSON()}));instance.returnMap.clear();instance.returnMap.put('RETURN_CODE','${scenario === 'cancel' ? '01' : '00'}');instance.returnMap.put('VALUE',${scenario === 'null' ? 'null' : "'selected value'"});${scenario === 'return-to' ? "instance.returnMap.put('RETURN_TO','PROBE_PARENT');" : ''}`,
    ),
  ];
  document.tables = [table];
  document.functions = [form, child];
  document.menus = [{ id: 'MAIN', name: 'Main', functions: [form.id] }];
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Captured prompt inputs',
      files: [
        {
          name: 'prompts.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    document = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    ).documents[0]!;
  }
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    native,
    root: form.id,
  };
}
