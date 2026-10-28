import { FunctionPreparation, grantedMenus, type ModelDocument } from '@xtea/model';

// Runtime-only documents are immutable applied snapshots, never Editor drafts.
// Weak ownership lets retired revisions/invocations be collected with their plans.
const preparations = new WeakMap<ModelDocument, FunctionPreparation>();
export function runtimePreparation(document: ModelDocument): FunctionPreparation {
  let preparation = preparations.get(document);
  if (!preparation) {
    preparation = new FunctionPreparation(document);
    preparations.set(document, preparation);
  }
  return preparation;
}
export type UserPreparationScope = {
  project: string;
  user: string;
  revision: number;
  /** Read only from a freshly validated server principal, never a client request. */
  menuGrant: unknown;
};
const userPreparations = new WeakMap<ModelDocument, Map<string, FunctionPreparation>>();
/** Separate selection and success maps even when applied definitions happen to
 * have the same IDs. Registry membership never authorizes execution. */
export function runtimeUserPreparation(document: ModelDocument, scope: UserPreparationScope) {
  if (!scope.project || !scope.user || !Number.isSafeInteger(scope.revision) || scope.revision < 1)
    throw new Error('Invalid authenticated preparation scope.');
  const menus = grantedMenus(document, scope.menuGrant);
  const key = JSON.stringify([
    scope.project,
    scope.user,
    scope.revision,
    menus.map((menu) => menu.id),
  ]);
  let cache = userPreparations.get(document);
  if (!cache) {
    cache = new Map();
    userPreparations.set(document, cache);
  }
  let preparation = cache.get(key);
  if (!preparation) {
    preparation = new FunctionPreparation(document, menus);
    // Bound per applied document; eviction never changes a grant or session.
    if (cache.size >= 1000) cache.delete(cache.keys().next().value!);
    cache.set(key, preparation);
  }
  return preparation;
}

export function runtimeFunction(
  document: ModelDocument,
  functionId: string,
  preparation?: FunctionPreparation,
) {
  return (preparation ?? runtimePreparation(document)).resolve(functionId);
}
