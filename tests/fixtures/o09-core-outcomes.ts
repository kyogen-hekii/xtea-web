import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { systemVariantsFixture } from './system-variants';
import { sessionRatesFixture } from './session-rates';
import { numberingFixture } from './numbering';

/** Authored, renamed definitions. Both creation routes converge before save/apply/run. */
export function o09CoreOutcomes(imported: boolean, prefix: string) {
  const model = sessionRatesFixture(prefix);
  const variants = systemVariantsFixture(prefix + '_Variables');
  const numbering = numberingFixture(prefix + '_Numbers');
  const document = model.document;
  document.tables = document.tables.filter((table) => table.id !== model.variants.id);
  document.functions = document.functions.filter((fn) => fn.table !== model.variants.id);
  document.tables.push(variants.table, numbering.numbers);
  document.functions.push(
    ...variants.document.functions,
    newFunction(prefix + '_SequenceEdit', numbering.numbers, 'XF200'),
  );
  document.attributes.VariantsTable = variants.table.id;
  document.attributes.NumberingTable = numbering.numbers.id;
  const items = newTable(prefix + '_Items', 'Items');
  items.fields = [
    { ...newField('ID', 'ID'), type: 'VARCHAR', size: 20, nullable: false },
    { ...newField('LABEL', 'Label'), type: 'VARCHAR', size: 60, nullable: false },
    { ...newField('QUANTITY', 'Quantity'), type: 'INTEGER', size: 8, nullable: false },
  ];
  items.keys = [{ type: 'PK', fields: ['ID'] }];
  const script = (event: string, phase: string, text: string): ModelScript => ({
    id: event + phase,
    name: event,
    event,
    phase,
    text,
    attributes: {},
  });
  items.scripts = ['BC', 'AC', 'BU', 'AU'].map((event) =>
    script(
      event,
      event === 'BC' || event === 'BU' ? 'AR()' : '',
      `session.setAttribute('${event}',Number(session.getAttribute('${event}')||0)+1);`,
    ),
  );
  const form = newFunction(prefix + '_Form', items, 'XF200');
  form.tabs = [
    { id: 'identity', caption: 'Identity', attributes: {} },
    { id: 'quantity', caption: 'Quantity', attributes: {} },
  ];
  for (const field of form.fields)
    field.tab = field.source.endsWith('.QUANTITY') ? 'quantity' : 'identity';
  const root = newFunction(prefix + '_Run', items, 'XF000');
  root.table = '';
  root.scripts = [
    script(
      'execute',
      '',
      `
    var op=instance.createTableOperator('Insert','${items.id}');
    op.setValueOf('ID','O');op.setValueOf('LABEL','operator');op.setValueOf('QUANTITY',1);
    var inserted=op.execute();
    var read=instance.createTableOperator('Select','${items.id}');read.setOrderBy('ID');
    var selected=read.execute();read.next();var first=read.getValueOf('LABEL');
    read.resetCursor();read.next();var reset=read.getValueOf('LABEL');
    var ev=instance.createTableEvaluator('${items.id}');
    ev.setValueOf('${items.id}_ID','E');ev.setValueOf('${items.id}_LABEL','before');ev.setValueOf('${items.id}_QUANTITY',2);
    var checked=ev.insert(true),created=ev.insert(false);
    ev.addKeyValue('ID','E');ev.next();
    var field=ev.getFieldOf('${items.id}_LABEL');
    var old=field.getOldValue();field.setValue('after');field.setWarning('notice');
    var changed=field.isValueChanged(),warning=field.getWarning();
    field.setError(false);var cleared=field.getWarning();var updated=ev.update(false);
    instance.setVariant('held',{label:field.getValue()});
    session.setSystemVariant('MARK','changed');
    instance.returnMap.put('Projection',JSON.stringify({inserted:inserted,selected:selected,first:first,reset:reset,checked:checked,created:created,old:old,changed:changed,warning:warning,cleared:cleared,updated:updated,variant:instance.getVariant('held').label,system:session.getSystemVariantString('MARK')}));
    instance.returnMap.put('Tax',session.getTaxAmount('2028-04-01',999,'A'));
    instance.returnMap.put('Rate',session.getAnnualExchangeRate('EUR',2028,'TTB'));
    instance.returnMap.put('Code',session.getUserVariantDescription('STATUS','A'));
    instance.returnMap.put('Day',session.getOffsetDate('2028-02-28',1,0));
    instance.returnMap.put('Number',session.getNextNumber('PLAIN'));
    if(instance.parmMap.get('mode')==='failure') throw Error('O09 late failure after successful definition operations');
    if(instance.parmMap.get('mode')==='cancel') {
      instance.parmMap.put('ID','O');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${form.id}');
    } else instance.commit();
  `,
    ),
  ];
  document.tables.push(items);
  document.functions.push(root, form);
  document.menus = [{ id: prefix + '_Menu', name: 'Entry', functions: [root.id, form.id] }];
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: prefix,
          files: [
            {
              name: 'authored.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
        );
      })()
    : model.definition;
  return {
    definition,
    document: definition.documents[0]!,
    items: items.id,
    root: root.id,
    form: form.id,
    variants: variants.table.id,
    numbers: numbering.numbers.id,
    tax: model.tax.id,
    annual: model.annual.id,
    codes: model.codes.id,
  };
}
