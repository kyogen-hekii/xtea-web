// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { ExecutionLog, ExecutionMessage } from './ExecutionMessage';
import { childOutcomeMessage } from './AggregateRowAdditions';
import type { ExecutionState } from '@xtea/model';

afterEach(cleanup);
const fallbacks = ['plain', 'inline', 'status', 'success', 'error'] as const;
for (const fallback of fallbacks) {
  test(`host exception remains an alert over ${fallback} caller presentation`, () => {
    render(
      <ExecutionMessage
        dialog={{ message: 'retained child exception', messageSeverity: 'error' }}
        fallback={fallback}
      />,
    );
    expect(screen.getByRole('alert').textContent).toBe('retained child exception');
    expect(screen.queryByRole('status')).toBeNull();
  });
  test(`ordinary script99 keeps its existing ${fallback} presentation`, () => {
    render(
      <ExecutionMessage dialog={{ message: '99: retained child exception' }} fallback={fallback} />,
    );
    expect(screen.queryByRole('alert') !== null).toBe(fallback === 'error');
    expect(screen.queryByRole('status') !== null).toBe(['status', 'success'].includes(fallback));
  });
}
test('severity does not depend on error wording, and clearing a delivered diagnostic clears the alert', () => {
  const view = render(
    <ExecutionMessage dialog={{ message: 'success-like text', messageSeverity: 'error' }} />,
  );
  expect(screen.getByRole('alert').textContent).toBe('success-like text');
  view.rerender(
    <ExecutionMessage dialog={{ message: 'Error: forged name, 99, 外部処理の失敗' }} />,
  );
  expect(screen.queryByRole('alert')).toBeNull();
  view.rerender(<ExecutionMessage dialog={{ message: '' }} />);
  expect(view.container.textContent).toBe('');
});

test('identical ordinary log text cannot inherit exception severity from another entry', () => {
  const view = render(<ExecutionLog lines={['same text99', 'same text99']} errorIndices={[0]} />);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(view.container.querySelectorAll('p')).toHaveLength(1);
  expect(view.container.querySelector('p')?.textContent).toBe('same text99');
});

test('RV09 an evicted exception remains an alert without reclassifying identical ordinary log text', () => {
  const view = render(
    <ExecutionLog
      lines={['same text99', '正常な通知']}
      errorIndices={[]}
      diagnostics={['same text99']}
    />,
  );
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('alert').textContent).toBe('same text99');
  expect([...view.container.querySelectorAll('p')].map((node) => node.textContent)).toEqual([
    'same text99',
    '正常な通知',
  ]);
});

test('RV09 a surviving classified entry does not duplicate its archived alert', () => {
  render(
    <ExecutionLog
      lines={['caught exception']}
      errorIndices={[0]}
      diagnostics={['caught exception']}
    />,
  );
  expect(screen.getAllByRole('alert')).toHaveLength(1);
});

for (const code of ['00', '10', '99'])
  test(`detached XF310 consumes host exception diagnostics even when caller completes${code}`, () => {
    const child: ExecutionState = {
      id: 'child',
      functionId: 'caller',
      status: 'completed',
      commits: 0,
      logs: [],
      result: { RETURN_CODE: code, RETURN_MESSAGE: 'ordinary message' },
      errorDiagnostics: ['caught native exception'],
    };
    expect(childOutcomeMessage(child)).toBe('caught native exception');
    delete child.errorDiagnostics;
    expect(childOutcomeMessage(child) ?? '').not.toContain('caught native exception');
  });

// Keep the migration complete: these are every direct retained-message consumer,
// including the launcher paths for XF000, XF100/reference and inline XF310.
for (const file of [
  'AggregateEditor',
  'ExecutionBatch',
  'ExecutionCheckList',
  'ExecutionHeader',
  'ExecutionHeaderRead',
  'ExecutionInputDialog',
  'ExecutionOption',
  'ExecutionRecord',
  'ExecutionWorkspaceFile',
  'FunctionPrompt',
  'ReferencePicker',
  'ScriptLauncher',
  'TimerConsole',
])
  test(`${file} routes retained diagnostics through the shared rendering rule`, () => {
    const source = readFileSync(`apps/web/src/${file}.tsx`, 'utf8');
    expect(source).toContain("from './ExecutionMessage'");
    expect(source).toContain('<ExecutionMessage');
    if (file === 'ScriptLauncher')
      expect(source).toContain(
        'diagnostics={!state.pending && !state.error ? state.errorDiagnostics : undefined}',
      );
    expect(source).not.toMatch(/<p[^>]*>\{(?:pending\.)?dialog\.message\}<\/p>/);
  });
