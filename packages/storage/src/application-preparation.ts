import { FunctionPreparation, type ModelDocument } from '@xtea/model';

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
export function runtimeFunction(document: ModelDocument, functionId: string) {
  return runtimePreparation(document).resolve(functionId);
}
