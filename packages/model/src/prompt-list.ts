import { optionTokens, type ModelField } from './application';
import type { FieldChoice } from './field-options';

export type PromptList = {
  mode: 'assist' | 'optional' | 'required' | 'boolean';
  source: 'records' | 'values' | 'kubun' | 'boolean';
  items: FieldChoice[];
};
/** Indexed by filter position: repeated sources may use different prompt modes. */
export type PromptListMap = Record<string, PromptList>;

/** XF100 3235–3335 / XF300 5764+: BOOLEAN, LIST0, KUBUN, VALUES, refer records. */
export function promptListDefinition(field: ModelField, options: string) {
  const tokens = optionTokens(options);
  if (!tokens.some((token) => /^PROMPT_LIST[012]$/.test(token))) return undefined;
  const types = optionTokens(field.attributes.TypeOptions ?? '');
  const argument = (name: string) =>
    types
      .find((token) => token.startsWith(name + '(') && token.endsWith(')'))
      ?.slice(name.length + 1, -1);
  const boolean = argument('BOOLEAN');
  if (boolean || field.type === 'BOOLEAN') {
    const values = boolean ? boolean.split(';').filter(Boolean) : ['true', 'false'];
    if (values.length < 1 || values.length > 2 || values[0] === values[1])
      throw new Error(field.name + ': BOOLEANには異なる真/偽の値を指定してください。');
    return {
      mode: 'boolean' as const,
      source: 'boolean' as const,
      values: [values[0]!, values[1] ?? ''],
    };
  }
  if (tokens.includes('PROMPT_LIST0'))
    return { mode: 'assist' as const, source: 'records' as const };
  const mode = tokens.includes('PROMPT_LIST1') ? ('optional' as const) : ('required' as const);
  const kubun = argument('KUBUN');
  if (kubun) return { mode, source: 'kubun' as const, id: kubun };
  const values = argument('VALUES');
  if (values) return { mode, source: 'values' as const, values: values.split(';').filter(Boolean) };
  return { mode, source: 'records' as const };
}

export { driverPromptTrim } from './java-trim';

/** The Swing assist uses String.startsWith: case-sensitive, not SCAN/contains. */
export function promptListSuggestions(items: FieldChoice[], prefix: string) {
  return prefix ? items.filter((item) => item.value.startsWith(prefix)) : [];
}
