import { modelDomainSchema, type ModelDocument, type ModelDomain } from './application';
import type { XmlNode } from './legacy';
import { assertNativeXmlTree } from './native-xml';

/** Import and read-through recovery must project the same native dictionary, without inventing
 * identity from a physical type or dropping metadata not understood by this platform version. */
export function projectNativeDomain(node: XmlNode): ModelDomain {
  const number = (value: string | undefined, fallback: number) =>
    value !== undefined && Number.isFinite(Number(value)) ? Number(value) : fallback;
  return modelDomainSchema.parse({
    id: node.attributes.ID || `native:${node.id}`,
    sourceId: node.id,
    name: node.attributes.Name ?? '',
    type:
      node.attributes.BasicType === 'DATETIME'
        ? 'TIMESTAMP'
        : node.attributes.BasicType || 'VARCHAR',
    size: number(node.attributes.Length, 100),
    scale: number(node.attributes.Decimal, 0),
    sqlExpression: node.attributes.SQLExpression ?? '',
    attributes: { ...node.attributes },
  });
}

/** domains.format=1 is the authoritative projection marker, including an empty dictionary and
 * fields deliberately made individual. Only its absence permits pre-dictionary recovery. Reads
 * leave uncertain legacy content available; mutations/export request strict diagnostics instead
 * of converting unprojected native references into new individual export-only domains.
 * No historical revision, physical field value or immutable source tree is changed. */
export function hydrateDomainDictionary(document: ModelDocument, strict = false): ModelDocument {
  if (document.kind !== 'design' || document.domains || !document.sourceTree) return document;
  try {
    const root = JSON.parse(document.sourceTree) as XmlNode;
    assertNativeXmlTree(root);
    if (root.name !== 'System') throw new Error('Expected native System root');
    const entries = root.children
      .filter((node) => node.name === 'DataType')
      .map(projectNativeDomain);
    const tables = document.tables.map((table) => {
      const owner = table.sourceNodeId ?? table.templateSourceNodeId;
      const parents = root.children.filter(
        (node) =>
          node.name === 'Table' && (owner ? node.id === owner : node.attributes.ID === table.id),
      );
      if (parents.length !== 1) {
        if (
          parents.length ||
          owner ||
          table.fields.some(
            (field) => field.sourceNodeId || field.domainId || field.attributes.DataTypeID,
          )
        )
          throw new Error(`Table ${table.id}: missing or ambiguous source owner`);
        return table; // An unambiguously new Web table has no native references to recover.
      }
      return {
        ...table,
        fields: table.fields.map((field) => {
          const target = `${table.id}.${field.id}`;
          const originals = parents[0]!.children.filter(
            (node) =>
              node.name === 'TableField' &&
              (field.sourceNodeId
                ? node.id === field.sourceNodeId
                : document.fieldIdentityVersion !== 1 && node.attributes.ID === field.id),
          );
          if (originals.length !== 1) {
            if (
              originals.length ||
              field.sourceNodeId ||
              field.domainId ||
              field.attributes.DataTypeID
            )
              throw new Error(`Field ${target}: missing or ambiguous source identity`);
            return field;
          }
          const id = originals[0]!.attributes.DataTypeID ?? '';
          if (
            (field.attributes.DataTypeID ?? '') !== id ||
            (field.domainId && field.domainId !== id)
          )
            throw new Error(`Field ${target}: DataTypeID differs from native provenance`);
          if (!id) return field;
          const domains = entries.filter((domain) => domain.id === id);
          if (domains.length > 1) throw new Error(`Field ${target}: ambiguous DataType ${id}`);
          const domain = domains[0];
          if (
            domain &&
            (field.type !== domain.type ||
              field.size !== domain.size ||
              field.scale !== domain.scale)
          )
            throw new Error(`Field ${target}: physical type differs from native DataType ${id}`);
          // Unresolved native references stay unresolved and visible, never replaced by a guess.
          return { ...field, domainId: id };
        }),
      };
    });
    return { ...document, domains: { format: 1, entries }, tables };
  } catch (error) {
    if (strict)
      throw new Error(
        `Cannot recover pre-dictionary DataType provenance: ${String(error)}. Retain the canonical JSON or reimport the native source before editing/exporting domains.`,
      );
    return document;
  }
}
