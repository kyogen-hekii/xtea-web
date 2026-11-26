import { expect, test } from 'vitest';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  newDetail,
  restoreExecutionResult,
  type ExecutionState,
} from '@xtea/model';
import {
  runtimeExecutionPagePresentation,
  runtimeExecutionPresentation,
  runtimeAggregateAdditionPresentation,
} from './runtime-execution-presentation';

// The single-character secrets deliberately collide with IDs, keys, business
// values, field sources, protocol attributes, names and output handles.
const secrets = ['a', '1'];
const document = newDocument('runtime', 'a1', 'ZZZ');
const baseField = {
  key: 'a1',
  parmID: 'a',
  caption: 'ZZZ',
  type: 'KANJI',
  area: 0,
  editable: true,
  size: 1,
  decimal: 0,
  value: { a: '1', SALT: 'a', DIGEST: '1' },
  comment: 'ZZZ',
  prompt: { functionId: 'a1', sendFrom: 'a', sendTo: '1', receiveFrom: 'a1', receiveTo: 'a.1' },
  items: [{ label: 'ZZZ', value: 'a1' }],
  itemIndex: 0,
  promptDiagnostic: 'ZZZ',
};
const common = { title: 'ZZZ', message: 'ZZZ', options: ['ZZZ'], fields: [baseField] };
const values = { a: '1', 'a.1': 'a', SALT: '1', DIGEST: 'a', PASSWORD: 'a1', TXPASSWORD: '1' };
const choice = { a: { kind: 'values' as const, items: [{ value: 'a1', label: 'ZZZ' }] } };
const stateField = {
  color: 'a1',
  enabled: true,
  editable: true,
  error: 'ZZZ',
  warning: 'ZZZ',
  invalid: false,
  valueList: ['a', '1'],
};
const row = {
  key: values,
  revision: 'a1',
  values,
  displayValues: values,
  replyValues: values,
  replyReadNulls: ['a.1'],
  selectionKeys: values,
  fieldChoices: choice,
  fieldStates: { a: stateField },
};
const selection = { key: values, revision: 'a1' };
const list = { a: [{ label: 'ZZZ', key: values }] };
const page = {
  records: [row],
  total: 1,
  offset: 0,
  limit: 1,
  filterDefaults: values,
  fieldChoices: choice,
  filterPromptLists: {
    '1': {
      mode: 'optional' as const,
      source: 'values' as const,
      items: [{ value: 'a', label: 'ZZZ' }],
    },
  },
  readCount: 1,
  hasMore: false,
};
test('standalone retained pages use the same explicit schema and source-aware credential refusal', () => {
  const candidate = structuredClone(page);
  Reflect.set(candidate, 'unknownPageAttribute', 'PRIVATE');
  Reflect.set(candidate.records[0]!, 'unknownRowAttribute', 'PRIVATE');
  const projected = runtimeExecutionPagePresentation(candidate, document, undefined, secrets);
  expect(projected.records[0]!.values).toEqual(values);
  expect(JSON.stringify(projected)).not.toContain('PRIVATE');
  const configured = structuredClone(document);
  configured.attributes.UserTable = 'Users';
  expect(() => runtimeExecutionPagePresentation(candidate, configured, 'Users', secrets)).toThrow();
});

test('RV-S12-1103A-02 reflected detail offers/previews use the same record schema and credential boundary', () => {
  const doc = newDocument('runtime', 'REFLECT', 'Reflected offers');
  const header = newTable('HEADER', 'Header');
  header.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  header.keys = [{ type: 'PK', fields: ['ID'] }];
  const users = newTable('USERS', 'Users');
  users.fields = ['ID', 'TXNAME', 'TXPASSWORD'].map((id) => newField(id, id));
  users.keys = [{ type: 'PK', fields: ['ID'] }];
  const fn = newFunction('EDIT', header, 'XF310');
  fn.details = [newDetail('rows', header, users)];
  doc.tables = [header, users];
  doc.functions = [fn];
  doc.attributes.UserTable = users.id;
  const offered = {
    key: { ID: '1' },
    revision: 'version',
    values: { 'USERS.ID': '1', 'USERS.TXNAME': 'name' },
    internal: 'PRIVATE',
  };
  const projected = runtimeAggregateAdditionPresentation(
    { detailOffers: [offered], previews: { staged: offered } },
    doc,
    fn,
  );
  expect(projected.detailOffers![0]!.values['USERS.TXNAME']).toBe('name');
  expect(projected.previews!.staged!.values['USERS.TXNAME']).toBe('name');
  expect(JSON.stringify(projected)).not.toContain('PRIVATE');
  const secret = { ...offered, values: { ...offered.values, 'USERS.TXPASSWORD': 'must refuse' } };
  expect(() => runtimeAggregateAdditionPresentation({ detailOffers: [secret] }, doc, fn)).toThrow();
  expect(() =>
    runtimeAggregateAdditionPresentation({ previews: { staged: secret } }, doc, fn),
  ).toThrow();
});

const query = {
  search: 'a1',
  offset: 1,
  sort: 'a.1',
  direction: 'asc',
  reverseOrder: 'true',
  filters: '{"a":"1"}',
  parameters: '{"a":"1"}',
  more: 'false',
  refresh: 'a1',
  remember: true,
};
const button = {
  id: 'a1',
  caption: 'ZZZ',
  action: 'a1',
  number: '1',
  enabled: true,
  reason: 'ZZZ',
};
const controls = {
  a: {
    invalid: false,
    editable: true,
    selectable: true,
    enabled: true,
    visible: true,
    warning: 'ZZZ',
    error: 'ZZZ',
    color: 'a1',
  },
};
const write = {
  offerRevision: 'a1',
  definitionRevision: 1,
  key: values,
  revision: 'a1',
  header: values,
  headerBinaryInputs: ['a.1'],
  rows: [
    {
      operation: 'update',
      values,
      key: values,
      revision: 'a1',
      rowId: 'a1',
      binaryInputs: ['a.1'],
    },
  ],
};
const metadata = {
  filterDefaults: values,
  fieldChoices: choice,
  filterPromptLists: page.filterPromptLists,
  diagnostic: 'ZZZ',
};
const dialogs: Record<string, unknown>[] = [
  { kind: 'input', ...common, width: 1, messageHeight: 1 },
  { kind: 'option', ...common, width: 1 },
  { kind: 'checklist', ...common, width: 1, rows: [{ key: 'a1', label: 'ZZZ', selected: true }] },
  {
    kind: 'workspaceFile',
    ...common,
    directory: 'a1',
    extensions: ['a1'],
    initial: 'a1',
    files: [{ path: 'a1', size: 1, sha256: 'a1' }],
  },
  { kind: 'timerConsole', ...common, executed: true },
  {
    kind: 'selection',
    functionId: 'a1',
    referenceId: 'a1',
    rowMode: 'detail',
    multiple: false,
    allowNull: true,
    buttons: [button],
    actionError: 'ZZZ',
    selected: [selection],
    page,
    lastQuery: query,
    filterDraft: values,
    metadata,
    ...common,
    parameters: values,
  },
  {
    kind: 'record',
    functionId: 'a1',
    ...common,
    messageKind: 'success',
    mode: 'EDIT',
    values,
    controls,
    choices: choice,
    actions: ['save'],
    buttons: [button],
    buttonsWritable: true,
    tabs: [{ id: 'a1', caption: 'ZZZ', enabled: true }],
    tab: 'a1',
    recordLists: list,
    captions: { a: 'ZZZ' },
  },
  { kind: 'headerRead', functionId: 'a1', tab: 'a1', ...common, page, nextRow: 1, countUnit: 1 },
  {
    kind: 'header',
    functionId: 'a1',
    ...common,
    header: row,
    tabs: [{ id: 'a1', name: 'ZZZ', enabled: true }],
    tab: 'a1',
    rowMode: 'return',
    checkedKeys: ['a1'],
    query,
    page,
    buttons: [button],
  },
  {
    kind: 'batch',
    functionId: 'a1',
    stage: 'edit',
    ...common,
    parameters: values,
    filters: values,
    query,
    sort: { source: 'a.1', direction: 'asc' },
    page,
    selected: [selection],
    rows: [row],
    editOffset: 1,
    editable: [{ a: true }],
    lists: [list],
    choices: choice,
    metadata,
    buttons: [button],
    dependencies: ['a1'],
    batch: {
      values,
      editable: { a: true },
      captions: { a: 'ZZZ' },
      fieldStates: { a: stateField },
      lists: list,
      followUp: { caption: 'ZZZ', selected: true },
      choices: choice,
    },
  },
  {
    kind: 'aggregate',
    functionId: 'a1',
    ...common,
    snapshot: {
      offerRevision: 'a1',
      previews: { a: row },
      previewVersions: { a: 1 },
      rowAddition: {
        draft: { header: values, rows: write.rows },
        offerId: 'a1',
        candidates: [row],
        page,
        added: [{ rowId: 'a1', version: 1, values, offer: row }],
        headerOffer: row,
        detailOffers: [row],
        previews: { a: row },
      },
      header: row,
      detailId: 'a1',
      rows: [row],
      revision: 'a1',
      definitionRevision: 1,
    },
    operations: { save: true, check: true, add: true, remove: true, delete: false },
    buttons: [button],
    input: write,
    previews: { a: row },
    previewIntent: { rowId: 'a1', version: 1 },
    choices: { revision: 1, header: choice, details: { a: choice } },
  },
];
function state(dialog: unknown): ExecutionState {
  return {
    aggregateOwner: { functionId: 'a1', key: values },
    aggregateKey: values,
    id: 'a1',
    functionId: 'a1',
    status: 'waiting',
    sequence: 1,
    commits: 1,
    logs: ['ZZZ'],
    console: {
      title: 'ZZZ',
      mode: 'schedule',
      timeZone: 'a1',
      schedule: {
        time: 'a1',
        repeat: true,
        runNow: false,
        runOnOffDays: true,
        armed: true,
        generation: 1,
        target: 1,
        serverNow: 1,
      },
      lines: ['ZZZ'],
      omitted: 1,
      processOmitted: 1,
      executed: true,
    },
    suspendedTimers: [{ title: 'ZZZ', generation: 1 }],
    error: 'ZZZ',
    result: {
      a: '1',
      SALT: 'a',
      DIGEST: '1',
      PASSWORD: 'a1',
      TXPASSWORD: '1',
      nested: { SALT: '1', verifier: 'a' },
    },
    outputs: [
      {
        id: 'a1',
        name: 'a1.pdf',
        mime: 'application/pdf',
        size: 1,
        reportFunction: { id: 'a1', name: 'ZZZ' },
        warnings: ['PDF画像を省略: "missing.png" — プロジェクトにファイルがありません'],
      },
    ],
    pending: { stepId: 'a1', dialog: dialog as NonNullable<ExecutionState['pending']>['dialog'] },
  };
}

for (const dialog of dialogs) {
  test(`explicit ${dialog.kind} dialog and envelope project exactly, dropping unknown structural properties`, () => {
    const expected = state(dialog);
    const dirty = structuredClone(expected);
    Object.assign(dirty, { futurePrivateRuntime: 'private-engine-state' });
    Object.assign(dirty.pending!, { futurePrivateRuntime: 'private-engine-state' });
    Object.assign(dirty.pending!.dialog, { futurePrivateRuntime: 'private-engine-state' });
    Object.assign(dirty.pending!.dialog.fields[0]!, {
      futurePrivateRuntime: 'private-engine-state',
    });
    Object.assign(dirty.pending!.dialog.fields[0]!.prompt!, {
      futurePrivateRuntime: 'private-engine-state',
    });
    Object.assign(dirty.pending!.dialog.fields[0]!.items[0]!, {
      futurePrivateRuntime: 'private-engine-state',
    });
    Object.assign(dirty.outputs![0]!, { futurePrivateRuntime: 'private-engine-state' });
    Object.assign(dirty.outputs![0]!.reportFunction!, {
      futurePrivateRuntime: 'private-engine-state',
    });
    Object.assign(dirty.console!, { futurePrivateRuntime: 'private-engine-state' });
    Object.assign(dirty.console!.schedule!, { futurePrivateRuntime: 'private-engine-state' });
    const projected = runtimeExecutionPresentation(dirty, document, secrets);
    expect(projected).toEqual(expected);
    expect(JSON.stringify(projected)).not.toContain('private-engine-state');
    expect(projected.result).toEqual(expected.result); // generic JSON retains its business keys
    expect(projected.pending!.stepId).toBe('a1');
    expect(projected.outputs).toEqual(expected.outputs);
    expect((dirty as unknown as Record<string, unknown>).futurePrivateRuntime).toBe(
      'private-engine-state',
    );
  });
}

test('nested structural objects are allowlisted but arbitrary JSON business maps are not recursively filtered', () => {
  const original = state(dialogs.find((dialog) => dialog.kind === 'aggregate'));
  const dirty = structuredClone(original);
  const aggregate = dirty.pending!.dialog;
  if (aggregate.kind !== 'aggregate') throw new Error('fixture');
  Object.assign(aggregate.snapshot, { script: 'hidden-snapshot' });
  Object.assign(aggregate.snapshot.header, { definition: 'hidden-record' });
  Object.assign(aggregate.snapshot.header.fieldStates!.a!, { vm: 'hidden-field-state' });
  Object.assign(aggregate.snapshot.rowAddition!, { internal: 'hidden-addition' });
  Object.assign(aggregate.input!.rows[0]!, { secretMetadata: 'hidden-row' });
  Object.assign(aggregate.buttons![0]!, { sourceScript: 'hidden-button' });
  const projected = runtimeExecutionPresentation(dirty, document, secrets);
  expect(projected).toEqual(original);
  expect(JSON.stringify(projected)).not.toMatch(
    /hidden-(snapshot|record|field-state|addition|row|button)/,
  );
});

test('selection pages and nested child snapshots strip unknown protocol metadata without touching business maps', () => {
  const original = state(dialogs.find((dialog) => dialog.kind === 'selection'));
  const dirty = structuredClone(original);
  const selectionDialog = dirty.pending!.dialog;
  if (selectionDialog.kind !== 'selection') throw new Error('fixture');
  Object.assign(selectionDialog.page!, { engine: 'hidden-page' });
  Object.assign(selectionDialog.page!.records[0]!, { engine: 'hidden-record' });
  Object.assign(selectionDialog.lastQuery!, { engine: 'hidden-query' });
  Object.assign(selectionDialog.metadata!, { engine: 'hidden-metadata' });
  Object.assign(selectionDialog.metadata!.filterPromptLists!['1']!, {
    engine: 'hidden-prompt-list',
  });
  Object.assign(selectionDialog.metadata!.filterPromptLists!['1']!.items[0]!, {
    engine: 'hidden-choice',
  });
  expect(runtimeExecutionPresentation(dirty, document, secrets)).toEqual(original);

  const aggregate = state(dialogs.find((dialog) => dialog.kind === 'aggregate'));
  if (aggregate.pending!.dialog.kind !== 'aggregate') throw new Error('fixture');
  const child = state(dialogs.find((dialog) => dialog.kind === 'input'));
  aggregate.pending!.dialog.snapshot.rowAddition!.child = child;
  const noisy = structuredClone(aggregate);
  if (noisy.pending!.dialog.kind !== 'aggregate') throw new Error('fixture');
  Object.assign(noisy.pending!.dialog.snapshot.rowAddition!.child!, { engine: 'hidden-child' });
  expect(runtimeExecutionPresentation(noisy, document, secrets)).toEqual(aggregate);
});

test('runtime selection response preserves the workspace continuation policy and rejects invalid values', () => {
  const selectionDialog = structuredClone(dialogs.find((dialog) => dialog.kind === 'selection'));
  const input = state(selectionDialog);
  if (input.pending!.dialog.kind !== 'selection') throw new Error('fixture');
  input.pending!.dialog.continuationUsesSubmittedFilters = true;
  const projected = JSON.parse(
    JSON.stringify(runtimeExecutionPresentation(input, document, secrets)),
  );
  expect(projected.pending.dialog.continuationUsesSubmittedFilters).toBe(true);

  const legacy = JSON.parse(
    JSON.stringify(
      runtimeExecutionPresentation(
        state(structuredClone(dialogs.find((dialog) => dialog.kind === 'selection'))),
        document,
        secrets,
      ),
    ),
  );
  expect(legacy.pending.dialog).not.toHaveProperty('continuationUsesSubmittedFilters');

  const invalid = structuredClone(input);
  if (invalid.pending!.dialog.kind !== 'selection') throw new Error('fixture');
  Reflect.set(invalid.pending!.dialog, 'continuationUsesSubmittedFilters', 'true');
  expect(() => runtimeExecutionPresentation(invalid, document, secrets)).toThrow(
    '実行状態を安全に表示できません',
  );
});

test('runtime aggregate offers preserve the post-DELETE-veto flag without adding it to ordinary offers', () => {
  const input = state(dialogs.find((dialog) => dialog.kind === 'aggregate'));
  const dialog = input.pending!.dialog;
  if (dialog.kind !== 'aggregate') throw new Error('fixture');
  expect(runtimeExecutionPresentation(input, document).pending!.dialog).not.toHaveProperty(
    'closingAfterDeleteVeto',
  );
  dialog.closingAfterDeleteVeto = true;
  expect(runtimeExecutionPresentation(input, document).pending!.dialog).toEqual(dialog);
});

test('PASSWORD input values and list defaults are not echoed, while only designated display text is redacted', () => {
  const input = state({
    kind: 'input',
    ...common,
    title: 'hello configured-secret',
    fields: [
      {
        ...baseField,
        type: 'PASSWORD',
        value: 'password-default',
        items: [{ label: 'password-default', value: 'password-default' }],
      },
      { ...baseField, key: 'PASSWORD', value: { PASSWORD: 'ordinary', SALT: 'business' } },
    ],
  });
  input.logs = ['configured-secret in log'];
  input.outputs![0]!.reportFunction = { id: 'a1', name: 'Report configured-secret' };
  const projected = runtimeExecutionPresentation(input, document, ['configured-secret']);
  expect(projected.outputs![0]!.reportFunction).toEqual({ id: 'a1', name: 'Report [redacted]' });
  expect(projected.logs).toEqual(['[redacted] in log']);
  expect(projected.pending!.dialog.title).toBe('hello [redacted]');
  expect(projected.pending!.dialog.fields[0]).toMatchObject({
    key: 'a1',
    type: 'PASSWORD',
    value: '',
    items: [],
    itemIndex: -1,
  });
  expect(projected.pending!.dialog.fields[1]!.value).toEqual({
    PASSWORD: 'ordinary',
    SALT: 'business',
  });
  expect(JSON.stringify(projected)).not.toContain('password-default');
});

test.each([
  ['read configured-secret failed', 'read [redacted] failed'],
  ['Parent: read configured-secret failed', 'Parent: read [redacted] failed'],
  ['Copied: read configured-secret failed', 'Copied: read [redacted] failed'],
  ['Independent business message', 'Independent business message'],
  ['', ''],
])('RV-FIX-1106C-04 reserved RETURN_MESSAGE uses safe display text: %s', (message, safe) => {
  const input = state(dialogs.find((dialog) => dialog.kind === 'input'));
  input.status = 'completed';
  delete input.pending;
  input.error = 'error configured-secret';
  input.result = {
    RETURN_CODE: '99',
    RETURN_MESSAGE: message,
    ordinary: 'configured-secret',
    ERROR_MESSAGE: 'configured-secret', // not a reserved/displayed result field
    error: 'configured-secret',
    nested: { RETURN_MESSAGE: 'configured-secret', error: 'configured-secret' },
  };
  const projected = runtimeExecutionPresentation(input, document, ['configured-secret']);
  expect(projected.result).toEqual({ ...input.result, RETURN_MESSAGE: safe });
  expect(projected.error).toBe('error [redacted]');
  expect(input.result.RETURN_MESSAGE).toBe(message); // no mutation
});

test('reserved message follows listChildMessage Long/scalar rendering, preserving unmatched data types', () => {
  const input = state(dialogs.find((dialog) => dialog.kind === 'input'));
  const long = { $xteaLong: '9223372036854775807' };
  input.result = { RETURN_MESSAGE: long, business: long };
  expect(runtimeExecutionPresentation(input, document, ['no-match']).result).toEqual(input.result);
  expect(runtimeExecutionPresentation(input, document, ['337']).result).toEqual({
    RETURN_MESSAGE: '922[redacted]2036854775807',
    business: long,
  });
  input.result = { RETURN_MESSAGE: 1, business: 1 };
  expect(runtimeExecutionPresentation(input, document, ['no-match']).result).toEqual(input.result);
  expect(runtimeExecutionPresentation(input, document, ['1']).result).toEqual({
    RETURN_MESSAGE: '[redacted]',
    business: 1,
  });
  for (const result of [{ ordinary: 'configured-secret' }, { RETURN_MESSAGE: null }]) {
    input.result = result;
    expect(runtimeExecutionPresentation(input, document, ['configured-secret']).result).toEqual(
      result,
    );
  }
});

test('embedded aggregate child result uses the same reserved message and error display paths', () => {
  const parent = state(dialogs.find((dialog) => dialog.kind === 'aggregate'));
  if (parent.pending!.dialog.kind !== 'aggregate') throw Error('fixture');
  const child = state(dialogs.find((dialog) => dialog.kind === 'input'));
  child.status = 'completed';
  delete child.pending;
  child.error = 'child error configured-secret';
  child.result = {
    RETURN_MESSAGE: 'Child: configured-secret',
    business: { RETURN_MESSAGE: 'configured-secret', ERROR_MESSAGE: 'configured-secret' },
  };
  parent.pending!.dialog.snapshot.rowAddition!.child = child;
  const projected = runtimeExecutionPresentation(parent, document, ['configured-secret']);
  if (projected.pending!.dialog.kind !== 'aggregate') throw Error('fixture');
  const safe = projected.pending!.dialog.snapshot.rowAddition!.child!;
  expect(safe.error).toBe('child error [redacted]');
  expect(safe.result).toEqual({ ...child.result, RETURN_MESSAGE: 'Child: [redacted]' });
  expect(child.result.RETURN_MESSAGE).toBe('Child: configured-secret');
});

test('credential sources fail closed without dropping business SALT/DIGEST/PASSWORD or colliding aliases', () => {
  const doc = newDocument('runtime', 'D', 'D');
  doc.attributes.UserTable = 'USERS';
  const business = newTable('BIZ', 'BIZ');
  business.fields = ['ID', 'SALT', 'DIGEST', 'PASSWORD', 'TXPASSWORD'].map((id) =>
    newField(id, id),
  );
  const users = newTable('USERS', 'USERS');
  users.fields = ['ID', 'TXPASSWORD'].map((id) => newField(id, id));
  business.references = [
    {
      id: 'owner-ref',
      target: 'USERS',
      alias: 'owner',
      fields: ['ID'],
      targetFields: ['ID'],
      displayFields: ['ID'],
      enforce: false,
      attributes: {},
    },
    {
      id: 'users-ref',
      target: 'USERS',
      alias: 'USERS',
      fields: ['ID'],
      targetFields: ['ID'],
      displayFields: ['ID'],
      enforce: false,
      attributes: {},
    },
  ];
  const fn = newFunction('OPEN', business, 'XF200');
  const userFn = newFunction('OPEN_USERS', users, 'XF200');
  doc.tables = [business, users];
  doc.functions = [fn, userFn];
  const businessValues = {
    SALT: 'salt-business',
    DIGEST: 'digest-business',
    PASSWORD: 'password-business',
    TXPASSWORD: 'other-business',
    'BIZ.TXPASSWORD': 'qualified-business',
  };
  const input = state({
    kind: 'record',
    functionId: 'OPEN',
    ...common,
    messageKind: 'success',
    mode: 'EDIT',
    values: businessValues,
    controls: {},
    choices: {},
    actions: [],
    buttons: [],
  });
  input.functionId = 'OPEN';
  delete input.aggregateOwner;
  delete input.aggregateKey;
  const projected = runtimeExecutionPresentation(input, doc);
  const recordDialog = projected.pending!.dialog;
  if (recordDialog.kind !== 'record') throw new Error('fixture');
  expect(recordDialog.values).toEqual(businessValues);
  expect(projected.result).toEqual(input.result); // opaque ScriptParameters have no table provenance
  const credentialState = structuredClone(input);
  if (credentialState.pending!.dialog.kind !== 'record') throw new Error('fixture');
  credentialState.pending!.dialog.values['owner.TXPASSWORD'] = 'legacy-credential';
  expect(() => runtimeExecutionPresentation(credentialState, doc)).toThrow(
    '実行状態を安全に表示できません',
  );
  expect(credentialState.pending!.dialog.values['owner.TXPASSWORD']).toBe('legacy-credential');
  const userState = structuredClone(input);
  userState.functionId = 'OPEN_USERS';
  if (userState.pending!.dialog.kind !== 'record') throw new Error('fixture');
  userState.pending!.dialog.functionId = 'OPEN_USERS';
  userState.pending!.dialog.values = { TXPASSWORD: 'legacy-credential', SALT: 'business' };
  expect(() => runtimeExecutionPresentation(userState, doc)).toThrow(
    '実行状態を安全に表示できません',
  );
  business.references[1]!.target = 'BIZ'; // An alias called USERS is not necessarily the UserTable.
  if (input.pending!.dialog.kind !== 'record') throw new Error('fixture');
  input.pending!.dialog.values['USERS.TXPASSWORD'] = 'qualified-other-business';
  const collided = runtimeExecutionPresentation(input, doc).pending!.dialog;
  expect(collided.kind === 'record' && collided.values['USERS.TXPASSWORD']).toBe(
    'qualified-other-business',
  );
  business.references.push({ ...business.references[0]!, id: 'ambiguous', target: 'BIZ' });
  expect(() => runtimeExecutionPresentation(credentialState, doc)).toThrow(
    '実行状態を安全に表示できません',
  );
});

test('results preserve literal JSON keys without weakening protocol map or malformed JSON checks', () => {
  const input = state(dialogs.find((dialog) => dialog.kind === 'input'));
  input.result = JSON.parse('{"__proto__":"top","nested":{"__proto__":"business value"}}');
  const result = runtimeExecutionPresentation(input, document).result!;
  expect(Object.getPrototypeOf(result)).toBeNull();
  expect(Object.getPrototypeOf(result.nested)).toBeNull();
  expect(JSON.stringify(result)).toBe(JSON.stringify(input.result));
  const recordState = state(dialogs.find((dialog) => dialog.kind === 'record'));
  if (recordState.pending!.dialog.kind !== 'record') throw new Error('fixture');
  recordState.pending!.dialog.values = Object.fromEntries([['__proto__', 'business value']]);
  expect(() => runtimeExecutionPresentation(recordState, document)).toThrow(
    '実行状態を安全に表示できません',
  );
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  input.result = cyclic;
  expect(() => runtimeExecutionPresentation(input, document)).toThrow(
    '実行状態を安全に表示できません',
  );
});

test('runtime presentation keeps the validated exceptional-number sidecar for own result keys', () => {
  const input: ExecutionState = {
    id: 'execution',
    functionId: 'record',
    status: 'completed',
    commits: 1,
    logs: [],
    result: { ['__proto__']: 0, SPECIAL: null, LITERAL: null },
    resultNumbers: [
      ['__proto__', '-0'],
      ['SPECIAL', 'NaN'],
    ],
  };
  const wire = JSON.parse(JSON.stringify(runtimeExecutionPresentation(input, document)));
  expect(restoreExecutionResult(wire)).toEqual({ ['__proto__']: -0, SPECIAL: NaN, LITERAL: null });
  const invalid = { ...input, resultNumbers: [['SPECIAL', 'bogus']] } as unknown as ExecutionState;
  expect(() => runtimeExecutionPresentation(invalid, document)).toThrow(
    '実行状態を安全に表示できません',
  );
});

test('unknown dialog kinds and unsafe serialized credential sources fail explicitly instead of returning broken success', () => {
  expect(() =>
    runtimeExecutionPresentation(state({ kind: 'future', ...common }), document),
  ).toThrow('実行状態を安全に表示できません');
  const doc = newDocument('runtime', 'D', 'D');
  doc.attributes.UserTable = 'USERS';
  const users = newTable('USERS', 'USERS');
  users.fields = [newField('TXPASSWORD', 'Password')];
  doc.tables = [users];
  doc.functions = [newFunction('OPEN', users, 'XF100')];
  const input = state({
    kind: 'selection',
    functionId: 'OPEN',
    ...common,
    parameters: {},
    lastQuery: { filters: '{"TXPASSWORD":"credential"}' },
  });
  input.functionId = 'OPEN';
  delete input.aggregateOwner;
  delete input.aggregateKey;
  expect(() => runtimeExecutionPresentation(input, doc)).toThrow('実行状態を安全に表示できません');
});
