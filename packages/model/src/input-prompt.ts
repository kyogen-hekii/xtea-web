import { promptParameters, promptReturnValues, isLongTransfer, type PromptCall } from './prompt';
import type { ScriptDialogField, ScriptParameters } from './execution';
import { inputFieldSetValue, inputFieldGetValue, createInputFieldAdapters } from './input-field';
import { inputNumericText } from './numeric-text';
import { javaNumericInput } from './java-numeric-input';
export {
  inputNumericText,
  createInputNumericText,
  nativeTextFieldInternalValue,
} from './numeric-text';

/** XFInputDialogField:388–467 uses parm IDs, not captions, and StringTokenizer lists. */
export function inputPromptCall(field: ScriptDialogField, fields: ScriptDialogField[]): PromptCall {
  const prompt = field.prompt;
  if (!prompt || !['ALPHA', 'ZEROFILL', 'NUMERIC'].includes(field.type))
    throw new Error('この入力項目からプロンプトを呼び出せません。');
  const list = (text: string) =>
    text
      .split(';')
      .map((value) => value.trim())
      .filter(Boolean);
  const mapping = (fromText: string, toText: string, local: 'from' | 'to') => {
    const from = list(fromText),
      to = list(toText);
    if (from.length !== to.length || new Set(to).size !== to.length)
      throw new Error('プロンプトの交換項目数・受取先を確認してください。');
    const pairs = from.map((value, index) => ({ from: value, to: to[index]! }));
    for (const pair of pairs)
      if (fields.filter((item) => item.parmID === pair[local]).length !== 1)
        throw new Error('プロンプトの入力項目IDがないか重複しています: ' + pair[local]);
    return pairs;
  };
  return {
    functionId: prompt.functionId,
    put: mapping(prompt.sendFrom, prompt.sendTo, 'from'),
    get: mapping(prompt.receiveFrom, prompt.receiveTo, 'to'),
  };
}

/** getValue returns Integer/Float, Boolean and the actual LISTBOX value in the source. */
export function inputPromptValue(field: ScriptDialogField): unknown {
  return inputFieldGetValue(field);
}

export function inputPromptParameters(
  call: PromptCall,
  fields: ScriptDialogField[],
): ScriptParameters {
  return {
    ...promptParameters(
      call,
      (id) => {
        const field = fields.find((item) => item.parmID === id);
        return field ? inputPromptValue(field) : undefined;
      },
      new Set(
        fields.filter((field) => field.type === 'LISTBOX').map((field) => field.parmID ?? ''),
      ),
    ),
    // Unlike record/filter callers this is the *child* ID (XFInputDialogField:439).
    RETURN_TO: call.functionId,
  };
}

/** Trusted child results use each target's setValue conversion; null never clears a field.
 * Hidden/noneditable destinations are legal here, but never accept browser-written values. */
export function applyInputPrompt(
  call: PromptCall,
  fields: ScriptDialogField[],
  returned: ScriptParameters,
): ScriptDialogField[] {
  const mapped = promptReturnValues(
    call,
    returned,
    'non99',
    new Set(fields.filter((field) => field.type === 'LISTBOX').map((field) => field.parmID ?? '')),
  );
  return fields.map((field) => {
    if (!field.parmID || !Object.hasOwn(mapped, field.parmID)) return field;
    let value = mapped[field.parmID];
    // LISTBOX must see the Long envelope, just like its retained candidate values.
    // Only scalar setters unwrap it to exact text at their conversion boundary.
    if (field.type !== 'LISTBOX' && isLongTransfer(value)) value = value.$xteaLong;
    const index =
      field.type === 'LISTBOX'
        ? createInputFieldAdapters(inputNumericText, isLongTransfer, javaNumericInput).itemIndex(
            field,
            value,
            true,
          )
        : -1;
    return {
      ...field,
      value:
        field.type === 'LISTBOX'
          ? index < 0
            ? field.value
            : field.items[index]!.value
          : inputFieldSetValue(field, value),
      ...(index < 0 ? {} : { itemIndex: index }),
    };
  });
}
