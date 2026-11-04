import { describe, expect, it, vi } from 'vitest';
import { newDocument, newFunction, newTable, previewDefinitionScan } from '@xtea/model';
import { changedScriptBodies, checkScanScriptSyntax } from './definition-scan-syntax';

function preview() {
  const doc = newDocument('runtime', 'doc', 'draft');
  const table = newTable('T', 'table', 0);
  doc.tables = [table];
  const fn = newFunction('F', table, 'XF000');
  fn.scripts = [
    { id: 'S', name: '東京', event: 'execute', phase: '', text: 'var a = "東京";', attributes: {} },
  ];
  doc.functions = [fn];
  return previewDefinitionScan(doc, '東京', 'await (', 'function');
}
describe('compile-only scan syntax gate', () => {
  it('checks only changed script bodies and distinguishes original-invalid from Web-unsupported', async () => {
    const data = preview();
    expect(changedScriptBodies(data)).toHaveLength(1);
    const check = vi.fn().mockResolvedValue({ kind: 'invalid', message: 'SyntaxError' });
    expect(await checkScanScriptSyntax(data, check)).toMatchObject({
      status: 'invalid',
      message: expect.stringContaining('ECMAScript構文エラー'),
    });
    expect(check).toHaveBeenCalledWith('var a = "await (";');
  });
  it('accepts Web-only syntax with a compatibility notice, but still checks later changed bodies', async () => {
    const data = preview();
    const warning = { kind: 'web-only', message: 'native difference', line: 1, column: 1 };
    const check = vi.fn().mockResolvedValue(warning);
    expect(await checkScanScriptSyntax(data, check)).toMatchObject({
      status: 'valid',
      notice: expect.stringContaining('native difference'),
    });
    data.changes = [...changedScriptBodies(data), ...changedScriptBodies(data)];
    check
      .mockReset()
      .mockResolvedValueOnce(warning)
      .mockResolvedValueOnce({ kind: 'invalid', message: 'broken tail' });
    expect(await checkScanScriptSyntax(data, check)).toMatchObject({ status: 'invalid' });
  });
  it('fails closed for an unknown or missing syntax classification', async () => {
    const check = vi.fn().mockResolvedValue({ kind: undefined });
    expect(await checkScanScriptSyntax(preview(), check)).toMatchObject({ status: 'unavailable' });
  });
  it('does not execute unrelated SQL/names and fails closed when parser unavailable', async () => {
    const data = preview();
    data.changes = data.changes.filter((row) => row.attribute === 'name');
    const check = vi.fn();
    expect(await checkScanScriptSyntax(data, check)).toEqual({ status: 'valid' });
    expect(check).not.toHaveBeenCalled();
    data.changes = preview().changes;
    expect(
      await checkScanScriptSyntax(data, async () => {
        throw new Error('offline');
      }),
    ).toMatchObject({ status: 'unavailable' });
  });
});
