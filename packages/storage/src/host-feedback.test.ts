import { expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HostFeedbackJournal } from './host-feedback';
import { ProjectStore } from './index';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import * as mail from './host-mail';

test('feedback retains opaque owned entries until explicit ack; reads never consume or expose bytes', () => {
  const journal = new HostFeedbackJournal(() => 100);
  journal.add('p', 'client', { message: 'failure' });
  journal.add('p', 'client', { name: 'file.txt', bytes: Uint8Array.from([1, 2]) });
  const items = journal.list('p', 'client');
  expect(items).toHaveLength(2);
  expect(JSON.stringify(items)).not.toContain('bytes');
  expect(journal.list('p', 'other')).toEqual([]);
  expect(journal.list('other', 'client')).toEqual([]);
  expect(() => journal.file('p', 'other', items[1]!.id)).toThrow('見つかりません');
  expect(() => journal.acknowledge('other', 'client', items[0]!.id)).toThrow('見つかりません');
  const file = journal.file('p', 'client', items[1]!.id);
  file.bytes[0] = 9;
  expect(journal.file('p', 'client', items[1]!.id).bytes).toEqual(Uint8Array.from([1, 2]));
  expect(journal.list('p', 'client')).toEqual(items);
  journal.acknowledge('p', 'client', items[0]!.id);
  expect(journal.list('p', 'client')).toEqual([items[1]]);
});
test('expiry, exact session end and authentication cleanup never affect another identity', () => {
  let now = 0;
  const journal = new HostFeedbackJournal(() => now);
  journal.add('p', 'xtea-auth:alice:tab1', { message: 'one' });
  journal.add('p', 'xtea-auth:alice:tab2', { message: 'two' });
  journal.add('p', 'xtea-auth:bob:tab1', { message: 'bob' });
  journal.clearClient('p', 'xtea-auth:alice:tab1');
  expect(journal.list('p', 'xtea-auth:alice:tab1')).toEqual([]);
  expect(journal.list('p', 'xtea-auth:alice:tab2')).toHaveLength(1);
  journal.clearAuthentication('xtea-auth:alice:');
  expect(journal.list('p', 'xtea-auth:alice:tab2')).toEqual([]);
  expect(journal.list('p', 'xtea-auth:bob:tab1')).toHaveLength(1);
  now = 600000;
  expect(journal.list('p', 'xtea-auth:bob:tab1')).toEqual([]);
});
test('journal capacity is checked before starting a new standalone operation and shutdown clears all entries', () => {
  const journal = new HostFeedbackJournal();
  for (let index = 0; index < 1000; index++) journal.add('p', String(index), { message: 'notice' });
  expect(() => journal.assertAvailable('p', 'new')).toThrow('上限');
  expect(() => journal.assertAvailable('p', '0')).not.toThrow();
  journal.clear();
  expect(() => journal.assertAvailable('p', 'new')).not.toThrow();
  expect(journal.list('p', '0')).toEqual([]);
});

test('empty reservations expire, but renewed capacity remains available for the first retained diagnostic', () => {
  let now = 0;
  const journal = new HostFeedbackJournal(() => now);
  journal.assertAvailable('retained', 'client');
  for (let i = 0; i < 999; i++) journal.add('other', String(i), { message: 'full' });
  expect(() => journal.add('other', 'last', { message: 'full' })).toThrow('上限');
  journal.add('retained', 'client', { message: 'first failure' });
  expect(journal.list('retained', 'client')).toHaveLength(1);
  now = 600000;
  expect(journal.list('retained', 'client')).toEqual([]);
  expect(() => journal.assertAvailable('new', 'client')).not.toThrow();
});

test('a retained XF310 with no feedback reserves capacity against other namespaces before later BC program/mail effects', async () => {
  const root = mkdtempSync(join(tmpdir(), 's26-retained-capacity-'));
  const store = new ProjectStore(root);
  const definition = headerDetailFixture('RetainedCapacity');
  const doc = definition.documents[0]!;
  const fn = doc.functions.find((item) => item.type === 'XF310')!;
  doc.attributes.SmtpHost = '127.0.0.1';
  doc.attributes.SmtpPort = '12345';
  fn.details[0]!.scripts.push({
    id: 'host',
    name: 'host',
    event: 'BC',
    phase: 'AR()',
    attributes: {},
    text: `session.executeProgram('denied');session.sendMail('from@example.test','to@example.test','','retained failure','body');`,
  });
  const original = HostFeedbackJournal.prototype.assertAvailable;
  const journals = new Set<HostFeedbackJournal>();
  const reserve = vi
    .spyOn(HostFeedbackJournal.prototype, 'assertAvailable')
    .mockImplementation(function (this: HostFeedbackJournal, project, client) {
      journals.add(this);
      return original.call(this, project, client);
    });
  const smtp = vi.spyOn(mail, 'smtpSend').mockImplementation(() => {
    throw Error('fixture SMTP failure');
  });
  try {
    const id = store.create({ name: 'Retained capacity' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, doc.id);
    store.writeApplicationRecord(
      id,
      'RetainedCapacity_PROJECT_EDIT',
      'create',
      { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
      'retained',
    );
    store.hostAccess.write(
      id,
      0,
      { programs: [], destinations: ['smtp://127.0.0.1:12345'], folders: [] },
      'owner',
    );
    const snapshot = store.applicationAggregate(
      id,
      fn.id,
      { TENANT: '2026', CODE: 'A' },
      'retained',
    );
    expect(store.hostFeedback(id, 'retained')).toEqual([]);
    expect(journals.size).toBe(1);
    const journal = [...journals][0]!;
    // The connection already exists. Other projects/clients now fill every
    // remaining slot; its first diagnostic must still have a reserved home.
    for (let i = 0; i < 999; i++) journal.add('other-project', String(i), { message: 'full' });
    expect(() => journal.add('other-project', 'last', { message: 'full' })).toThrow('上限');
    expect(() =>
      store.previewAggregateRow(
        id,
        fn.id,
        {
          key: snapshot.header.key,
          revision: snapshot.revision,
          rowId: '11111111-1111-4111-8111-111111111111',
          version: 1,
          values: { SEQ: '1', LABEL: 'new' },
        },
        'retained',
      ),
    ).not.toThrow();
    expect(smtp).toHaveBeenCalledTimes(1);
    expect(store.hostFeedback(id, 'retained')).toEqual([
      expect.objectContaining({
        kind: 'message',
        message: expect.stringContaining('not allowlisted'),
      }),
      expect.objectContaining({
        kind: 'message',
        message: expect.stringContaining('retained failure'),
      }),
    ]);
    // Simulate loss/expiry of this empty reservation while the retained frame
    // stays open. Both preview and write reject capacity before entering rules.
    journal.clearClient(id, 'retained');
    journal.add('other-project', 'last', { message: 'full' });
    expect(() =>
      store.previewAggregateRow(
        id,
        fn.id,
        {
          key: snapshot.header.key,
          revision: snapshot.revision,
          rowId: '22222222-2222-4222-8222-222222222222',
          version: 1,
          values: { SEQ: '2', LABEL: 'blocked' },
        },
        'retained',
      ),
    ).toThrow('上限');
    expect(() =>
      store.writeApplicationAggregate(
        id,
        fn.id,
        {
          key: snapshot.header.key,
          revision: snapshot.revision,
          definitionRevision: 1,
          header: {},
          rows: [],
        },
        'retained',
        true,
      ),
    ).toThrow('上限');
    expect(smtp).toHaveBeenCalledTimes(1);
  } finally {
    reserve.mockRestore();
    smtp.mockRestore();
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('bounded queue preserves existing deliveries and reserves an overflow notice instead of throwing a mail diagnostic', () => {
  const journal = new HostFeedbackJournal();
  for (let i = 0; i < 20; i++) journal.add('p', 'client', { message: String(i) });
  expect(() => journal.add('p', 'client', { url: 'https://example.test' })).toThrow('上限');
  expect(() => journal.add('p', 'client', { message: 'mail failure' })).not.toThrow();
  expect(journal.list('p', 'client')).toHaveLength(21);
  expect(journal.list('p', 'client').at(-1)).toMatchObject({
    kind: 'message',
    message: expect.stringContaining('上限'),
  });
});
