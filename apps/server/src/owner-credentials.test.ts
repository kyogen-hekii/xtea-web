import { scryptSync } from 'node:crypto';
import {
  linkSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { expect, test, vi } from 'vite-plus/test';
import {
  OWNER_STORE_FILE,
  OwnerCredentialError,
  ownerIdentity,
  recoverOwner,
  setupOwner,
  verifyOwner,
} from './owner-credentials';

function root() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-owner-'));
}
function credential(directory: string) {
  const db = new DatabaseSync(join(directory, OWNER_STORE_FILE), { readOnly: true });
  try {
    return db.prepare('SELECT * FROM owner_credentials').get()!;
  } finally {
    db.close();
  }
}

test('local owner setup persists a versioned independently salted scrypt verifier without altering projects', async () => {
  const one = root(),
    two = root();
  try {
    const project = join(one, 'project-data');
    mkdirSync(project);
    const original = Buffer.from('existing project bytes');
    writeFileSync(join(project, 'business.sqlite3'), original);
    await setupOwner(one, 'admin-one', 'a long Unicode 密碼');
    await setupOwner(two, 'admin-two', 'a long Unicode 密碼');
    expect(ownerIdentity(one)).toEqual({ id: 'admin-one', generation: 1 });
    expect(await verifyOwner(one, 'admin-one', 'a long Unicode 密碼')).toEqual({
      id: 'admin-one',
      generation: 1,
    });
    expect(await verifyOwner(one, 'admin-one', 'wrong')).toBeUndefined();
    expect(await verifyOwner(one, 'wrong-id', 'a long Unicode 密碼')).toBeUndefined();
    const a = credential(one),
      b = credential(two);
    expect(a.algorithm).toBe('scrypt-v1');
    expect(Buffer.from(a.salt as Uint8Array)).toHaveLength(16);
    expect(Buffer.from(a.verifier as Uint8Array)).toEqual(
      scryptSync('a long Unicode 密碼', a.salt as Uint8Array, 32, {
        N: 32768,
        r: 8,
        p: 3,
        maxmem: 128 * 1024 * 1024,
      }),
    );
    expect(a.salt).not.toEqual(b.salt);
    expect(a.verifier).not.toEqual(b.verifier);
    expect(
      readFileSync(join(one, OWNER_STORE_FILE)).includes(Buffer.from('a long Unicode 密碼')),
    ).toBe(false);
    expect(readFileSync(join(project, 'business.sqlite3'))).toEqual(original);
    if (process.platform !== 'win32')
      expect(statSync(join(one, OWNER_STORE_FILE)).mode & 0o777).toBe(0o600);
    await expect(setupOwner(one, 'replace', 'new password')).rejects.toMatchObject({
      code: 'exists',
    });
    expect(await verifyOwner(one, 'admin-one', 'a long Unicode 密碼')).toEqual({
      id: 'admin-one',
      generation: 1,
    });
  } finally {
    rmSync(one, { recursive: true, force: true });
    rmSync(two, { recursive: true, force: true });
  }
});

test('owner identifiers are stored and matched as data, not executable SQL', async () => {
  const directory = root();
  try {
    const id = "admin'; DELETE FROM owner_credentials; --";
    await setupOwner(directory, id, 'secret password');
    expect(await verifyOwner(directory, id, 'secret password')).toEqual({ id, generation: 1 });
    expect(await verifyOwner(directory, 'admin', 'secret password')).toBeUndefined();
    expect(ownerIdentity(directory)).toEqual({ id, generation: 1 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('concurrent first setup has one winner and never replaces the winning owner', async () => {
  const directory = root();
  try {
    const attempts = await Promise.allSettled([
      setupOwner(directory, 'first', 'first password'),
      setupOwner(directory, 'second', 'second password'),
    ]);
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failure = attempts.find((result) => result.status === 'rejected');
    expect(failure?.status === 'rejected' && failure.reason).toBeInstanceOf(OwnerCredentialError);
    const identity = ownerIdentity(directory)!;
    const password = identity.id === 'first' ? 'first password' : 'second password';
    expect(identity.generation).toBe(1);
    expect(await verifyOwner(directory, identity.id, password)).toEqual(identity);
    await expect(setupOwner(directory, 'third', 'third password')).rejects.toMatchObject({
      code: 'exists',
    });
    expect(ownerIdentity(directory)).toEqual(identity);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('local recovery atomically rotates the verifier and generation and preserves project files', async () => {
  const directory = root();
  try {
    writeFileSync(join(directory, 'unrelated.txt'), 'preserve me');
    await expect(recoverOwner(directory, 'new password')).rejects.toMatchObject({
      code: 'missing',
    });
    await setupOwner(directory, 'local-owner', 'old password');
    const before = credential(directory);
    await recoverOwner(directory, 'new password');
    expect(ownerIdentity(directory)).toEqual({ id: 'local-owner', generation: 2 });
    expect(await verifyOwner(directory, 'local-owner', 'old password')).toBeUndefined();
    expect(await verifyOwner(directory, 'local-owner', 'new password')).toEqual({
      id: 'local-owner',
      generation: 2,
    });
    const after = credential(directory);
    expect(after.salt).not.toEqual(before.salt);
    expect(after.verifier).not.toEqual(before.verifier);
    expect(readFileSync(join(directory, 'unrelated.txt'), 'utf8')).toBe('preserve me');
    const attempts = await Promise.allSettled([
      recoverOwner(directory, 'recovery A'),
      recoverOwner(directory, 'recovery B'),
    ]);
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(ownerIdentity(directory)).toEqual({ id: 'local-owner', generation: 3 });
    const valid = await Promise.all([
      verifyOwner(directory, 'local-owner', 'recovery A'),
      verifyOwner(directory, 'local-owner', 'recovery B'),
    ]);
    expect(valid.filter(Boolean)).toHaveLength(1);
    expect(await verifyOwner(directory, 'local-owner', 'new password')).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('invalid input and a locked recovery fail without changing the existing credential', async () => {
  const directory = root();
  try {
    for (const [id, password] of [
      ['', 'valid password'],
      [' owner', 'valid password'],
      ['owner', ''],
      ['owner', 'password\nsecret'],
      ['owner', '\ud800'],
      ['owner', 'x'.repeat(1025)],
    ])
      await expect(setupOwner(directory, id!, password!)).rejects.toMatchObject({
        code: 'invalid',
      });
    expect(ownerIdentity(directory)).toBeUndefined();
    await setupOwner(directory, 'owner', 'original password');
    const db = new DatabaseSync(join(directory, OWNER_STORE_FILE));
    try {
      db.exec('BEGIN IMMEDIATE');
      await expect(recoverOwner(directory, 'new password')).rejects.toMatchObject({ code: 'busy' });
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.close();
    }
    expect(await verifyOwner(directory, 'owner', 'original password')).toEqual({
      id: 'owner',
      generation: 1,
    });
    expect(await verifyOwner(directory, 'owner', 'new password')).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a recovery commit failure rolls back the written verifier and leaves the prior credential usable', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const before = readFileSync(join(directory, OWNER_STORE_FILE));
    const execute = DatabaseSync.prototype.exec;
    const failure = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: DatabaseSync,
      sql,
    ) {
      if (sql === 'COMMIT') throw new Error('injected commit failure');
      return Reflect.apply(execute, this, [sql]);
    });
    try {
      await expect(recoverOwner(directory, 'replacement password')).rejects.toThrow(
        'injected commit failure',
      );
    } finally {
      failure.mockRestore();
    }
    expect(readFileSync(join(directory, OWNER_STORE_FILE))).toEqual(before);
    expect(await verifyOwner(directory, 'owner', 'original password')).toEqual({
      id: 'owner',
      generation: 1,
    });
    expect(await verifyOwner(directory, 'owner', 'replacement password')).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the SQLite connection is closed even when rollback itself fails', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const execute = DatabaseSync.prototype.exec;
    const failure = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: DatabaseSync,
      sql,
    ) {
      if (sql === 'COMMIT' || sql === 'ROLLBACK') throw new Error('injected transaction failure');
      return Reflect.apply(execute, this, [sql]);
    });
    const close = vi.spyOn(DatabaseSync.prototype, 'close');
    try {
      await expect(recoverOwner(directory, 'replacement password')).rejects.toThrow(
        'injected transaction failure',
      );
      expect(close).toHaveBeenCalled();
    } finally {
      failure.mockRestore();
      close.mockRestore();
    }
    expect(await verifyOwner(directory, 'owner', 'original password')).toEqual({
      id: 'owner',
      generation: 1,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a linked root or hard-linked credential store cannot redirect local setup or recovery', async () => {
  const directory = root();
  try {
    const target = join(directory, 'target');
    mkdirSync(target);
    const alias = join(directory, 'alias');
    symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(setupOwner(alias, 'owner', 'password')).rejects.toMatchObject({ code: 'corrupt' });
    expect(ownerIdentity(target)).toBeUndefined();
    await setupOwner(target, 'owner', 'password');
    const file = join(target, OWNER_STORE_FILE),
      link = join(directory, 'hardlink.sqlite');
    linkSync(file, link);
    await expect(recoverOwner(target, 'replacement')).rejects.toMatchObject({ code: 'corrupt' });
    unlinkSync(link);
    expect(await verifyOwner(target, 'owner', 'password')).toEqual({ id: 'owner', generation: 1 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('corrupt stored verifier data fails closed without replacing the credential', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const file = join(directory, OWNER_STORE_FILE);
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA ignore_check_constraints = ON');
      db.prepare('UPDATE owner_credentials SET salt = ?').run(new Uint8Array([1]));
    } finally {
      db.close();
    }
    const original = readFileSync(file);
    expect(() => ownerIdentity(directory)).toThrow(OwnerCredentialError);
    await expect(verifyOwner(directory, 'owner', 'original password')).rejects.toMatchObject({
      code: 'corrupt',
    });
    await expect(recoverOwner(directory, 'replacement')).rejects.toMatchObject({ code: 'corrupt' });
    expect(readFileSync(file)).toEqual(original);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [kind, sql] of [
  [
    'trigger',
    `CREATE TRIGGER sqliteX_keep_old AFTER UPDATE ON owner_credentials BEGIN
      UPDATE owner_credentials SET salt = OLD.salt, verifier = OLD.verifier WHERE singleton = OLD.singleton;
    END`,
  ],
  ['view', 'CREATE VIEW sqliteX_hidden_view AS SELECT user_id FROM owner_credentials'],
  ['table', 'CREATE TABLE sqliteX_hidden_table (value TEXT)'],
  ['index', 'CREATE INDEX sqliteX_hidden_index ON owner_credentials (user_id)'],
] as const)
  test(`RV-S12-CP1A-01: unknown sqliteX ${kind} refuses all owner operations without changing bytes`, async () => {
    const directory = root();
    try {
      await setupOwner(directory, 'owner', 'original password');
      const file = join(directory, OWNER_STORE_FILE);
      const db = new DatabaseSync(file);
      try {
        db.exec(sql);
      } finally {
        db.close();
      }
      const before = readFileSync(file);
      expect(() => ownerIdentity(directory)).toThrow(OwnerCredentialError);
      await expect(verifyOwner(directory, 'owner', 'original password')).rejects.toMatchObject({
        code: 'corrupt',
      });
      expect(readFileSync(file)).toEqual(before);
      await expect(setupOwner(directory, 'other', 'other password')).rejects.toMatchObject({
        code: 'corrupt',
      });
      expect(readFileSync(file)).toEqual(before);
      await expect(recoverOwner(directory, 'new password')).rejects.toMatchObject({
        code: 'corrupt',
      });
      expect(readFileSync(file)).toEqual(before);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

test('RV-S12-CP1A-01: genuine sqlite_ internal objects do not prevent owner verification or recovery', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const db = new DatabaseSync(join(directory, OWNER_STORE_FILE));
    try {
      db.exec('ANALYZE');
      expect(
        db.prepare("SELECT name FROM sqlite_schema WHERE name = 'sqlite_stat1'").get(),
      ).toBeDefined();
    } finally {
      db.close();
    }
    expect(await verifyOwner(directory, 'owner', 'original password')).toEqual({
      id: 'owner',
      generation: 1,
    });
    await recoverOwner(directory, 'new password');
    expect(await verifyOwner(directory, 'owner', 'original password')).toBeUndefined();
    expect(await verifyOwner(directory, 'owner', 'new password')).toEqual({
      id: 'owner',
      generation: 2,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('RV-S12-CP1A-02: an invalid singleton fails identity, verification, setup and recovery without changing bytes', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const file = join(directory, OWNER_STORE_FILE);
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA ignore_check_constraints = ON');
      db.exec('UPDATE owner_credentials SET singleton = 2');
    } finally {
      db.close();
    }
    const before = readFileSync(file);
    expect(() => ownerIdentity(directory)).toThrow(OwnerCredentialError);
    await expect(verifyOwner(directory, 'owner', 'original password')).rejects.toMatchObject({
      code: 'corrupt',
    });
    expect(readFileSync(file)).toEqual(before);
    await expect(setupOwner(directory, 'other', 'other password')).rejects.toMatchObject({
      code: 'corrupt',
    });
    expect(readFileSync(file)).toEqual(before);
    await expect(recoverOwner(directory, 'replacement')).rejects.toMatchObject({ code: 'corrupt' });
    expect(readFileSync(file)).toEqual(before);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('RV-S12-CP1A-02: recovery rolls back a written verifier if the affected-row count is not one', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const file = join(directory, OWNER_STORE_FILE);
    const before = readFileSync(file);
    const run = StatementSync.prototype.run;
    const failure = vi.spyOn(StatementSync.prototype, 'run').mockImplementation(function (
      this: StatementSync,
      ...parameters
    ) {
      const result = Reflect.apply(run, this, parameters);
      return { ...result, changes: 0 };
    });
    try {
      await expect(recoverOwner(directory, 'replacement password')).rejects.toMatchObject({
        code: 'corrupt',
      });
    } finally {
      failure.mockRestore();
    }
    expect(readFileSync(file)).toEqual(before);
    expect(await verifyOwner(directory, 'owner', 'original password')).toEqual({
      id: 'owner',
      generation: 1,
    });
    expect(await verifyOwner(directory, 'owner', 'replacement password')).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('RV-S12-CP1A-02: setup also rolls back an insert if its affected-row count is not one', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const file = join(directory, OWNER_STORE_FILE);
    const db = new DatabaseSync(file);
    try {
      db.exec('DELETE FROM owner_credentials');
    } finally {
      db.close();
    }
    const before = readFileSync(file);
    const run = StatementSync.prototype.run;
    const failure = vi.spyOn(StatementSync.prototype, 'run').mockImplementation(function (
      this: StatementSync,
      ...parameters
    ) {
      const result = Reflect.apply(run, this, parameters);
      return { ...result, changes: 0 };
    });
    try {
      await expect(setupOwner(directory, 'owner', 'replacement password')).rejects.toMatchObject({
        code: 'corrupt',
      });
    } finally {
      failure.mockRestore();
    }
    expect(readFileSync(file)).toEqual(before);
    expect(ownerIdentity(directory)).toBeUndefined();
    await setupOwner(directory, 'owner', 'replacement password');
    expect(ownerIdentity(directory)).toEqual({ id: 'owner', generation: 1 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('unsupported or tampered credential-store schemas fail closed without migration or replacement', async () => {
  const directory = root();
  try {
    await setupOwner(directory, 'owner', 'original password');
    const file = join(directory, OWNER_STORE_FILE);
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA user_version = 99');
    } finally {
      db.close();
    }
    const original = readFileSync(file);
    expect(() => ownerIdentity(directory)).toThrow(OwnerCredentialError);
    await expect(verifyOwner(directory, 'owner', 'original password')).rejects.toMatchObject({
      code: 'corrupt',
    });
    await expect(setupOwner(directory, 'another', 'password')).rejects.toMatchObject({
      code: 'corrupt',
    });
    await expect(recoverOwner(directory, 'password')).rejects.toMatchObject({ code: 'corrupt' });
    expect(readFileSync(file)).toEqual(original);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
