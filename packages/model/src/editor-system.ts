import { z } from 'zod';
import { isNativeXmlText } from './native-definitions';
import { isNativeXmlName } from './native-xml';
import { decodeLegacyEol } from './system-content';
import type { ModelDocument } from './application';
import type { XmlNode } from './legacy';
import { liveDefinitionSourceTree } from './definition-source';
import { isDateEditCode } from './edit-codes';

// Editor 1.3.36 Editor.java 16284-16445, 19864-20065; SubDB and PrintFont
// are System children, not comma-separated System attributes.
export const systemFields = {
  database: ['DatabaseName', 'DatabaseUser', 'DatabasePassword', 'AppServerName', 'DBCP'],
  control: [
    'VariantsTable',
    'UserTable',
    'UserFilterValueTable',
    'NumberingTable',
    'UserVariantsTable',
    'SessionTable',
    'SessionDetailTable',
    'TaxTable',
    'CalendarTable',
    'ExchangeRateAnnualTable',
    'ExchangeRateMonthlyTable',
  ],
  files: ['ImageFileFolder', 'WelcomePageURL', 'OutputFolder', 'LogFileFolder', 'LoggingSize'],
  startup: [
    'AutoConnectToEdit',
    'SkipModuleCheck',
    'SkipPreload',
    'DateFormat',
    'SystemFont',
    'HashFormat',
    'EditorUser',
    'EditorUserPassword',
    'DriverVMOptions',
  ],
  network: [
    'ProxyIP',
    'ProxyPort',
    'SmtpHost',
    'SmtpPort',
    'SmtpUser',
    'SmtpPassword',
    'SmtpAdminEmail',
  ],
} as const;
export function setEditorExtensionAttribute(document: ModelDocument, name: string, value: string) {
  const managed = [
    'Name',
    'ID',
    'Version',
    'Descriptions',
    'Remarks',
    'RefFiles',
    'DocFileFormat',
    'FormatVersion',
    'CurrencyTable',
    'CurrencyDetailTable',
    'LoginScript',
    'ScriptFunctions',
    ...Object.values(systemFields).flat(),
  ];
  if (
    document.kind !== 'runtime' ||
    !isNativeXmlName(name) ||
    name.length > 128 ||
    name.includes(':') ||
    managed.includes(name) ||
    /^xml/i.test(name) ||
    (!Object.hasOwn(document.attributes, name) && !name.startsWith('x-')) ||
    !isNativeXmlText(value) ||
    value.length > 2000000
  )
    throw new Error('保持済みの拡張属性または x- で始まる新規属性を指定してください。');
  return { ...document, attributes: { ...document.attributes, [name]: value } };
}

export const credentialFields = [
  'DatabasePassword',
  'EditorUserPassword',
  'SmtpPassword',
  'Password',
] as const;
export const systemChildSchema = z
  .object({
    id: z.string().min(1).max(128),
    sourceId: z.string().max(256).optional(),
    attributes: z.record(z.string().max(128), z.string().max(2_000_000)),
  })
  .strict();
export const editorSystemSchema = z
  .object({
    format: z.literal(1),
    subDBs: z.array(systemChildSchema).max(2000),
    printFonts: z.array(systemChildSchema).max(2000),
  })
  .strict();
export type EditorSystem = z.infer<typeof editorSystemSchema>;
export type SystemChild = z.infer<typeof systemChildSchema>;
export function editorSystemOf(document: ModelDocument): EditorSystem {
  if (document.editorSystem) return document.editorSystem;
  if (!document.sourceTree) return { format: 1, subDBs: [], printFonts: [] };
  const root = JSON.parse(document.sourceTree) as XmlNode;
  const children = (kind: string): SystemChild[] =>
    root.children
      .filter((node) => node.name === kind)
      .map((node) => ({
        id: node.attributes.ID || `source:${node.id}`,
        sourceId: node.id,
        attributes: { ...node.attributes },
      }));
  return { format: 1, subDBs: children('SubDB'), printFonts: children('PrintFont') };
}
export function editorSystemFromTree(root: XmlNode): EditorSystem {
  return editorSystemOf({ sourceTree: JSON.stringify(root) } as ModelDocument);
}
const validId = /^[A-Za-z0-9_-]{1,128}$/;
export function systemEditError(document: ModelDocument): string | undefined {
  const text = (value: string) => isNativeXmlText(value) && value.length <= 2_000_000;
  if (
    !text(document.name) ||
    !text(document.attributes.Remarks ?? '') ||
    Object.values(document.attributes).some((value) => !text(value))
  )
    return '無効なXML文字または長すぎる設定値です。';
  for (const [label, entries] of [
    ['サブDB', editorSystemOf(document).subDBs],
    ['印刷フォント', editorSystemOf(document).printFonts],
  ] as const) {
    const seen = new Set<string>();
    for (const entry of entries) {
      const id = entry.attributes.ID ?? entry.id;
      if (!validId.test(id) || seen.has(id)) return `${label}: IDが無効または重複しています。`;
      seen.add(id);
      if (Object.values(entry.attributes).some((value) => !text(value)))
        return `${label}: 無効なXML文字です。`;
    }
  }
  const ids = new Set<string>();
  for (const group of document.groups) {
    if (
      !text(group.name) ||
      group.name.length > 240 ||
      document.diagrams.some(
        (diagram) =>
          diagram.id === group.id &&
          Object.values(diagram.attributes).some((value) => !text(value)),
      )
    )
      return 'サブシステム名または説明が無効です。';
    if (!validId.test(group.id) || ids.has(group.id))
      return 'サブシステムIDが無効または重複しています。';
    ids.add(group.id);
  }
  for (const key of ['LoggingSize', 'ProxyPort', 'SmtpPort'] as const) {
    const value = document.attributes[key];
    if (
      value &&
      !(key === 'LoggingSize'
        ? /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
        : /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535)
    )
      return `${key}: 数値が無効です。`;
  }
  if (!isDateEditCode(document.attributes.DateFormat ?? ''))
    return 'DateFormat: 日付の表示形式を確認してください。';
  const hash = document.attributes.HashFormat;
  if (
    hash &&
    !/^(MD2|MD5|SHA-1|SHA|SHA1|SHA-256|SHA-384|SHA-512);[1-9]\d*;(true|false)$/.test(hash)
  )
    return 'HashFormat: アルゴリズム;回数;ソルト(true/false)を指定してください。';
  return undefined;
}
export function addSubsystem(
  document: ModelDocument,
  id: string,
  name: string,
): ModelDocument | null {
  if (
    !validId.test(id) ||
    document.groups.some((group) => group.id === id) ||
    document.diagrams.some((diagram) => diagram.id === id) ||
    !isNativeXmlText(name) ||
    name.length > 240
  )
    return null;
  return {
    ...document,
    groups: [...document.groups, { id, name }],
    diagrams: [
      ...document.diagrams,
      { id, name, nodes: [], relations: [], attributes: { ID: id, Name: name, Remarks: '' } },
    ],
  };
}
export function removeSubsystem(document: ModelDocument, id: string): ModelDocument | null {
  if (
    document.tables.some((table) => table.group === id) ||
    document.functions.some((fn) => fn.group === id)
  )
    return null;
  const diagram = document.diagrams.find((item) => item.id === id);
  if (diagram && (diagram.nodes.length || diagram.relations.length)) return null;
  if (document.sourceTree) {
    try {
      const root = JSON.parse(document.sourceTree) as XmlNode;
      const sources = root.children.filter(
        (node) => node.name === 'Subsystem' && node.attributes.ID === id,
      );
      if (sources.length > 1 || sources.some((node) => node.children.length > 0)) return null;
    } catch {
      return null;
    }
  }
  return {
    ...document,
    groups: document.groups.filter((item) => item.id !== id),
    diagrams: document.diagrams.filter((item) => item.id !== id),
  };
}
export function assignSubsystem(
  document: ModelDocument,
  kind: 'table' | 'function',
  id: string,
  group: string,
): ModelDocument | null {
  if (group && !document.groups.some((entry) => entry.id === group)) return null;
  const list = kind === 'table' ? document.tables : document.functions;
  if (list.filter((entry) => entry.id === id).length !== 1) return null;
  return {
    ...document,
    [kind === 'table' ? 'tables' : 'functions']: list.map((entry) =>
      entry.id === id
        ? { ...entry, group, attributes: { ...entry.attributes, SubsystemID: group } }
        : entry,
    ),
  };
}
/** Shared deletion protection; callers supply the candidate and the final dependency graph. */
export function canRemoveSystemChild(
  document: ModelDocument,
  kind: 'subDBs' | 'printFonts',
  entry: SystemChild,
): boolean {
  const nativeId = entry.attributes.ID ?? entry.id;
  if (kind === 'subDBs' && document.tables.some((table) => table.attributes.DB === nativeId))
    return false;
  if (kind === 'printFonts') {
    // Phrases can be retained only in the source tree, but Web-created Function
    // attributes (including XF390 TableFontID) can exist without any sourceTree.
    // Check both authorities; never infer safety from the presence of provenance.
    const references = (value: unknown): boolean => {
      if (!value || typeof value !== 'object') return false;
      if (Array.isArray(value)) return value.some(references);
      const record = value as Record<string, unknown>;
      if (record.attributes && typeof record.attributes === 'object') {
        const attributes = record.attributes as Record<string, unknown>;
        if (attributes.FontID === nativeId || attributes.TableFontID === nativeId) return true;
      }
      return Object.entries(record).some(
        ([key, child]) => key !== 'attributes' && references(child),
      );
    };
    if (references([document.tables, document.functions, document.menus, document.diagrams]))
      return false;
    if (document.sourceTree) {
      try {
        const root = liveDefinitionSourceTree(document, JSON.parse(document.sourceTree) as XmlNode);
        const used = (node: XmlNode): boolean =>
          node.attributes.FontID === nativeId ||
          node.attributes.TableFontID === nativeId ||
          node.children.some(used);
        if (used({ ...root, children: root.children.filter((node) => node.name !== 'PrintFont') }))
          return false;
      } catch {
        return false;
      }
    }
  }
  if (document.sourceTree) {
    try {
      const root = JSON.parse(document.sourceTree) as XmlNode;
      const source = root.children.find((node) => node.id === entry.sourceId);
      if (
        entry.sourceId &&
        (!source ||
          source.children.length ||
          source.text.trim() ||
          source.content?.some((part) => typeof part !== 'string' || part.trim()))
      )
        return false;
    } catch {
      return false;
    }
  }
  return true;
}
export function removeSystemChild(
  document: ModelDocument,
  kind: 'subDBs' | 'printFonts',
  id: string,
): ModelDocument | null {
  const entry = editorSystemOf(document)[kind].find((item) => item.id === id);
  if (!entry || !canRemoveSystemChild(document, kind, entry)) return null;
  return {
    ...document,
    editorSystem: {
      ...editorSystemOf(document),
      [kind]: editorSystemOf(document)[kind].filter((item) => item.id !== id),
    },
  };
}
export function systemDescription(document: ModelDocument): string {
  return decodeLegacyEol(document.attributes.Remarks ?? '');
}
