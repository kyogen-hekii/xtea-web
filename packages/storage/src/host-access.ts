import { DatabaseSync } from 'node:sqlite';
import { sqlitePath } from './sqlite-path';
import { assertOfferAllowsIndependentWrite } from './application-offer-projection';
import { spawnSync } from 'node:child_process';
import {
  lstatSync,
  realpathSync as fsRealpath,
  readSync,
  statSync,
  openSync,
  closeSync,
  fstatSync,
  constants,
} from 'node:fs';
const realpathSync = fsRealpath.native;
import { basename, dirname, isAbsolute, join } from 'node:path';
import { hostPathLexicallyWithin, hostPathWithin } from './host-path';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import { z } from 'zod';
import type { ModelDocument, XmlNode } from '@xtea/model';
import { parseXml, LegacyXmlLimitError } from '@xtea/legacy-import';
import { StorageError, isTerminalHostError, terminalHostError } from './errors';
import { smtpSend, mailMessage } from './host-mail';
import { httpRequest, type HttpResolver } from './host-http';
import { readWorkspaceFile } from './workspace-files';
import { webProjectRoot } from './application-system-variants';

export const hostPolicySchema = z
  .object({
    programs: z.array(z.string().min(1).max(2048)).max(50),
    destinations: z.array(z.string().min(1).max(2048)).max(100),
    folders: z.array(z.string().min(1).max(2048)).max(50),
  })
  .strict();
export type HostPolicy = z.infer<typeof hostPolicySchema>;
// Session.java:204,3539–3598; Res_ja.java:192–204. No definition endpoint override exists.
export const zipAddressUrl = 'http://zip.cgis.biz/xml/zip.php?';
const zipMessages = {
  FunctionMessage53: 'のWEBサービスを利用できません。ネット接続を確認してください。',
  FunctionMessage54: '郵便番号の値が無効です。',
  FunctionMessage65:
    'zip.cgis.bizのWEBサービスに接続できません。Proxyを使わない設定に切り替えますか？',
};
/** Same ZIP_result/value positions as the Driver; shared strict XML parser never fetches entities. */
export function zipAddressResponse(xml: string, zip: string, notify: (message: string) => void) {
  const nodes: XmlNode[] = [];
  const visit = (node: XmlNode) => {
    nodes.push(node);
    for (const child of node.children) visit(child);
  };
  try {
    visit(parseXml(xml, null));
  } catch (error) {
    if (error instanceof LegacyXmlLimitError)
      throw terminalHostError(
        new Error(
          error.limit === 'nodes'
            ? 'HTTP ZIP XML node count limit (100000).'
            : 'HTTP ZIP XML depth limit (64).',
          { cause: error },
        ),
      );
    throw error;
  }
  const root = nodes.find((node) => node.name === 'ZIP_result');
  if (!root) throw new Error('ZIP_result要素が見つかりません。');
  nodes.length = 0;
  for (const child of root.children) visit(child);
  const values = nodes.filter((node) => node.name === 'value');
  if (!values.length) {
    notify(zipMessages.FunctionMessage54 + '\n' + zip);
    return '';
  }
  return ['state', 'city', 'address', 'company']
    .map((attribute, index) => {
      const node = values[index + 4];
      if (!node) throw new Error('郵便番号サービスの応答形式が不正です。');
      const value = node.attributes[attribute] ?? '';
      // Session.java:3562–3576 leaves state/city verbatim.
      return index >= 2 && value === 'none' ? '' : value;
    })
    .join('');
}
export type HostPresentation =
  | { message: string }
  | { url: string }
  | { name: string; bytes: Uint8Array };
const empty = (): HostPolicy => ({ programs: [], destinations: [], folders: [] });
function deny(reason: string): never {
  throw new Error('Host access denied: ' + reason);
}
// eslint-disable-next-line no-control-regex -- Reject control characters at host path/URI boundaries.
const safeText = (text: string) => !/[\x00-\x1f\x7f]/.test(text);
function destination(text: string) {
  const url = new URL(text);
  if (
    !['http:', 'https:', 'smtp:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    deny('use an HTTP(S) origin or smtp://host:port destination.');
  if (url.pathname && url.pathname !== '/') deny('destinations must not contain a path.');
  if (url.protocol === 'smtp:' && (!url.port || !/^\d+$/.test(url.port)))
    deny('SMTP port is required.');
  return url.protocol === 'smtp:' ? `smtp://${url.hostname}:${url.port}` : url.origin;
}
// Explicit aliases preserve Runtime.exec's command token without trusting PATH.
// The owner, never an imported definition, chooses the actual executable.
function programGrant(value: string) {
  const index = value.indexOf(' => ');
  return index < 0
    ? { command: value, executable: value, alias: false }
    : { command: value.slice(0, index), executable: value.slice(index + 4), alias: true };
}
function canonicalPolicy(input: HostPolicy): HostPolicy {
  const parsed = hostPolicySchema.parse(input);
  const paths = (items: string[], folder: boolean) => [
    ...new Set(
      items.map((path) => {
        if (!safeText(path) || !isAbsolute(path))
          deny('programs and folders must be absolute paths.');
        const real = realpathSync(path);
        if (folder ? !statSync(real).isDirectory() : !statSync(real).isFile())
          deny('invalid program/folder.');
        return real;
      }),
    ),
  ];
  const programs = [
    ...new Set(
      parsed.programs.map((value) => {
        const grant = programGrant(value);
        if (!grant.command || !safeText(grant.command) || (grant.alias && /\s/.test(grant.command)))
          deny('a program alias must be one whitespace-free command token.');
        const executable = paths([grant.executable], false)[0]!;
        return grant.alias ? grant.command + ' => ' + executable : executable;
      }),
    ),
  ];
  const commands = programs.map((value) => programGrant(value).command);
  if (new Set(commands).size !== commands.length) deny('duplicate program command.');
  return {
    programs,
    folders: paths(parsed.folders, true),
    destinations: [...new Set(parsed.destinations.map(destination))],
  };
}

/** Server control plane only. Never exported/imported as application content. */
export class HostAccessPolicy {
  private readonly file: string;
  constructor(root: string) {
    this.file = sqlitePath(join(root, '.xtea-host-access.sqlite3'));
  }
  private withDb<T>(work: (db: DatabaseSync) => T): T {
    const root = lstatSync(dirname(this.file));
    if (
      !root.isDirectory() ||
      root.isSymbolicLink() ||
      (process.platform !== 'win32' && (root.mode & 0o022) !== 0)
    )
      deny('host policy root is unsafe.');
    // Like the owner/user stores, policy state must not follow a planted link or
    // become readable by other OS users on POSIX. Project restores never own it.
    try {
      closeSync(openSync(this.file, 'wx', 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const before = lstatSync(this.file);
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.nlink !== 1 ||
      (process.platform !== 'win32' && (before.mode & 0o077) !== 0)
    )
      deny('policy database is linked or has unsafe permissions.');
    const db = new DatabaseSync(sqlitePath(this.file), { timeout: 5000 });
    try {
      const after = lstatSync(this.file);
      if (
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.nlink !== 1 ||
        !after.isFile() ||
        after.isSymbolicLink()
      )
        deny('policy database changed during open.');
      db.exec(`CREATE TABLE IF NOT EXISTS host_policy(project TEXT PRIMARY KEY, revision INTEGER NOT NULL, policy TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS host_audit(id INTEGER PRIMARY KEY, project TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, operation TEXT NOT NULL, target TEXT NOT NULL, allowed INTEGER NOT NULL, result TEXT NOT NULL) STRICT;`);
      return work(db);
    } finally {
      db.close();
    }
  }
  read(project: string) {
    return this.withDb((db) => {
      const row = db
        .prepare('SELECT revision,policy FROM host_policy WHERE project=?')
        .get(project);
      return {
        revision: Number(row?.revision ?? 0),
        policy: row ? hostPolicySchema.parse(JSON.parse(String(row.policy))) : empty(),
      };
    });
  }
  write(project: string, revision: number, policy: HostPolicy, actor: string) {
    let normalized: HostPolicy;
    try {
      normalized = canonicalPolicy(policy);
    } catch (error) {
      throw new StorageError(
        '外部アクセス許可を確認してください: ' +
          (error instanceof Error ? error.message : 'invalid policy'),
        422,
      );
    }
    return this.withDb((db) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db.prepare('SELECT revision FROM host_policy WHERE project=?').get(project);
        if (Number(row?.revision ?? 0) !== revision)
          throw new StorageError('許可リストが別の画面で変更されました。再読込してください。', 409);
        db.prepare(
          'INSERT INTO host_policy VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET revision=excluded.revision,policy=excluded.policy',
        ).run(project, revision + 1, JSON.stringify(normalized));
        db.prepare(
          'INSERT INTO host_audit(project,at,actor,operation,target,allowed,result) VALUES(?,?,?,?,?,?,?)',
        ).run(
          project,
          new Date().toISOString(),
          actor,
          'policy.update',
          '',
          1,
          'revision ' + (revision + 1),
        );
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return { revision: revision + 1, policy: normalized };
    });
  }
  audit(
    project: string,
    actor: string,
    operation: string,
    target: string,
    allowed: boolean,
    result: string,
  ) {
    this.withDb((db) =>
      db
        .prepare(
          'INSERT INTO host_audit(project,at,actor,operation,target,allowed,result) VALUES(?,?,?,?,?,?,?)',
        )
        .run(
          project,
          new Date().toISOString(),
          actor,
          operation,
          target.slice(0, 2048),
          allowed ? 1 : 0,
          result.slice(0, 2048),
        ),
    );
  }
  /** Read-only help delivery shares browseFile's exact folder/destination policy.
   * No programs, implicit browser launches or network fetches are introduced. */
  help(project: string, actor: string, target: string) {
    try {
      const { policy } = this.read(project);
      if (/^https?:/i.test(target)) {
        const url = new URL(target);
        if (url.username || url.password || !safeText(target)) deny('unsafe help URL.');
        if (!policy.destinations.includes(url.origin)) deny('destination is not allowlisted.');
        this.audit(project, actor, 'help', target, true, 'browser link');
        return { kind: 'external' as const, url: url.href };
      }
      const file = fileBytes(policy, target);
      this.audit(project, actor, 'help', target, true, 'document read');
      return { kind: 'file' as const, ...file };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'help access failed';
      this.audit(project, actor, 'help', target, false, message);
      throw new StorageError(message, 422);
    }
  }
  history(project: string) {
    return this.withDb((db) =>
      db
        .prepare('SELECT * FROM host_audit WHERE project=? ORDER BY id DESC LIMIT 100')
        .all(project),
    );
  }
}

type Context = {
  policy: HostAccessPolicy;
  project: string;
  present?: (item: HostPresentation) => void;
  presenters?: { present: (item: HostPresentation) => void; authorize?: () => void }[];
  guards?: (() => void)[];
};
const contexts = new WeakMap<DatabaseSync, Context>();
export function bindHostProject(db: DatabaseSync, policy: HostAccessPolicy, project: string) {
  contexts.set(db, { policy, project });
}
export function presentHostAccess(
  db: DatabaseSync,
  present: (item: HostPresentation) => void,
  authorize?: () => void,
) {
  const context = contexts.get(db);
  if (!context) return () => {};
  const entry = { present, authorize };
  const presenters = (context.presenters ??= []);
  presenters.push(entry);
  context.present = present;
  return () => {
    const index = presenters.indexOf(entry);
    if (index >= 0) presenters.splice(index, 1);
    context.present = presenters.at(-1)?.present;
  };
}
/** A common execution adds its cancellation/frame guard without replacing the
 * session-owned presentation channel. Closed children therefore retain notices. */
export function guardHostAccess(db: DatabaseSync, authorize: () => void) {
  const context = contexts.get(db);
  if (!context) return () => {};
  const guards = (context.guards ??= []);
  guards.push(authorize);
  return () => {
    const index = guards.lastIndexOf(authorize);
    if (index >= 0) guards.splice(index, 1);
  };
}
function fileBytes(policy: HostPolicy, input: string, db?: DatabaseSync) {
  if (db && input.startsWith(webProjectRoot + '/')) {
    const file = readWorkspaceFile(db, input);
    return { name: file.path.split('/').at(-1)!, bytes: file.bytes };
  }
  const path = input.startsWith('file:') ? fileURLToPath(input) : input;
  if (!isAbsolute(path) || !safeText(path)) deny('an absolute file path is required.');
  if (!policy.folders.some((folder) => hostPathLexicallyWithin(folder, path)))
    deny('file is outside the allowed folders.');
  const real = realpathSync(path);
  const inside = policy.folders.some((folder) => hostPathWithin(folder, real));
  if (!inside) deny('file is outside the allowed folders.');
  const info = statSync(real);
  if (!info.isFile() || info.size > 8 * 1024 * 1024) deny('file must be regular and at most 8 MB.');
  const fd = openSync(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd);
    if (
      opened.dev !== info.dev ||
      opened.ino !== info.ino ||
      realpathSync(path) !== real ||
      opened.size > 8 * 1024 * 1024
    )
      deny('file changed during authorization.');
    // A concurrently growing file must not make readFileSync allocate unbounded
    // memory after the size check. Read at most the checked size plus one byte.
    const buffer = Buffer.alloc(opened.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, length);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd);
    if (length !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs)
      deny('file changed during delivery.');
    return { name: basename(real), bytes: Buffer.from(buffer.subarray(0, length)) };
  } finally {
    closeSync(fd);
  }
}

export const regulatedSessionMethods: readonly string[] = Object.freeze([
  'executeProgram',
  'browseFile',
  'editFile',
  'sendMail',
  'requestWebService',
  'createWebServiceRequest',
  'getAddressFromZipNo',
]);

/** One synchronous host adapter also serves synchronous table/evaluator rules. SMTP runs in
 * a bounded isolated Node child so no synchronous VM can deadlock the server event loop on I/O. */
export function hostOperation(
  db: DatabaseSync,
  document: ModelDocument,
  actor: string,
  operation: string,
  args: unknown[],
  // Host-only test dependency; the Session bridge never supplies this argument.
  resolver?: HttpResolver,
): string | null {
  assertOfferAllowsIndependentWrite(db, operation);
  const context = contexts.get(db);
  const zipLookup = operation === 'getAddressFromZipNo';
  let target = ['requestWebService', 'createWebServiceRequest', 'getAddressFromZipNo'].includes(
    operation,
  )
    ? ''
    : String(args[0] ?? '');
  let authorized = false;
  try {
    if (!context) deny('no host policy is bound to this project.');
    context.guards?.at(-1)?.();
    context.presenters?.at(-1)?.authorize?.();
    const { policy } = context.policy.read(context.project);
    if (zipLookup || operation === 'requestWebService' || operation === 'createWebServiceRequest') {
      // Session.java:3546–3548: only a nonempty IP activates the proxy, not a port alone.
      // S27 has no proxy transport; never silently bypass an active system proxy.
      if (zipLookup && document.attributes.ProxyIP)
        throw new Error('設定されたProxyには未対応です。住所検索を実行していません。');
      if (zipLookup && typeof args[0] !== 'string')
        throw new Error('郵便番号は文字列で指定してください。');
      const zip = zipLookup ? String(args[0]) : '';
      let status = 0;
      // Only the origin enters the audit: query strings may contain application secrets.
      target = '';
      const response = httpRequest(
        zipLookup
          ? {
              uri: zipAddressUrl + 'zn=' + encodeURIComponent(zip.replaceAll('-', '')),
              xmlResponse: true,
              discardErrorBody: true,
            }
          : { uri: args[0], encoding: args[1], parameters: args[2], headers: args[3] },
        operation === 'createWebServiceRequest',
        (origin) => {
          target = origin;
          authorized = false;
          context.guards?.at(-1)?.();
          context.presenters?.at(-1)?.authorize?.();
          const current = context.policy.read(context.project).policy;
          if (!current.destinations.includes(origin)) deny('HTTP destination is not allowlisted.');
          authorized = true;
          context.policy.audit(context.project, actor, operation, origin, true, 'request');
          return current.destinations;
        },
        resolver,
        zipLookup
          ? (value) => {
              status = value;
              return value < 400;
            }
          : undefined,
      );
      context.policy.audit(context.project, actor, operation, target, true, 'completed');
      return zipLookup
        ? status >= 400
          ? ''
          : zipAddressResponse(response, zip, (message) => context.present?.({ message }))
        : response;
    }
    if (operation === 'executeProgram') {
      const tokens = target.trim().split(/[ \t\n\r\f]+/);
      const command = tokens.shift()!;
      const grant = policy.programs.map(programGrant).find((item) => item.command === command);
      if (!grant) deny('program is not allowlisted.');
      const program = grant.executable;
      if (realpathSync(program) !== program) deny('the allowlisted program path changed.');
      authorized = true;
      context.policy.audit(context.project, actor, operation, program, true, 'started');
      const env = Object.fromEntries(
        ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'HOME'].flatMap((key) =>
          process.env[key] ? [[key, process.env[key]!]] : [],
        ),
      );
      const result = spawnSync(program, tokens, {
        shell: false,
        timeout: 3000,
        killSignal: 'SIGKILL',
        maxBuffer: 256 * 1024,
        windowsHide: true,
        env,
        encoding: 'utf8',
      });
      if (result.error || result.signal)
        throw new Error(
          'Program failed: ' +
            ((result.error as NodeJS.ErrnoException | undefined)?.code ??
              result.signal ??
              'unknown failure'),
        );
      context.policy.audit(
        context.project,
        actor,
        operation,
        program,
        true,
        'completed (exit ' + result.status + ')',
      );
      return result.stdout.replace(/\r\n|\r/g, '\n').replace(/\n$/, '');
    }
    if (operation === 'browseFile' || operation === 'editFile') {
      if (!target) throw new Error('File name not specified.');
      if (!context.present) deny('browser delivery requires an active function execution.');
      if (/^https?:/i.test(target)) {
        const url = new URL(target);
        if (url.username || url.password || !policy.destinations.includes(url.origin))
          deny('browser destination is not allowlisted.');
        authorized = true;
        context.policy.audit(context.project, actor, operation, url.origin, true, 'browser link');
        context.present({ url: url.href });
      } else {
        const file = fileBytes(policy, target, db);
        authorized = true;
        context.policy.audit(
          context.project,
          actor,
          operation,
          target,
          true,
          'browser download (no server launch/write-back)',
        );
        context.present(file);
      }
      return null;
    }
    if (operation === 'sendMail') {
      if (![5, 8].includes(args.length)) throw new Error('sendMail requires 5 or 8 arguments.');
      const text = args.map(String);
      const [from, to, cc, subject, body, file = '', name = '', charset = ''] = text;
      const host = document.attributes.SmtpHost ?? '';
      const port = Number(document.attributes.SmtpPort || 25);
      target = `smtp://${isIP(host) === 6 ? '[' + host + ']' : host}:${port}`;
      if (
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        !host ||
        !safeText(host) ||
        !policy.destinations.includes(destination(target))
      )
        deny('SMTP destination is not allowlisted.');
      const attachment = file ? fileBytes(policy, file, db) : undefined;
      const mail = mailMessage(
        from!,
        to!,
        cc!,
        subject!,
        body!,
        charset,
        attachment ? { ...attachment, name: name || attachment.name } : undefined,
      );
      authorized = true;
      context.policy.audit(context.project, actor, operation, target, true, 'sending');
      smtpSend({
        host,
        port,
        user: document.attributes.SmtpUser ?? '',
        password: document.attributes.SmtpPassword ?? '',
        ...mail,
      });
      context.policy.audit(context.project, actor, operation, target, true, 'sent');
      return null;
    }
    deny('unknown host operation.');
  } catch (error) {
    if (
      ['requestWebService', 'createWebServiceRequest', 'getAddressFromZipNo'].includes(operation) &&
      error instanceof Error &&
      error.message.startsWith('HTTP address')
    )
      authorized = false;
    // Do not log passwords, message bodies, program arguments or SMTP replies (which
    // may echo AUTH). The user sees a bounded diagnostic, not secret transport state.
    const reason =
      operation === 'sendMail' && authorized
        ? error instanceof Error && /^SMTP rejected operation \(\d+\)\.$/.test(error.message)
          ? error.message
          : 'SMTP delivery failed or timed out.'
        : error instanceof Error
          ? error.message.slice(0, 512)
          : 'Host operation failed.';
    const message =
      operation === 'sendMail'
        ? `Sending mail with subject '${String(args[3] ?? '').slice(0, 200)}' failed.\n\n${reason}`
        : zipLookup
          ? (document.attributes.ProxyIP
              ? zipAddressUrl + zipMessages.FunctionMessage53
              : zipMessages.FunctionMessage65 + '\nWebでは設定を自動変更しません。') +
            '\n' +
            reason
          : reason;
    let feedbackUnavailable = false;
    try {
      context?.present?.({ message });
    } catch {
      // A revoked/expired/full presenter must never turn a non-throwing Session
      // host API into a rule exception. Preserve the failure in the owner audit.
      feedbackUnavailable = true;
    }
    try {
      context?.policy.audit(
        context.project,
        actor,
        operation,
        operation === 'sendMail' ? target : target.split(/\s/)[0]!,
        authorized,
        'failed: ' + reason + (feedbackUnavailable ? ' (notification unavailable)' : ''),
      );
    } catch {
      // Mandatory pre-effect auditing still fails closed above. A second failure
      // while recording that diagnostic cannot escape the API's failure return.
    }
    // Keep resource/terminal refusals distinct from native non-throwing
    // transport failures. VM host boundaries retain this branded identity even
    // if the guest catches the bridge exception or tries a subsequent commit.
    if (isTerminalHostError(error)) throw error;
    return operation === 'executeProgram' || zipLookup
      ? ''
      : operation === 'createWebServiceRequest'
        ? 'ERROR: ' + reason
        : null;
  }
}
