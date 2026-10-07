import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from './index';
import { headerExecutionFixture } from '../../../tests/fixtures/header-execution';
import type { HeaderDialog } from '@xtea/model';

test('forged disabled buttons/tabs are rejected before changes; fresh invocation resets controls', async () => {
  const f = headerExecutionFixture('KeyboardStorage');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-keyboard-')));
  const id = store.create({ name: 'Keyboard controls' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.edit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  const start = (parameters: Record<string, string> = {}) =>
    store.startExecution(
      id,
      f.header.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { TENANT: '2026', CODE: 'A', ...parameters },
      },
      'owner',
    );
  const first = await start({ DISABLED_TAB_LIST: '1', DISABLED_BUTTON_LIST: '2,3' });
  expect(first.status, first.error).toBe('waiting');
  const dialog = first.pending!.dialog as HeaderDialog;
  expect(dialog.tabs[1]!.enabled).toBe(false);
  for (const source of ['0', '1']) {
    expect(dialog.buttons.find((button) => button.id === source)?.enabled).toBe(false);
    expect(() =>
      store.replyExecution(
        id,
        first.id,
        {
          stepId: first.pending!.stepId,
          cancel: false,
          action: 'headerButton',
          source,
          values: {},
        },
        'owner',
      ),
    ).toThrow();
  }
  expect(() =>
    store.replyExecution(
      id,
      first.id,
      {
        stepId: first.pending!.stepId,
        cancel: false,
        action: 'headerTab',
        source: f.header.details[1]!.id,
        values: {},
      },
      'owner',
    ),
  ).toThrow();
  expect(store.executionState(id, first.id, 'owner').pending!.stepId).toBe(first.pending!.stepId);
  await store.replyExecution(
    id,
    first.id,
    { stepId: first.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
  const second = await start();
  expect((second.pending!.dialog as HeaderDialog).tabs.every((tab) => tab.enabled)).toBe(true);
  expect((second.pending!.dialog as HeaderDialog).buttons.every((button) => button.enabled)).toBe(
    true,
  );
  await store.replyExecution(
    id,
    second.id,
    { stepId: second.pending!.stepId, cancel: true, values: {} },
    'owner',
  );
});
