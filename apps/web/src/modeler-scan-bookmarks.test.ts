import { expect, test } from 'vitest';
import {
  newDocument,
  newNativeDefinition,
  saveDesignFunction,
  modelerNativeStructure,
} from '@xtea/model';
import { modelerScanEditorTarget } from './modeler-scan-editor-target';
import {
  decodeScanBookmarks,
  markMissingScanBookmarks,
  scanBookmarkKey,
} from './modeler-scan-bookmarks';

test('jumps to the current function for a report owner after its parent changes', () => {
  let document = newDocument('design', 'd', 'Design');
  for (const ID of ['first', 'second'])
    document = saveDesignFunction(document, {
      ID,
      Name: ID,
      FunctionTypeID: '',
      Descriptions: '',
      DocFile: '',
    });
  const io = newNativeDefinition('IOSpool', 'function:first', { ID: '1' });
  document.nativeDefinitions!.entries.push(io);
  const target = { ...address, ids: [io.id] };
  expect(modelerScanEditorTarget(document, target)).toEqual({
    kind: 'Function',
    index: 0,
    io: io.id,
  });
  const moved = modelerNativeStructure(document, io.id, { functionId: 'second' });
  expect(modelerScanEditorTarget(moved, target)).toEqual({ kind: 'Function', index: 1, io: io.id });
});

const address = {
  collection: 'nativeDefinitions',
  native: 'IOSpool',
  ids: ['source:1'],
  attribute: '@Name',
};
test('stores stable project-scoped bookmarks and serializes missing slots without reviving reused IDs', () => {
  expect(scanBookmarkKey('same', 'one:two')).not.toBe(scanBookmarkKey('same:one', 'two'));
  const saved = decodeScanBookmarks(
    JSON.stringify({ 1: { address }, 0: { address }, 2: { address: {} } }),
  );
  expect(saved[1]?.address).toEqual(address);
  expect(Object.keys(saved)).toEqual(['1']);
  const missing = markMissingScanBookmarks(saved, () => false);
  const reopened = decodeScanBookmarks(JSON.stringify(missing));
  expect(markMissingScanBookmarks(reopened, () => true)[1]).toEqual({ address, missing: true });
  expect(decodeScanBookmarks('not JSON')).toEqual({});
});
