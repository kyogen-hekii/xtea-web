import { optionTokens, type ModelField } from './application';

export type FieldChoice = { value: string; label: string };
export type FieldChoices = { kind: 'values' | 'kubun' | 'boolean'; items: FieldChoice[] };
export type FieldChoiceMap = Record<string, FieldChoices>;

/** Driver field TypeOptions: VALUES takes precedence over KUBUN, then BOOLEAN. */
export function fieldOptionDefinition(field: ModelField) {
  const tokens = optionTokens(field.attributes.TypeOptions ?? '');
  const argument = (name: string) =>
    tokens
      .find((token) => token.startsWith(name + '(') && token.endsWith(')'))
      ?.slice(name.length + 1, -1);
  const values = argument('VALUES');
  if (values) return { kind: 'values' as const, values: values.split(';').filter(Boolean) };
  const kubun = argument('KUBUN');
  if (kubun) return { kind: 'kubun' as const, id: kubun };
  const boolean = argument('BOOLEAN');
  if (boolean) {
    const values = boolean.split(';').filter(Boolean);
    if (values.length < 1 || values.length > 2 || values[0] === values[1])
      throw new Error(field.name + ': BOOLEANには異なる真/偽の値を指定してください。');
    return { kind: 'boolean' as const, values: [values[0]!, values[1] ?? ''] };
  }
  if (field.type === 'BOOLEAN') return { kind: 'boolean' as const, values: ['true', 'false'] };
  return undefined;
}

export function fieldChoiceLabel(choices: FieldChoices | undefined, value: string | null) {
  return choices?.items.find((item) => item.value === value)?.label ?? value;
}
