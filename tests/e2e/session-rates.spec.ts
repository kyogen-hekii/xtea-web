import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { sessionRatesFixture } from '../fixtures/session-rates';
import { reloadSettled } from './support/settle';

test('Web-created control metadata survives apply/reload and drives guest rate, tax and code APIs', async ({
  page,
}) => {
  const model = sessionRatesFixture('ForeignLedger');
  const { project } = await (
    await page.request.post('/api/projects', {
      data: { name: '異なる為替台帳' },
    })
  ).json();
  const base = '/api/projects/' + project.id;
  const save = await page.request.put(base + '/application', {
    data: { revision: 0, definition: model.definition },
  });
  expect(save.ok(), await save.text()).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: model.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  const create = async (table: { id: string }, values: Record<string, string>) => {
    const response = await page.request.post(base + '/execute/' + table.id + '_edit/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await create(model.variants, {
    ENTRY: '1',
    IDVARIANT: 'SYSTEM_CURRENCY',
    TXTYPE: 'STRING',
    TXVALUE: 'JPY',
  });
  await create(model.variants, {
    ENTRY: '2',
    IDVARIANT: 'FIRST_MONTH',
    TXTYPE: 'NUMBER',
    TXVALUE: '4',
  });
  await create(model.annual, {
    ENTRY: '1',
    KBCURRENCY: 'EUR',
    DTNEND: '2028',
    VLRATEM: '1.125',
    VLRATEB: '1.5',
    VLRATES: '2.25',
  });
  await create(model.monthly, {
    ENTRY: '1',
    KBCURRENCY: 'EUR',
    DTNEND: '2028',
    DTMSEQ: '1',
    VLRATEM: '0',
    VLRATEB: '1.75',
    VLRATES: '3.125',
  });
  await create(model.tax, {
    ENTRY: '1',
    DTSTART: '2028-04-01',
    KBKAZEI: 'A',
    VLTAXRATE: '0.08',
  });
  await create(model.codes, {
    ENTRY: '1',
    IDUSERKUBUN: 'STATUS',
    KBUSERKUBUN: 'A',
    TXUSERKUBUN: ' New code ',
    SQLIST: '1',
  });
  model.document.scripts = [
    {
      id: 'rate-login',
      name: '',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: `
    session.setAttribute('Annual', session.getAnnualExchangeRate('EUR', 2028, 'TTS'));
    session.setAttribute('Monthly', session.getMonthlyExchangeRate('EUR', '2028-04-01', 'TTB'));
    session.setAttribute('Fallback', session.getMonthlyExchangeRate('EUR', 2028, 1, 'other'));
    session.setAttribute('Local', session.getAnnualExchangeRate('JPY', 2028, 'TTB'));
    session.setAttribute('Duty', session.getTaxAmount('2028/04/01', -999, 'A'));
    session.setAttribute('Label', session.getUserVariantDescription('STATUS', 'A'));
  `,
    },
  ];
  const updated = await page.request.put(base + '/application', {
    data: { revision: 1, definition: model.definition },
  });
  expect(updated.ok(), await updated.text()).toBe(true);
  const second = await page.request.post(base + '/application/apply', {
    data: { revision: 2, documentId: model.document.id },
  });
  expect(second.ok(), await second.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const state = await (await page.request.get(base + '/execute')).json();
  expect(state.session.attributes).toMatchObject({
    Annual: '2.25',
    Monthly: '1.75',
    Fallback: '1.125',
    Local: '1',
    Duty: '-79',
    Label: 'New code',
  });
  await reloadSettled(page);
  const reloaded = await (await page.request.get(base + '/execute')).json();
  expect(reloaded.session.attributes).toMatchObject(state.session.attributes);
  expect(reloaded.session.id).toBe(state.session.id);
  const saved = await (await page.request.get(base + '/application')).json();
  expect(saved.definition.documents[0].attributes.ExchangeRateAnnualTable).toBe(model.annual.id);
  expect(saved.definition.documents[0].attributes.ExchangeRateMonthlyTable).toBe(model.monthly.id);
});
