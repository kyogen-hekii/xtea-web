import { editorSystemOf, type ModelDocument, type ModelField } from '@xtea/model';
import { webProjectRoot } from './application-system-variants';
import { terminalHostError } from './errors';
import { workspacePath, workspaceURI } from './workspace-files';

export const sessionTableMethods = [
  'getTableName',
  'getFieldName',
  'getFieldType',
  'getFieldSize',
  'getFieldDecimal',
  'compressTable',
  'copyTableRecords',
];

export function sessionTableApi(document: ModelDocument) {
  const table = (id: unknown) => document.tables.find((table) => table.id === id);
  const field = (t: unknown, id: unknown) => table(t)?.fields.find((field) => field.id === id);
  const digits = (
    f: ModelField | undefined,
    attribute: 'Size' | 'Decimal',
    key: 'size' | 'scale',
  ) => {
    if (!f) return '';
    const raw = f.attributes[attribute];
    // Prefer untouched native lexical spelling, but not stale raw values after
    // an edit to the canonical field. The native getter itself returns String.
    return raw !== undefined && (Number(raw) === f[key] || (raw === '' && f[key] === 0))
      ? raw
      : String(f[key]);
  };
  return {
    getTableName: (id: unknown) => table(id)?.name ?? '',
    getFieldName: (t: unknown, id: unknown) => field(t, id)?.name ?? '',
    getFieldType: (t: unknown, id: unknown) => {
      const f = field(t, id);
      return f?.attributes.Type?.trim().toUpperCase() === f?.type &&
        f?.attributes.Type !== undefined
        ? f.attributes.Type
        : (f?.type ?? '');
    },
    getFieldSize: (t: unknown, id: unknown) => digits(field(t, id), 'Size', 'size'),
    getFieldDecimal: (t: unknown, id: unknown) => digits(field(t, id), 'Decimal', 'scale'),
    compressTable: () => {
      // The original invokes the per-table Derby storage-engine procedure.
      // SQLite VACUUM is database-wide and cannot run in the Session transaction.
      throw terminalHostError(
        new Error('compressTable: Derbyの表単位圧縮はSQLiteでは実行できません。'),
      );
    },
    copyTableRecords: () => {
      throw terminalHostError(
        new Error(
          'copyTableRecords: このスクリプトの実行位置では表複写のトランザクションを管理できません。',
        ),
      );
    },
  };
}

/** Session.HTML:35–56. Both QuickJS bridges use the same bean-property aliases. */
export const sessionMetadataProperties = {
  databaseName: 'getDatabaseName',
  databaseUser: 'getDatabaseUser',
  databasePassword: 'getDatabasePassword',
  fileFolder: 'getFileFolder',
  fileName: 'getFileName',
  imageFileFolder: 'getImageFileFolder',
  logFileFolder: 'getLogFileFolder',
  outputFolder: 'getOutputFolder',
  adminEmail: 'getAdminEmail',
  dateFormat: 'getDateFormat',
  systemFont: 'getSystemFont',
  appServerName: 'getAppServerName',
  subDBListSize: 'getSubDBListSize',
  status: 'getStatus',
} as const;

function unavailable(name: string): never {
  throw terminalHostError(new Error(`WebではSession.${name}を利用できません。`));
}

// Desktop paths/JDBC URLs can carry credentials or identify host files. Web
// returns logical names only: these are not connection strings or authorities.
export function sessionMetadata(document: ModelDocument) {
  const subDBs = () => editorSystemOf(document).subDBs;
  const folder = (key: string, fallback: string, trailing = true) => {
    const configured = document.attributes[key];
    if (!configured) return fallback;
    try {
      const path = workspacePath(configured.replace(/^<CURRENT>(?=[/\\]|$)/, webProjectRoot), true);
      return (path ? workspaceURI(path) : webProjectRoot) + (trailing ? '/' : '');
    } catch {
      return unavailable(key); // Never echo a native location or embedded credentials.
    }
  };
  return {
    getStatus: () => 'ACT',
    getDatabaseName: () => 'xtea://database/main',
    getDatabaseUser: () => unavailable('databaseUser'),
    getDatabasePassword: () => unavailable('databasePassword'),
    getFileFolder: () => webProjectRoot,
    getFileName: () => workspaceURI(`definitions/${encodeURIComponent(document.id)}.xeaf`),
    getImageFileFolder: () => folder('ImageFileFolder', webProjectRoot + '/'),
    getLogFileFolder: () => folder('LogFileFolder', workspaceURI('log') + '/'),
    getOutputFolder: () => folder('OutputFolder', '', false),
    getAdminEmail: () => document.attributes.SmtpAdminEmail ?? '',
    getDateFormat: () => document.attributes.DateFormat ?? '',
    getSystemFont: () => document.attributes.SystemFont || 'SanSerif',
    getAppServerName: () => (document.attributes.AppServerName ? unavailable('appServerName') : ''),
    getSubDBListSize: () => subDBs().length,
    getSubDBName: (index: unknown) => {
      const entries = subDBs();
      const sub =
        typeof index === 'string'
          ? entries.find((db) => db.id === index)
          : typeof index === 'number' && Number.isInteger(index) && index >= 0
            ? entries[index]
            : undefined;
      if (!sub) throw new Error('Session.getSubDBName: サブDBの番号またはIDを確認してください。');
      return `xtea://database/sub/${encodeURIComponent(sub.id)}`;
    },
    getSubDBUser: () => unavailable('getSubDBUser'),
    getSubDBPassword: () => unavailable('getSubDBPassword'),
  };
}

export const sessionMetadataMethods = [
  ...Object.values(sessionMetadataProperties),
  'getSubDBName',
  'getSubDBUser',
  'getSubDBPassword',
] as const;
