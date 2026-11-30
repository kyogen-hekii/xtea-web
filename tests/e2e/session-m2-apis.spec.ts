import { randomUUID } from 'node:crypto';
import { expect, test } from './support/runtime-test';
import { sessionCopyFixture } from '../fixtures/session-copy';
import { reloadSettled, startAndSettle } from './support/settle';

const script = (from: string, to: string) => `
  var count=session.copyTableRecords('${from}','${to}','MERGE',0,false);
  if(count!==1) throw Error('expected one row');
  var doc=session.createXmlDocument('result');
  var item=doc.createElementNS('urn:result','m:value');
  var json=session.createJsonObject("{answer=>{message:'copied',},}");
  item.setTextContent(session.getJsonObject(json,'answer').optString('message','missing'));
  var root=doc.getDocumentElement(), children=root.getChildNodes(), attrs=item.getAttributes();
  var attr=doc.createAttributeNS('urn:result','m:source');attr.setValue('copy');attrs.setNamedItemNS(attr);
  var opts=new java.util.HashMap();opts.put('value',attr.getValue());json.put('options',opts);
  if(attrs.getNamedItemNS('urn:result','source')!==attr || json.getJSONObject('options').getString('value')!=='copy') throw Error('Attr and Map');
  if(session.encodeByteArrayToBase64String('街'.getBytes('sjis'))!=='ilg=') throw Error('charset');
  var fragment=doc.createDocumentFragment(); fragment.appendChild(item);root.appendChild(fragment);
  if(fragment.hasChildNodes() || session.createJsonArray('[1,2]').join('/')!=='1/2') throw Error('guest collections');
  if(children.getLength()!==1 || children.item(0)!==item) throw Error('expected live children');
  var value=session.parseStringToGetXmlDocument(session.parseXmlDocumentToGetString(doc)).getElementsByTagNameNS('urn:result','value').item(0).getTextContent();
  var bytes=session.decodeBase64StringToByteArray(' _-A=');
  session.setAttribute('M2Result',[value, count, session.getFieldSize('${to}','LABEL'), session.encodeByteArrayToBase64String(bytes), session.getDigestedValue('abc','MD5'), session.getSystemProperty('file.encoding'), session.getRandomString(2,'X'), session.databaseName].join('|'));
  instance.commit();
`;

test('Editor saves a generic Session API script and Driver runs it through its existing route', async ({
  page,
}) => {
  const f = sessionCopyFixture('M2_CUSTOM');
  const demo = script(f.source.id, f.target.id);
  const created = await page.request.post('/api/projects', { data: { name: 'Session共通API' } });
  expect(created.ok(), await created.text()).toBe(true);
  const { project } = await created.json();
  const base = '/api/projects/' + project.id;
  const save = await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  expect(save.ok(), await save.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  const fn = page.getByRole('button', { name: new RegExp(f.run.id) });
  await fn.click();
  const panel = page.locator('.script-definition').first();
  await panel.locator('summary').click();
  await panel.getByRole('textbox', { name: 'スクリプト' }).fill(demo);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await reloadSettled(page);
  await fn.click();
  await panel.locator('summary').click();
  await expect(panel.getByRole('textbox', { name: 'スクリプト' })).toHaveValue(demo);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 2, documentId: f.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  const seed = await page.request.post(base + '/execute/' + f.input.id + '/records', {
    headers: { 'x-xtea-record-attempt': randomUUID() },
    data: { definitionRevision: 2, values: { ID: '17', CAT: 'A', LABEL: '搬送' } },
  });
  expect(seed.status(), await seed.text()).toBe(201);
  await page.goto('/#/projects/' + project.id + '/run');
  // Applying via the API does not refresh the already mounted project's revision.
  await reloadSettled(page);
  await fn.click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect
    .poll(
      async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes.M2Result,
    )
    .toBe('copied|1|30|/+A=|900150983cd24fb0d6963f7d28e17f72|UTF-8|XX|xtea://database/main');
});
