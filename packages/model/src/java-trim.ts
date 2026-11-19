/** Java String.trim removes only U+0000–U+0020, not all Unicode whitespace. */
export function driverPromptTrim(value: string) {
  // eslint-disable-next-line no-control-regex -- Match the original TableOperator String.trim().
  return value.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
}
