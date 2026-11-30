import { applicationFromLegacy, importLegacyFiles, LegacyImportError } from '@xtea/legacy-import';
import { z } from 'zod';
import {
  assetPath,
  externalModelReferences,
  systemContentOf,
  tableIOUses,
  type ExternalModelInfo,
  type ExternalTableSource,
  type ExternalUsageReport,
} from '@xtea/model';
import { StorageError, type ProjectStore } from '@xtea/storage';
import { readProjectResource } from './project-resource';

function readModel(asset: ReturnType<typeof readProjectResource>) {
  if (!/\.xead$/i.test(asset.path))
    throw new StorageError('外部設計モデル（.xead）を指定してください。', 422);
  const { tree, original, document } = (() => {
    try {
      const { bundle, sources } = importLegacyFiles({
        name: 'External design model',
        files: [{ name: asset.path.split('/').at(-1)!, base64: asset.base64 }],
      });
      const { tree, document: original } = sources[0]!;
      return {
        tree,
        original,
        document: applicationFromLegacy(bundle, { [original.id]: tree }).documents[0]!,
      };
    } catch (error) {
      if (error instanceof z.ZodError)
        throw new StorageError('外部モデルの定義形式またはサイズが非対応です。', 422);
      throw error;
    }
  })();
  const info = {
    path: asset.path,
    sha256: original.sha256,
    name: document.name,
    tableCount: document.tables.length,
  };
  return { info, document, tree };
}

export function externalModel(
  store: ProjectStore,
  project: string,
  reference: string,
  tableId?: string,
): ExternalModelInfo | ExternalTableSource {
  const { info, document, tree } = readModel(readProjectResource(store, project, reference));
  if (!tableId) return info;
  const matches = document.tables.filter((table) => table.id === tableId);
  if (matches.length !== 1)
    throw new StorageError(`同期元のテーブルID ${tableId} が存在しないか曖昧です。`, 422);
  const table = matches[0]!;
  const node = tree.children.find((child) => child.id === table.sourceNodeId);
  if (
    !node ||
    node.attributes.ID !== tableId ||
    node.text.trim() ||
    node.children.some((child) => {
      if (child.name === 'TableKey' && !child.text.trim())
        return child.children.some(
          (part) => part.name !== 'TableKeyField' || part.children.length || part.text.trim(),
        );
      if (child.name === 'TableField') return child.children.length || child.text.trim();
      return !['Refer', 'Script'].includes(child.name);
    })
  )
    throw new StorageError('同期元に未対応のテーブル構造があります。変更していません。', 422);
  const ids = new Set(table.fields.map((field) => field.domainId));
  return {
    ...info,
    table: { ...table, scripts: [], references: [] },
    domains: document.domains?.entries.filter((domain) => ids.has(domain.id)) ?? [],
  };
}

/** CURRENT inside an attached .xead means its own logical folder, not that of
 * the owning Web design. Validate before composing paths (never walk '..'). */
function linkedPath(reference: string, parent?: string) {
  if (reference.length <= 1024) {
    const folder = parent?.slice(0, parent.lastIndexOf('/') + 1) ?? '';
    const path = assetPath(reference);
    if (path && folder.length + path.length <= 1024) return folder + path;
  }
  throw new StorageError('非対応または安全でない外部モデルのパスです。', 422);
}

export function externalTableUsage(
  store: ProjectStore,
  project: string,
  documentId: string,
  tableId: string,
): ExternalUsageReport {
  const { definition, revision } = store.application(project);
  const root = definition.documents.find((doc) => doc.id === documentId && doc.kind === 'design');
  if (!root) throw new StorageError('保存した設計モデルが見つかりません。', 404);
  const tables = root.tables.filter((table) => table.id === tableId);
  if (tables.length !== 1 || tables[0]!.id === `native:${tables[0]!.sourceNodeId}`)
    throw new StorageError('保存版のテーブルIDが存在しないか曖昧です。', 422);
  const source =
    store.get(project).template === 'legacy'
      ? store.legacy(project).documents.find((doc) => doc.kind === 'design' && doc.id === root.id)
      : undefined;
  const rootPath = source && assetPath(source.filename);
  const models = new Map<
    string,
    {
      parsed: ReturnType<typeof readModel>;
      parents: Set<string | undefined>;
      backlink?: string;
      count: number;
    }
  >();
  const diagnostics: string[] = [];
  const seen = new Set<string>();
  const maxVisits = 24;
  let attempts = 0;
  function walk(refs: string, parent?: string) {
    for (const ref of externalModelReferences(refs)) {
      if (attempts >= maxVisits) return;
      let path: string | undefined;
      try {
        path = linkedPath(ref, parent);
        const existing = models.get(path);
        if (existing) {
          existing.parents.add(parent);
          continue;
        }
        if (seen.has(path) || (rootPath && path === rootPath)) continue;
        seen.add(path);
        attempts++;
        const parsed = readModel(readProjectResource(store, project, path));
        const matches = parsed.document.tables.filter((table) => table.id === tableId);
        let backlink: string | undefined;
        const refBack = matches.length === 1 ? matches[0]!.attributes.SynchFile : undefined;
        if (refBack && refBack.toUpperCase() !== '*NONE') {
          try {
            backlink = linkedPath(refBack, path);
          } catch {
            diagnostics.push(`${path}: 参照先ファイルのパスを解析できません。`);
          }
        }
        models.set(path, { parsed, parents: new Set([parent]), backlink, count: matches.length });
        walk(systemContentOf(parsed.document).refFiles, path);
      } catch (error) {
        if (
          !(error instanceof LegacyImportError) &&
          !(error instanceof StorageError && [404, 422].includes(error.status))
        )
          throw error;
        if (!path) attempts++;
        diagnostics.push(`${parent ? `${parent} → ` : ''}${ref.slice(0, 160)}: ${error.message}`);
      }
    }
  }
  walk(systemContentOf(root).refFiles);
  if (attempts >= maxVisits)
    diagnostics.push(
      `参照先が探索上限（${maxVisits}件）に達しました。未確認の参照がある場合があります。`,
    );
  const confirmed = new Set<string>();
  let grew: boolean;
  do {
    grew = false;
    for (const [path, model] of models) {
      if (!model.backlink || confirmed.has(path)) continue;
      const parent = [...model.parents].some((value) =>
        value === undefined
          ? model.backlink === rootPath
          : model.backlink === value && confirmed.has(value),
      );
      if (parent) {
        confirmed.add(path);
        grew = true;
      }
    }
  } while (grew);
  return {
    revision,
    diagnostics,
    models: [...models].map(([path, { parsed, parents, backlink, count }]) => {
      const linkage =
        count > 1
          ? 'ambiguous'
          : confirmed.has(path)
            ? 'linked'
            : backlink &&
                [...parents].every(
                  (value) => (value ?? rootPath) && (value ?? rootPath) !== backlink,
                )
              ? 'different'
              : 'unverified';
      const rows =
        linkage === 'different' || linkage === 'ambiguous'
          ? []
          : tableIOUses(parsed.document, tableId);
      const uses = rows.flatMap((row) => {
        if (row.owners.length !== 1) {
          if (diagnostics.length < maxVisits * 2)
            diagnostics.push(`${path}: 所属機能が曖昧な入出力を表示していません。`);
          return [];
        }
        const fn = parsed.document.functions[row.owners[0]!]!;
        return [
          {
            functionId: fn.id,
            functionName: fn.name,
            ioId: row.io.attributes.ID ?? '',
            crud: row.operations,
          },
        ];
      });
      return { path, name: parsed.info.name, linkage, uses };
    }),
  };
}
