import { promptParameters, promptReturnValues, isLongTransfer, type PromptCall } from './prompt';
import type { ScriptDialogField, ScriptParameters } from './execution';
import { inputFieldSetValue, inputFieldGetValue, createInputFieldAdapters } from './input-field';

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

/** XFInputDialogField.setValue -> XFUtility.getFormattedInteger/FloatValue.
 * Keep Web text ungrouped, but preserve integer truncation and DecimalFormat's
 * HALF_EVEN rounding of the parsed binary64 value (not toFixed's tie-away rounding).
 * Self-contained so the same implementation can be installed in the retained guest. */
export function inputNumericText(value: unknown, decimal: number): string {
  if (!Number.isInteger(decimal) || decimal < 0 || decimal > 9)
    throw new Error('入力数値の小数桁は0〜9で指定してください。');
  let text = String(value ?? '');
  // A boxed numeric return uses Java's upper-case exponent spelling. Literal lower-case
  // e is discarded by XFUtility.getStringNumber, rather than treated as an exponent.
  if (typeof value === 'number') text = text.replace('e', 'E');
  if (text.includes('E')) {
    const literal = text.trim();
    const parsed = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[dDfF]?$/.test(literal)
      ? Number(literal.replace(/[dDfF]$/, ''))
      : Number.NaN;
    text = Number.isNaN(parsed) ? '0' : String(parsed);
    const exponent = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);
    if (exponent) {
      const digits = exponent[2]! + (exponent[3] ?? '');
      const point = exponent[2]!.length + Number(exponent[4]);
      text =
        exponent[1] +
        (point <= 0
          ? '0.' + '0'.repeat(-point) + digits
          : point >= digits.length
            ? digits + '0'.repeat(point - digits.length)
            : digits.slice(0, point) + '.' + digits.slice(point));
    }
  } else text = text.replace(/[^0-9.-]/g, '');
  if (!text) text = '0';
  const prefix = text.startsWith('-') ? '-' : '';
  const suffix = text.endsWith('-') ? '-' : '';
  if (decimal === 0) {
    const integer = text.split('.')[0]!.replaceAll('-', '');
    if (!integer) return prefix + suffix;
    if (!/^\d+$/.test(integer)) throw new Error('入力数値の整数形式を確認してください。');
    const exact = BigInt(integer);
    if (exact > (prefix ? 9223372036854775808n : 9223372036854775807n))
      throw new Error('入力数値の整数範囲を確認してください。');
    return prefix + exact.toString() + suffix;
  }
  const magnitude = Number(text.replaceAll('-', ''));
  // The native float formatter uses zero after NumberFormatException.
  const number = Number.isNaN(magnitude) ? 0 : magnitude;
  if (!Number.isFinite(number)) throw new Error('入力数値の範囲を確認してください。');
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, number);
  const high = bits.getUint32(0),
    low = bits.getUint32(4);
  const exponent = (high >>> 20) & 0x7ff;
  const significand =
    BigInt(high & 0xfffff) * 4294967296n + BigInt(low) + (exponent ? 4503599627370496n : 0n);
  const power = exponent ? exponent - 1023 - 52 : -1074;
  let numerator = significand * 10n ** BigInt(decimal);
  const denominator = power < 0 ? 1n << BigInt(-power) : 1n;
  if (power >= 0) numerator <<= BigInt(power);
  let rounded = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder * 2n > denominator || (remainder * 2n === denominator && rounded % 2n !== 0n))
    rounded++;
  const digits = rounded.toString().padStart(decimal + 1, '0');
  return prefix + digits.slice(0, -decimal) + '.' + digits.slice(-decimal) + suffix;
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
        ? createInputFieldAdapters(inputNumericText, isLongTransfer).itemIndex(field, value, true)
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
