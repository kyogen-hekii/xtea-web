import { expect, it } from 'vitest';
import { apiSuggestions, completionPrefix } from './script-completion';

it('offers original session/instance API signatures and shared functions, never instance in login', () => {
  const shared =
    '// function hidden() {}\nfunction local(引数) { return 引数; }\nconst s = "function forged()";';
  expect(apiSuggestions(shared, true)).toContain('local(引数)');
  expect(apiSuggestions(shared, true)).not.toContain('hidden()');
  expect(apiSuggestions(shared, true)).not.toContain('forged()');
  expect(apiSuggestions(shared, true)).toContain('session.getToday()');
  expect(apiSuggestions(shared, true)).toContain('instance.getFunctionID()');
  expect(apiSuggestions(shared, false).some((item) => item.startsWith('instance.'))).toBe(false);
  expect(completionPrefix('session.getTo', 13)).toEqual({ from: 0, prefix: 'session.getTo' });
  expect(completionPrefix("const x = 'session.getTo", 24)).toBeUndefined();
});
