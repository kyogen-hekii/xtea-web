import { type ProjectStore } from '@xtea/storage';

/** Shared with the assets resolver/download semantics. Owner authorization belongs
 * to the enclosing API; never interpret saved references as OS paths or fetch URLs. */
export function readProjectResource(store: ProjectStore, project: string, reference: string) {
  return store.projectAsset(project, reference);
}
