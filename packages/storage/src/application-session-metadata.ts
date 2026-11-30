import { editorSystemOf, type ModelDocument } from '@xtea/model';
import { webProjectRoot } from './application-system-variants';
import { terminalHostError } from './errors';
import { workspacePath, workspaceURI } from './workspace-files';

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
    getSystemProperty: () => unavailable('getSystemProperty'),
    setUserAttribute: () => unavailable('setUserAttribute'),
  };
}

export const sessionMetadataMethods = [
  ...Object.values(sessionMetadataProperties),
  'getSubDBName',
  'getSubDBUser',
  'getSubDBPassword',
  'getSystemProperty',
  'setUserAttribute',
] as const;
