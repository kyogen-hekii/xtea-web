import { workbookZip } from '../../packages/storage/src/excel-workbook';

export function sessionExcelFixture(groups?: 'valid' | 'orphan') {
  const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const prefix = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const rows = groups
    ? `<row r="1"><c r="A1"><f t="shared" si="1" ref="A1:A2">C1+2</f><v>3</v></c><c r="B1"><f t="array" ref="B1:B2">C1:C2+1</f><v>2</v></c><c r="C1"><v>1</v></c></row><row r="2"><c r="A2"><f t="shared" si="${groups === 'orphan' ? '2' : '1'}"/><v>4</v></c><c r="B2"><v>3</v></c><c r="C2"><v>2</v></c></row>`
    : '<row r="1"><c r="A1"><f>SUM(A2,2)</f><v>3</v></c><c r="B1" t="e"><v>#DIV/0!</v></c><c r="C1" t="s"><v>0</v></c><c r="D1" s="1"><v>45351.75</v></c><c r="E1" s="2"><v>0.5</v></c></row><row r="2"><c r="A2"><v>1</v></c><c r="C2" t="s"><v>0</v></c></row>';
  return workbookZip({
    '[Content_Types].xml': `<Types xmlns="${types}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${prefix}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${prefix}worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${prefix}styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${prefix}sharedStrings+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${spreadsheet}" xmlns:r="${rel}"><sheets><sheet name="Results" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="${spreadsheet}"><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="22"/><xf numFmtId="18"/></cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `<sst xmlns="${spreadsheet}" count="2" uniqueCount="1"><si><r><rPr><b/></rPr><t>AB</t></r><r><rPr><i/></rPr><t>CD</t></r></si></sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${spreadsheet}"><sheetData>${rows}</sheetData></worksheet>`,
  });
}
