import { executionFixture } from './execution';

/** Content only: authored/imported definitions consume the same public API. */
export function inputChooserFixture(folder: string, prefix = 'ChooserDefinition') {
  const f = executionFixture(prefix);
  f.root.name = 'ホストパス入力';
  f.root.scripts[0]!.text = `
    var d=session.getInputDialog();
    var file=d.addField('File','ALPHA',0,'file'); file.setSize(1000); file.setValue('unchanged');
    file.setFileChooser('Choose file','txt;csv',${JSON.stringify(folder)});
    file.setPrompter('${f.child.id}','file','IN','OUT','file');
    var dir=d.addField('Folder','ALPHA',0,'folder'); dir.setSize(1000); dir.setDirectoryChooser('Choose folder','');
    var locked=d.addField('Locked','ALPHA'); locked.setFileChooser('Locked','txt'); locked.setEditable(false);
    var hidden=d.addField('Hidden','ALPHA',-1); hidden.setDirectoryChooser('Hidden');
    var first=d.request('Host input');
    instance.returnMap.put('FIRST',first);
    if(first===0) instance.returnMap.put('SECOND',d.request('Host input again'));
    instance.returnMap.put('FILE',file.getValue()); instance.returnMap.put('FOLDER',dir.getValue());
    instance.returnMap.put('RETURN_MESSAGE','Host selection complete');
  `;
  f.child.scripts[0]!.text = `
    var d=session.getInputDialog(); var file=d.addField('Nested file','ALPHA'); file.setSize(1000);
    file.setValue(instance.parmMap.get('IN')); file.setFileChooser('Nested chooser','txt;csv',${JSON.stringify(folder)});
    if(d.request('Nested host input')===0) instance.returnMap.put('OUT',file.getValue());
    else instance.returnMap.put('RETURN_CODE','99');
  `;
  const escape = (text: string) =>
    text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const xml = `<System Name="Imported chooser"><Function ID="${f.root.id}" Name="${f.root.name}" Type="XF000" Script="${escape(f.root.scripts[0]!.text)}"/><Function ID="${f.child.id}" Name="Nested chooser" Type="XF000" Script="${escape(f.child.scripts[0]!.text)}"/><Menu ID="MAIN" Name="Main"><Option FunctionID="${f.root.id}"/></Menu></System>`;
  return { ...f, xml };
}
