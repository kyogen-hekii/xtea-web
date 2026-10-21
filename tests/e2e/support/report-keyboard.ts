import { newFunction, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailReportFixture } from '../../fixtures/header-detail-report';
import { legacyHeaderDetailXml } from '../../fixtures/header-detail-report-legacy';
import { reportRule } from '../../fixtures/report-pdf';

/** Browser-only control probes. XF390 owns no native buttons or tabs. */
export function reportKeyboardFixture(form: 'web' | 'modern' | 'legacy') {
  const f = headerDetailReportFixture('KeyboardReport' + form, false, 1);
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    `instance.callFunction('${f.report.id}')`,
    'instance.commit()',
  );
  f.edit.name = 'Report caller';
  f.edit.buttons = [
    { caption: 'Edit caller', action: 'EDIT', number: '2', position: 0 },
    { caption: 'Old report', action: `CALL(${f.report.id})`, number: '3', position: 4 },
    { caption: 'Launch report', action: `CALL(${f.report.id})`, number: '6', position: 4 },
    { caption: 'Restricted report', action: `CALL(${f.report.id})`, number: '8', position: 1 },
    { caption: 'Close caller', action: 'EXIT', number: '10', position: 6 },
  ];
  const child = newFunction('ReportKeyboardChild', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    reportRule(
      'wait',
      'execute',
      '',
      `var d=session.getOptionDialog();d.addOption('Continue child');d.addOption('Other choice');
       instance.returnMap.put('DECLINED',d.request('Report child gate')===-1);`,
    ),
  ];
  f.report.scripts = [
    reportRule(
      'header-wait',
      'AR',
      'AR()',
      `var d=session.getOptionDialog();d.addOption('Continue header');
       if(d.request('Report header gate')===-1) instance.cancelWithMessage('');
       else { instance.callFunction('${child.id}');
         if(instance.returnMap.get('DECLINED')) instance.cancelWithMessage(''); }`,
    ),
  ];
  f.first.scripts = [
    reportRule(
      'detail-wait',
      'AR',
      'AR()',
      `var d=session.getOptionDialog();d.addOption('Finish report');d.request('Report detail gate');`,
    ),
  ];
  const retained = newFunction('ReportKeyboardRoot', f.table, 'XF000');
  retained.table = '';
  retained.scripts = [reportRule('call', 'execute', '', `instance.callFunction('${f.edit.id}');`)];
  f.document.functions.push(child, retained);
  let definition: ApplicationDefinition = f.definition;
  if (form !== 'web') {
    const xml =
      form === 'legacy' ? legacyHeaderDetailXml(f.document) : exportRuntimeFunctionsXml(f.document);
    const { bundle, sources } = importLegacyFiles({
      name: 'Report keyboard',
      files: [{ name: 'keyboard.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
    if (form === 'legacy') {
      // The old single-detail shape shares root Script children between both
      // readers. After import, author independent keyboard probes through the
      // common canonical model; do not claim native per-owner script encoding.
      const report = definition.documents[0]!.functions.find((fn) => fn.id === f.report.id)!;
      report.scripts = structuredClone(f.report.scripts);
      report.details[0]!.scripts = structuredClone(f.first.scripts);
    }
  }
  return { ...f, definition, retained };
}
