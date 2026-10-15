import type { ApplicationDefinition, ModelDocument } from './application';

/** Web extension: stored with the draft; only the applied document may supply this at launch. */
export function launchFunction(document: ModelDocument): { id: string; error?: string } {
  const id = document.attributes.WebStartFunction ?? '';
  if (id && document.functions.filter((fn) => fn.id === id).length !== 1)
    return {
      id,
      error: `起動機能 ${id} が有効定義に一意に存在しません。編集に戻って修正・適用してください。`,
    };
  return { id };
}

export function relatedDesigns(definition: ApplicationDefinition, runtimeDocument: string) {
  return definition.mappings.flatMap((mapping, index) => {
    if (mapping.runtimeDocument !== runtimeDocument) return [];
    const runtime = definition.documents.filter((doc) => doc.id === runtimeDocument);
    const designs = definition.documents.filter((doc) => doc.id === mapping.designDocument);
    const design = designs.length === 1 ? designs[0] : undefined;
    const valid =
      runtime.length === 1 &&
      runtime[0]!.kind === 'runtime' &&
      runtime[0]!.tables.filter((table) => table.id === mapping.runtimeId).length === 1 &&
      designs.length === 1 &&
      design?.kind === 'design' &&
      design.tables.filter((table) => table.id === mapping.designId).length === 1;
    return [
      {
        index,
        mapping,
        design,
        status: !valid ? 'missing' : mapping.confirmed ? 'confirmed' : 'unconfirmed',
      } as const,
    ];
  });
}
