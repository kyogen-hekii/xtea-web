import { expect, test } from 'vitest';
import {
  importPropertyPreferences,
  loadPreferences,
  parsePreferences,
  preferenceDefaults,
  preferenceError,
} from './editor-preferences';

test('browser settings reload and JSON import preserve unknown platform settings without executing them', () => {
  const value = parsePreferences(
    JSON.stringify({ ScriptFontSize: '20', BackupFolder: 'C:\\native', Future: 'keep' }),
  );
  expect(value).toMatchObject({
    ...preferenceDefaults,
    ScriptFontSize: '20',
    BackupFolder: 'C:\\native',
    Future: 'keep',
  });
  expect(loadPreferences({ getItem: () => JSON.stringify(value) })).toEqual(value);
  expect(loadPreferences({ getItem: () => null })).toEqual(preferenceDefaults);
  expect(() => loadPreferences({ getItem: () => '{' })).toThrow();
  expect(() => parsePreferences('{"unknown": {"code":"no"}}')).toThrow();
});

test('native properties decode escaped keys, Unicode, continuation and RGB while retaining unsupported paths', () => {
  const value = importPropertyPreferences(String.raw`# comment
! another comment
MainFont = Courier New
MainFontSize: 18
ScriptForeground=0,128,255
ScriptFontSize=15
ScriptFontSize=20
BackupFolder=C:\\native
Future\ key = \u65e5\u672c\
  continued
`);
  expect(value).toMatchObject({
    MainFont: 'Courier New',
    MainFontSize: '18',
    ScriptForeground: '#0080ff',
    ScriptFontSize: '20',
    BackupFolder: 'C:\\native',
    'Future key': '日本continued',
  });
  expect(() => importPropertyPreferences(String.raw`Future=\uZZZZ`)).toThrow();
});

test('comment backslashes never consume subsequent known or unknown properties; continued values may contain comment markers', () => {
  for (const marker of ['#', '!']) {
    const value = importPropertyPreferences(
      `  ${marker} comment \\\r\nScriptFontSize=22\r\n${marker} another \\\nFutureSetting=keep\n`,
    );
    expect(value.ScriptFontSize).toBe('22');
    expect(value.FutureSetting).toBe('keep');
  }
  expect(importPropertyPreferences('Future=one\\\n  #literal\\\n  !also literal').Future).toBe(
    'one#literal!also literal',
  );
  expect(importPropertyPreferences('\\\n#continued=value')['#continued']).toBe('value');
});

test('invalid sizes, fonts and CSS expressions cannot be persisted or injected', () => {
  for (const patch of [
    { MainFontSize: '9' },
    { ScriptFontSize: '1000' },
    { ScriptFontSize: '14px' },
    { ScriptForeground: 'url(https://bad)' },
    { MainFont: 'serif; color:red' },
  ]) {
    expect(preferenceError({ ...preferenceDefaults, ...patch })).toBeTruthy();
    expect(() => parsePreferences(JSON.stringify(patch))).toThrow();
  }
});
