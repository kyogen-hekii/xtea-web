import { afterEach, expect, test } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdtempSync,
  mkdirSync,
  realpathSync as fsRealpath,
  readFileSync,
  writeFileSync,
  symlinkSync,
  linkSync,
  unlinkSync,
  chmodSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newDocument } from '@xtea/model';
import {
  HostAccessPolicy,
  bindHostProject,
  hostOperation,
  presentHostAccess,
  guardHostAccess,
  type HostPresentation,
} from './host-access';
import { mailMessage } from './host-mail';
import { putWorkspaceFile, workspaceURI } from './workspace-files';
import nativeExternal from '../../../docs/inventory/driver-external-outcomes-1113b-reference.json';
const realpathSync = fsRealpath.native;
const roots: string[] = [],
  children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    const closed = once(child, 'close');
    child.kill();
    await closed;
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'xtea-host-')));
  roots.push(root);
  const policy = new HostAccessPolicy(root),
    db = new DatabaseSync(':memory:'),
    document = newDocument('runtime', 'External', 'External');
  const events: HostPresentation[] = [];
  bindHostProject(db, policy, 'project');
  presentHostAccess(db, (event) => events.push(event));
  const call = (name: string, ...args: unknown[]) =>
    hostOperation(db, document, 'runtime:alice', name, args);
  return { root, policy, db, document, events, call };
}
const executable = realpathSync(process.execPath),
  program = resolve('tests/fixtures/host-program.mjs');
test('default deny, exact project scope, durable revision and audit are outside business DB', () => {
  const f = fixture();
  try {
    expect(f.call('executeProgram', `${executable} ${program} ok`)).toBe('');
    expect(f.events).toEqual([
      expect.objectContaining({ message: expect.stringContaining('not allowlisted') }),
    ]);
    const grant = {
      programs: [executable],
      destinations: ['https://example.test'],
      folders: [f.root],
    };
    f.policy.write('project', 0, grant, 'owner');
    expect(new HostAccessPolicy(f.root).read('project')).toEqual({ revision: 1, policy: grant });
    expect(f.policy.read('other').policy.programs).toEqual([]);
    expect(() => f.policy.write('project', 0, grant, 'owner')).toThrow('別の画面');
    expect(f.policy.history('project')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor: 'runtime:alice',
          allowed: 0,
          operation: 'executeProgram',
        }),
      ]),
    );
    expect(f.db.prepare('SELECT name FROM sqlite_schema').all()).toEqual([]);
  } finally {
    f.db.close();
  }
});
test('policy state refuses hardlinks and unsafe POSIX permissions instead of reading widened grants', () => {
  const f = fixture();
  try {
    f.policy.read('project');
    const file = join(f.root, '.xtea-host-access.sqlite3'),
      link = join(f.root, 'policy-link');
    linkSync(file, link);
    expect(() => f.policy.read('project')).toThrow('linked');
    unlinkSync(link);
    if (process.platform !== 'win32') {
      chmodSync(file, 0o644);
      expect(() => f.policy.read('project')).toThrow('unsafe permissions');
      chmodSync(file, 0o600);
    }
    expect(f.policy.read('project').revision).toBe(0);
  } finally {
    f.db.close();
  }
});

test('program tokens are not shell syntax, stdout line normalization and nonzero exit match Driver', () => {
  const f = fixture();
  try {
    f.policy.write(
      'project',
      0,
      { programs: [executable], folders: [], destinations: [] },
      'owner',
    );
    expect(f.call('executeProgram', `${executable}\t${program} exit ; echo hello`)).toBe(
      nativeExternal.binary.externalPrograms.find((c) => c.arguments === 'exit ; echo hello')!
        .returned,
    );
    expect(f.policy.history('project')[0]).toMatchObject({
      allowed: 1,
      result: 'completed (exit 7)',
    });
  } finally {
    f.db.close();
  }
});
test('owner aliases resolve command tokens without PATH search or changing imported scripts', () => {
  const f = fixture();
  try {
    f.policy.write(
      'project',
      0,
      { programs: ['fixture-program => ' + executable], destinations: [], folders: [] },
      'owner',
    );
    expect(f.call('executeProgram', `fixture-program ${program} alias`)).toBe('first\nalias');
    expect(f.call('executeProgram', `fixture-program-other ${program} alias`)).toBe('');
    expect(() =>
      f.policy.write(
        'project',
        1,
        { programs: ['invalid alias => ' + executable], destinations: [], folders: [] },
        'owner',
      ),
    ).toThrow('whitespace-free');
    expect(f.policy.read('project').revision).toBe(1);
  } finally {
    f.db.close();
  }
});

test.each(['overflow', 'timeout'])('program %s has bounded failure and empty result', (mode) => {
  const f = fixture();
  try {
    f.policy.write(
      'project',
      0,
      { programs: [executable], folders: [], destinations: [] },
      'owner',
    );
    expect(f.call('executeProgram', `${executable} ${program} ${mode}`)).toBe('');
    expect(f.events).toHaveLength(1);
  } finally {
    f.db.close();
  }
});
test('browse/edit deliver only granted URLs/files, empty-name and traversal failures do not throw', () => {
  const f = fixture();
  try {
    const folder = join(f.root, 'allowed');
    mkdirSync(folder);
    writeFileSync(join(folder, 'safe.txt'), 'safe');
    writeFileSync(join(f.root, 'secret.txt'), 'secret');
    f.policy.write(
      'project',
      0,
      { programs: [], folders: [folder], destinations: ['https://example.test'] },
      'owner',
    );
    f.call('browseFile', '');
    f.call('browseFile', 'https://example.test/path?q=1');
    f.call('editFile', join(folder, 'safe.txt'));
    f.call('browseFile', join(folder, '..', 'secret.txt'));
    f.call('browseFile', 'https://evil.test/');
    f.call('browseFile', 'https://user:password@example.test/');
    expect(f.events[0]).toEqual({ message: 'File name not specified.' });
    expect(f.events[1]).toEqual({ url: 'https://example.test/path?q=1' });
    expect(f.events[2]).toEqual({ name: 'safe.txt', bytes: Buffer.from('safe') });
    expect(
      f.events.slice(3).every((event) => 'message' in event && event.message.includes('denied')),
    ).toBe(true);
    expect(f.policy.history('project').filter((row) => row.allowed === 0)).toHaveLength(4);
  } finally {
    f.db.close();
  }
});
test('folder junction escape is denied and changing policy takes effect on the same bound connection', () => {
  const f = fixture();
  try {
    const allowed = join(f.root, 'allowed'),
      outside = join(f.root, 'outside');
    mkdirSync(allowed);
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret'), 'secret');
    symlinkSync(outside, join(allowed, 'jump'), process.platform === 'win32' ? 'junction' : 'dir');
    f.policy.write(
      'project',
      0,
      { programs: [], folders: [allowed], destinations: ['https://example.test'] },
      'owner',
    );
    f.call('browseFile', join(allowed, 'jump', 'secret'));
    f.policy.write('project', 1, { programs: [], folders: [], destinations: [] }, 'owner');
    f.call('browseFile', 'https://example.test');
    expect(f.events.every((event) => 'message' in event && event.message.includes('denied'))).toBe(
      true,
    );
  } finally {
    f.db.close();
  }
});
async function smtp(root: string, reject = false) {
  const file = join(root, 'smtp.json');
  const child = spawn(
    process.execPath,
    [resolve('tests/fixtures/host-smtp.mjs'), file, reject ? 'reject' : ''],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  children.push(child);
  const [data] = await once(child.stdout!, 'data');
  return {
    port: Number(String(data).trim()),
    read: () => JSON.parse(readFileSync(file, 'utf8')) as { content: string; commands: string[] },
  };
}
test('RV01 shared real ancestry rejects junction targets for browse, edit and mail attachment before delivery', async () => {
  const f = fixture();
  try {
    const allowed = join(f.root, 'allowed');
    const outside = join(f.root, 'OUTSIDE');
    mkdirSync(allowed);
    mkdirSync(outside);
    writeFileSync(join(outside, 'private.txt'), 'not granted');
    symlinkSync(outside, join(allowed, 'jump'), process.platform === 'win32' ? 'junction' : 'dir');
    const server = await smtp(f.root);
    f.document.attributes = { SmtpHost: '127.0.0.1', SmtpPort: String(server.port) };
    f.policy.write(
      'project',
      0,
      { programs: [], destinations: [`smtp://127.0.0.1:${server.port}`], folders: [allowed] },
      'owner',
    );
    const path = join(allowed, 'jump', 'private.txt');
    f.call('browseFile', path);
    f.call('editFile', path);
    f.call(
      'sendMail',
      'a@example.test',
      'b@example.test',
      '',
      'Denied attachment',
      'Body',
      path,
      'private.txt',
      'UTF-8',
    );
    expect(f.events).toHaveLength(3);
    expect(
      f.events.every(
        (event) => 'message' in event && event.message.includes('outside the allowed folders'),
      ),
    ).toBe(true);
    for (const operation of ['browseFile', 'editFile', 'sendMail'])
      expect(f.policy.history('project')).toContainEqual(
        expect.objectContaining({ operation, allowed: 0 }),
      );
  } finally {
    f.db.close();
  }
});

test.each([false, true])(
  'SMTP local fixture supports both forms and password-only auth (%s)',
  async (authenticated) => {
    const f = fixture();
    try {
      const server = await smtp(f.root);
      f.document.attributes = {
        SmtpHost: '127.0.0.1',
        SmtpPort: String(server.port),
        SmtpUser: 'fixture-user',
        SmtpPassword: authenticated ? 'fixture-password' : '',
      };
      f.policy.write(
        'project',
        0,
        { programs: [], destinations: [`smtp://127.0.0.1:${server.port}`], folders: [f.root] },
        'owner',
      );
      writeFileSync(join(f.root, 'attach.bin'), Buffer.from([0, 255, 1]));
      f.call(
        'sendMail',
        'from@example.test',
        'a@example.test, b@example.test',
        ' cc@example.test ',
        '日本語 subject',
        '本文',
        ...(authenticated ? [join(f.root, 'attach.bin'), '資料.bin', 'iso-2022-jp'] : []),
      );
      expect(f.events).toEqual([]);
      const message = server.read();
      expect(message.commands.filter((line) => line.startsWith('RCPT'))).toEqual([
        'RCPT TO:<a@example.test>',
        'RCPT TO:<b@example.test>',
        'RCPT TO:<cc@example.test>',
      ]);
      expect(message.commands.includes('AUTH LOGIN')).toBe(authenticated);
      expect(message.content).toContain(authenticated ? 'charset=iso-2022-jp' : 'charset=UTF-8');
      expect(message.content).toContain('Subject: =?');
      if (authenticated) {
        expect(message.content).toContain('AP8B');
        expect(message.content).toContain('filename="=?iso-2022-jp?B?');
      }
      expect(f.policy.history('project')[0]).toMatchObject({
        operation: 'sendMail',
        result: 'sent',
      });
      expect(JSON.stringify(f.policy.history('project'))).not.toContain('fixture-password');
    } finally {
      f.db.close();
    }
  },
);
test('SMTP rejection, denied destination/attachment and header injection preserve nonthrowing failure semantics', async () => {
  const f = fixture();
  try {
    const server = await smtp(f.root, true);
    f.document.attributes = { SmtpHost: '127.0.0.1', SmtpPort: String(server.port) };
    const args = ['from@example.test', 'a@example.test', '', 'subject', 'body'];
    expect(f.call('sendMail', ...args)).toBeNull();
    f.policy.write(
      'project',
      0,
      { programs: [], destinations: [`smtp://127.0.0.1:${server.port}`], folders: [] },
      'owner',
    );
    f.call('sendMail', ...args);
    f.call('sendMail', ...args, join(f.root, 'secret'), 'name', 'UTF-8');
    f.call('sendMail', 'from@example.test\r\nBcc:evil@example.test', ...args.slice(1));
    expect(f.events).toHaveLength(4);
    expect(
      f.events.every(
        (event) =>
          'message' in event &&
          event.message.startsWith("Sending mail with subject 'subject' failed."),
      ),
    ).toBe(true);
  } finally {
    f.db.close();
  }
});
test('diagnostic presenter failure never escapes mail/program Session APIs, including after an allowed SMTP attempt', async () => {
  const f = fixture();
  try {
    const server = await smtp(f.root, true);
    f.document.attributes = { SmtpHost: '127.0.0.1', SmtpPort: String(server.port) };
    f.policy.write(
      'project',
      0,
      { programs: [], destinations: [`smtp://127.0.0.1:${server.port}`], folders: [] },
      'owner',
    );
    const release = presentHostAccess(f.db, () => {
      throw Error('journal unavailable');
    });
    expect(
      f.call('sendMail', 'from@example.test', 'to@example.test', '', 'subject', 'body'),
    ).toBeNull();
    expect(server.read().commands).toContain('DATA');
    expect(f.call('executeProgram', 'denied')).toBe('');
    expect(
      f.policy
        .history('project')
        .filter((entry) => String(entry.result).includes('notification unavailable')),
    ).toHaveLength(2);
    release();
  } finally {
    f.db.close();
  }
});

test('standalone/scoped authority is rechecked before external effects, not merely when a notice is recorded', () => {
  const f = fixture();
  try {
    f.policy.write(
      'project',
      0,
      { programs: [executable], destinations: [], folders: [] },
      'owner',
    );
    const release = presentHostAccess(
      f.db,
      (event) => f.events.push(event),
      () => {
        throw Error('revoked host scope');
      },
    );
    expect(f.call('executeProgram', `${executable} ${program} should-not-run`)).toBe('');
    expect(f.events).toEqual([{ message: 'revoked host scope' }]);
    expect(
      f.policy.history('project').filter((entry) => entry.operation === 'executeProgram'),
    ).toEqual([expect.objectContaining({ allowed: 0, result: 'failed: revoked host scope' })]);
    release();
  } finally {
    f.db.close();
  }
});

test('common child guards preserve the session-owned delivery channel and restore the parent guard on close', () => {
  const f = fixture();
  try {
    f.policy.write(
      'project',
      0,
      { programs: [], destinations: ['https://example.test'], folders: [] },
      'owner',
    );
    let outer = 0,
      inner = 0;
    const parent = guardHostAccess(f.db, () => {
      outer++;
    });
    const child = guardHostAccess(f.db, () => {
      inner++;
    });
    f.call('browseFile', 'https://example.test/child');
    expect([outer, inner]).toEqual([0, 1]);
    child();
    f.call('browseFile', 'https://example.test/parent');
    expect([outer, inner]).toEqual([1, 1]);
    parent();
    expect(f.events).toEqual([
      { url: 'https://example.test/child' },
      { url: 'https://example.test/parent' },
    ]);
  } finally {
    f.db.close();
  }
});

test('borrowed connection presentation scopes release without retaining closed execution callbacks', () => {
  const f = fixture();
  try {
    f.policy.write(
      'project',
      0,
      { programs: [], destinations: ['https://example.test'], folders: [] },
      'owner',
    );
    const outer: HostPresentation[] = [],
      inner: HostPresentation[] = [];
    const releaseOuter = presentHostAccess(f.db, (event) => outer.push(event));
    const releaseInner = presentHostAccess(f.db, (event) => inner.push(event));
    f.call('browseFile', 'https://example.test/one');
    releaseOuter();
    releaseInner();
    f.call('browseFile', 'https://example.test/two');
    expect(inner).toEqual([{ url: 'https://example.test/one' }]);
    expect(outer).toEqual([]);
    expect(f.events).toEqual([{ url: 'https://example.test/two' }]);
  } finally {
    f.db.close();
  }
});

test('workspace project files are isolated capabilities, host file size and invalid grants fail closed', () => {
  const f = fixture();
  const other = new DatabaseSync(':memory:');
  try {
    putWorkspaceFile(f.db, 0, 'allowed.bin', Buffer.from('project bytes').toString('base64'));
    f.call('editFile', workspaceURI('allowed.bin'));
    expect(f.events[0]).toEqual({
      name: 'allowed.bin',
      bytes: new Uint8Array(Buffer.from('project bytes')),
    });
    bindHostProject(other, f.policy, 'other');
    const otherEvents: HostPresentation[] = [];
    presentHostAccess(other, (event) => otherEvents.push(event));
    hostOperation(other, f.document, 'runtime:other', 'editFile', [workspaceURI('allowed.bin')]);
    expect(otherEvents).toEqual([
      expect.objectContaining({ message: expect.stringContaining('見つかりません') }),
    ]);
    f.call('editFile', workspaceURI('../secret'));
    expect(f.events.at(-1)).toEqual(
      expect.objectContaining({ message: expect.stringContaining('安全でない') }),
    );
    writeFileSync(join(f.root, 'large.bin'), Buffer.alloc(8 * 1024 * 1024 + 1));
    f.policy.write('project', 0, { programs: [], destinations: [], folders: [f.root] }, 'owner');
    f.call('editFile', join(f.root, 'large.bin'));
    expect(f.events.at(-1)).toEqual(
      expect.objectContaining({ message: expect.stringContaining('8 MB') }),
    );
    expect(() =>
      f.policy.write(
        'project',
        1,
        { programs: [], destinations: ['https://example.test/path'], folders: [] },
        'owner',
      ),
    ).toThrow('destinations must not contain a path');
    expect(() =>
      f.policy.write(
        'project',
        1,
        { programs: [], destinations: [], folders: ['relative'] },
        'owner',
      ),
    ).toThrow('absolute paths');
    expect(f.policy.read('project').revision).toBe(1);
  } finally {
    other.close();
    f.db.close();
  }
});

test.each([
  ['Shift_JIS', 'shift_jis', '日本語 ｶﾅ'],
  ['MS932', 'shift_jis', '日本語 ①'],
  ['EUC_JP', 'euc-jp', '日本語'],
  ['windows-1252', 'windows-1252', 'café €'],
  ['UTF-16', 'utf-16be', '日本語'],
])(
  'mail charset %s applies to subject, body and attachment display name',
  (charset, decoder, text) => {
    const mail = mailMessage('a@example.test', 'b@example.test', '', text, text, charset, {
      name: text,
      bytes: Uint8Array.from([1, 2]),
    });
    const subject = /Subject: =\?[^?]+\?B\?([^?]+)/.exec(mail.data)![1]!;
    const body = /Content-Transfer-Encoding: base64\r\n\r\n([^\r]+)/.exec(mail.data)![1]!;
    const name = /filename="=\?[^?]+\?B\?([^?]+)/.exec(mail.data)![1]!;
    for (const value of [subject, body, name])
      expect(new TextDecoder(decoder).decode(Buffer.from(value, 'base64'))).toBe(text);
  },
);

test('ISO-2022-JP subject/body round-trip and unsupported charset/header controls fail explicitly', () => {
  const mail = mailMessage('a@example.test', 'b@example.test', '', '日本語', '本文', 'iso-2022-jp');
  const subject = /Subject: =\?iso-2022-jp\?B\?([^?]+)/.exec(mail.data)![1]!;
  expect(new TextDecoder('iso-2022-jp').decode(Buffer.from(subject, 'base64'))).toBe('日本語');
  const encodedBody = /Content-Transfer-Encoding: base64\r\n\r\n([^\r]+)/.exec(mail.data)![1]!;
  expect(new TextDecoder('iso-2022-jp').decode(Buffer.from(encodedBody, 'base64'))).toBe('本文');
  expect(() =>
    mailMessage('a@example.test', 'b@example.test', '', 'subject', 'text', 'invalid'),
  ).toThrow('Unsupported');
  expect(() =>
    mailMessage('a@example.test', 'b@example.test', '', 'x\r\nInjected: y', 'text', ''),
  ).toThrow('control');
});
