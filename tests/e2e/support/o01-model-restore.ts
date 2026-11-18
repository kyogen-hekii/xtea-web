import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import type { ApplicationState } from '@xtea/model';
import { e2eDataRoot } from './data-root';
import { observeBusiness } from './o01-observe';
import { expect, type Page } from './runtime-test';

export type Journey = 'authored' | 'native';
type RestoreHandoff = {
  original: string;
  restored: string;
  saved: ApplicationState;
  baseline: ReturnType<typeof observeBusiness>;
};

export async function readModelApplication(page: Page, id: string): Promise<ApplicationState> {
  const response = await page.request.get(`/api/projects/${id}/application`);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

export function snapshotFor(saved: ApplicationState) {
  const document = saved.definition.documents.find((doc) => doc.id === saved.activeDocument);
  if (!document) throw Error('Journey needs a persisted active runtime document');
  return (id: string) =>
    observeBusiness(
      id,
      document.id,
      document.tables.map((item) => item.id),
    );
}

function restoreFile(journey: Journey) {
  return resolve(e2eDataRoot(), `o01-model-${journey}-restore.bin`);
}

export function recordRestore(journey: Journey, handoff: RestoreHandoff) {
  // Restore retains the project name. Pass both UUIDs and the exact pre-backup
  // baseline to the next worker, not a browser page or a global variable.
  writeFileSync(restoreFile(journey), serialize(handoff), { flag: 'wx' });
}

export async function readCommittedRestore(page: Page, journey: Journey) {
  const { original, restored, saved, baseline } = deserialize(
    readFileSync(restoreFile(journey)),
  ) as RestoreHandoff;
  expect(restored).not.toBe(original);
  expect(await readModelApplication(page, original)).toEqual(saved);
  expect(await readModelApplication(page, restored)).toEqual(saved);
  const snapshot = snapshotFor(saved);
  expect(snapshot(restored)).toEqual(baseline);
  expect(snapshot(original)).toEqual(baseline);
  return { original, restored, snapshot, baseline };
}
