// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  newDocument,
  type ApplicationDefinition,
  type ModelDocument,
  type Project,
} from '@xtea/model';
import { ApplicationStudio } from './ApplicationStudio';

const server = vi.hoisted(() => ({ definition: undefined as ApplicationDefinition | undefined }));
vi.mock('./api', () => ({
  api: {
    api: {
      projects: {
        ':id': {
          application: {
            $get: async () => ({
              definition: server.definition,
              revision: 1,
              activeRevision: null,
              activeDocument: null,
            }),
          },
        },
      },
    },
  },
  readResponse: async (value: unknown) => value,
  errorMessage: String,
}));
vi.mock('./DefinitionEditor', () => ({
  DefinitionEditor: ({
    document,
    onChange,
  }: {
    document: ModelDocument;
    onChange: (value: ModelDocument) => void;
  }) => (
    <button onClick={() => onChange({ ...document, name: document.name + '-editor' })}>
      Edit owner
    </button>
  ),
}));
vi.mock('./Modeler', () => ({ Modeler: () => null }));
vi.mock('./ApplicationRunner', () => ({ ApplicationRunner: () => null }));
vi.mock('./LegacyWorkspace', () => ({ LegacyWorkspace: () => null }));
vi.mock('./EditorLaunchTools', () => ({
  EditorPreferencesPanel: () => null,
  RelatedDesignPanel: ({
    definition,
    onChange,
  }: {
    definition: ApplicationDefinition;
    onChange: (value: ApplicationDefinition) => void;
  }) => (
    <>
      <output data-testid="document-name">{definition.documents[0]!.name}</output>
      <output data-testid="mapping-count">{definition.mappings.length}</output>
      <button
        onClick={() =>
          onChange({
            ...definition,
            documents: definition.documents.map((doc) => ({ ...doc, name: doc.name + '-shared' })),
          })
        }
      >
        Shared document edit
      </button>
      <button
        onClick={() =>
          onChange({
            ...definition,
            mappings: [
              ...definition.mappings,
              {
                runtimeDocument: 'r',
                runtimeId: 'T',
                designDocument: 'd',
                designId: 'D',
                confirmed: true,
              },
            ],
          })
        }
      >
        Add mapping
      </button>
    </>
  ),
}));
afterEach(cleanup);

test('shared application edits enter the same document history; snapshot replay never rolls back current mappings', async () => {
  server.definition = {
    formatVersion: 2,
    documents: [newDocument('runtime', 'r', 'Original')],
    mappings: [],
  };
  const view = render(
    <ApplicationStudio project={{ id: 'project' } as Project} section="editor" />,
  );
  await waitFor(() => expect(view.getByTestId('document-name').textContent).toBe('Original'));
  fireEvent.click(view.getByText('Edit owner'));
  fireEvent.click(view.getByText('Shared document edit'));
  fireEvent.click(view.getByText('Add mapping'));
  const undo = view.getByText('定義を元に戻す');
  fireEvent.click(undo);
  expect(view.getByTestId('document-name').textContent).toBe('Original-editor');
  expect(view.getByTestId('mapping-count').textContent).toBe('1');
  fireEvent.click(undo);
  expect(view.getByTestId('document-name').textContent).toBe('Original');
  fireEvent.click(view.getByText('定義をやり直す'));
  fireEvent.click(view.getByText('定義をやり直す'));
  expect(view.getByTestId('document-name').textContent).toBe('Original-editor-shared');
  expect(view.getByTestId('mapping-count').textContent).toBe('1');
});
