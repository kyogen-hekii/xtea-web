// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { o09RelatedDefinition } from '../../../tests/fixtures/o09-editor-outcomes';
import { EditorPreferencesPanel, RelatedDesignPanel } from './EditorLaunchTools';
import { preferenceStorageKey } from './editor-preferences';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

test.each(['Web', 'imported'] as const)(
  'O09 E22 %s settings save, invalid input, abandoned draft and stale related target use real panels',
  (route) => {
    localStorage.clear();
    const f = o09RelatedDefinition(route === 'imported'),
      before = JSON.stringify(f.definition);
    const opened = vi.fn(),
      changed = vi.fn();
    let view = render(
      <>
        <EditorPreferencesPanel />
        <RelatedDesignPanel
          definition={f.definition}
          runtimeDocumentId={f.runtime.id}
          busy={false}
          onChange={changed}
          onOpen={opened}
        />
      </>,
    );
    fireEvent.change(view.getByLabelText('ScriptFontSize'), { target: { value: '18' } });
    fireEvent.click(view.getByRole('button', { name: '表示設定を保存' }));
    expect(JSON.parse(localStorage.getItem(preferenceStorageKey)!).ScriptFontSize).toBe('18');
    fireEvent.click(view.getByRole('button', { name: 'この設計を開く' }));
    expect(opened.mock.calls).toEqual([[f.design]]);
    expect(JSON.stringify(f.definition)).toBe(before);
    fireEvent.change(view.getByLabelText('ScriptFontSize'), { target: { value: '999' } });
    fireEvent.click(view.getByRole('button', { name: '表示設定を保存' }));
    expect(view.getByRole('alert').textContent).toContain('10〜40');
    expect(JSON.parse(localStorage.getItem(preferenceStorageKey)!).ScriptFontSize).toBe('18');
    fireEvent.change(view.getByLabelText('ScriptFontSize'), { target: { value: '20' } });
    view.unmount(); // Closing an unsaved panel must not publish its local field state.
    view = render(
      <>
        <EditorPreferencesPanel />
        <RelatedDesignPanel
          definition={{ ...f.definition, documents: [f.runtime] }}
          runtimeDocumentId={f.runtime.id}
          busy={false}
          onChange={changed}
          onOpen={opened}
        />
      </>,
    );
    expect((view.getByLabelText('ScriptFontSize') as HTMLInputElement).value).toBe('18');
    const stale = view.getByRole('button', { name: 'この設計を開く' }) as HTMLButtonElement;
    expect(stale.disabled).toBe(true);
    fireEvent.click(stale);
    expect(opened.mock.calls).toHaveLength(1);
    expect(changed.mock.calls).toHaveLength(0);
    expect(JSON.stringify(f.definition)).toBe(before);
  },
);
