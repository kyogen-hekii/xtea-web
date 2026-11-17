import type { ScriptDialogField } from './execution';
import { inputNumericText } from './numeric-text';
import { isLongTransfer } from './prompt';
import { javaNumericInput } from './java-numeric-input';

/** Self-contained factory installed in QuickJS; dependency injection survives bundler renaming. */
export function createInputFieldAdapters(
  numericText: typeof inputNumericText,
  longTransfer: typeof isLongTransfer,
  numeric: typeof javaNumericInput,
) {
  function getStringNumber(value: unknown, decimal: number): string {
    const text = numeric.getStringNumber(value);
    // XFInputDialogField:299–324 substitutes empty results only at Decimal 0–6.
    // This caller fallback is separate from setValue's zero display at 0–9.
    if (text || !Number.isInteger(decimal) || decimal < 0 || decimal > 6) return text;
    return decimal ? '0.' + '0'.repeat(decimal) : '0';
  }
  function itemIndex(field: ScriptDialogField, value: unknown, jsonTransfer = false): number {
    // Wire Longs have no native toString. Compare only validated envelopes by exact
    // decimal text, also allowing native string candidates; never coerce via Number.
    const text = (candidate: unknown) =>
      jsonTransfer && longTransfer(candidate) ? candidate.$xteaLong : String(candidate);
    if (jsonTransfer && longTransfer(value)) {
      const selected = field.itemIndex ?? -1;
      if (selected >= 0 && text(field.items[selected]?.value) === value.$xteaLong) return selected;
      return field.items.findIndex((item) => text(item.value) === value.$xteaLong);
    }
    // A retained transfer contains JSON clones, not guest object references. Match its
    // validated structure, independent of property order, then resolve to an original item.
    // Preserve an already-selected duplicate. Ordinary guest setValue retains native matching.
    if (jsonTransfer && value !== null && typeof value === 'object') {
      const equal = (a: unknown, b: unknown): boolean => {
        if (a === b) return true;
        if (
          !a ||
          !b ||
          typeof a !== 'object' ||
          typeof b !== 'object' ||
          Array.isArray(a) !== Array.isArray(b)
        )
          return false;
        const keys = Object.keys(a);
        return (
          keys.length === Object.keys(b).length &&
          keys.every(
            (key) =>
              Object.hasOwn(b, key) &&
              equal((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
          )
        );
      };
      const selected = field.itemIndex ?? -1;
      if (selected >= 0 && equal(field.items[selected]?.value, value)) return selected;
      return field.items.findIndex((item) => equal(item.value, value));
    }
    return field.items.findIndex(
      (item) => item.value === value || text(item.value) === text(value ?? ''),
    );
  }
  /** Shared setValue adapter. Keep numbers as text until getValue. */
  function setValue(field: ScriptDialogField, value: unknown): unknown {
    if (field.type === 'NUMERIC') return numericText(value, field.decimal);
    if (field.type === 'CHECKBOX') return value === true || String(value) === 'true';
    if (field.type === 'LISTBOX') {
      const item = field.items[itemIndex(field, value)];
      return item ? item.value : field.value;
    }
    const text = String(value ?? '');
    if (field.type === 'DATE') {
      if (!text) return '';
      const iso = /^\d{8}$/.test(text)
        ? text.slice(0, 4) + '-' + text.slice(4, 6) + '-' + text.slice(6)
        : text;
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(iso) ||
        !Number.isFinite(Date.parse(iso)) ||
        new Date(iso).toISOString().slice(0, 10) !== iso
      )
        throw new Error('入力日付の形式を確認してください。');
      return iso;
    }
    return text.slice(0, field.size);
  }

  /** Native getValue returns Integer (not Long), Float, Boolean, candidate value or null date.
   * Reject integer overflow instead of silently rounding through a JS Number. */
  function getValue(field: ScriptDialogField): unknown {
    if (field.type === 'NUMERIC') {
      const text = getStringNumber(field.value, field.decimal);
      const number = Number(text);
      if (
        text === '' || // Java Float.parseFloat does not coerce the 7–9 empty result to zero.
        !Number.isFinite(number) ||
        (!field.decimal &&
          (!/^-?\d+$/.test(text) ||
            !Number.isInteger(number) ||
            number < -2147483648 ||
            number > 2147483647))
      )
        throw new Error('入力数値の整数範囲・形式を確認してください。');
      const value = field.decimal === 0 ? number : Math.fround(number);
      if (!Number.isFinite(value)) throw new Error('入力数値のFloat範囲を確認してください。');
      return value;
    }
    if (field.type === 'LISTBOX') {
      // XFInputDialogField:352–353 indexes the actual candidate list. Empty or
      // unselected is an error, distinct from a selected candidate whose value is null.
      const selected = field.itemIndex ?? itemIndex(field, field.value);
      if (selected < 0 || selected >= field.items.length)
        throw new RangeError('選択されていない候補の値は取得できません: ' + field.caption);
      // Keep the current transfer for downstream JSON/prompt validation. Replacing
      // an invalid transfer with a valid candidate would hide a policy violation.
      return field.value;
    }
    if (field.type === 'ZEROFILL') return String(field.value ?? '').padStart(field.size, '0');
    if (field.type === 'DATE') return field.value || null;
    // XFInputDialogField.getValue has no PASSWORD branch.
    if (field.type === 'PASSWORD') return null;
    return field.value;
  }
  return { setValue, getValue, getStringNumber, itemIndex };
}

export function inputFieldSetValue(field: ScriptDialogField, value: unknown): unknown {
  return createInputFieldAdapters(inputNumericText, isLongTransfer, javaNumericInput).setValue(
    field,
    value,
  );
}
export function inputFieldGetValue(field: ScriptDialogField): unknown {
  return createInputFieldAdapters(inputNumericText, isLongTransfer, javaNumericInput).getValue(
    field,
  );
}

/** Browser writes never get trusted setValue coercion/truncation. Cancel remains usable:
 * bounded numeric drafts can close even when syntax is unfinished. DATE has only
 * canonical picker values or empty, so cancelled dates are still validated. */
export function validateInputFieldValue(
  field: ScriptDialogField,
  value: unknown,
  cancel = false,
): unknown {
  const invalid = () => {
    throw new Error(field.caption + 'の値・型・桁数を確認してください。');
  };
  if (field.type === 'CHECKBOX') {
    if (typeof value !== 'boolean') invalid();
  } else if (field.type === 'LISTBOX') {
    if (!field.items.length && value === null) return null;
    if (!field.items.some((item) => JSON.stringify(item.value) === JSON.stringify(value)))
      invalid();
  } else if (field.type === 'NUMERIC') {
    if (typeof value !== 'string' && typeof value !== 'number') invalid();
    const text = String(value);
    if (text.length > field.size + field.decimal + 3) invalid();
    if (cancel) return text;
    if (!text) return inputNumericText('', field.decimal);
    if (
      !/^-?\d+(\.\d+)?$/.test(text) ||
      !Number.isFinite(Number(text)) ||
      (text.split('.')[1]?.length ?? 0) > field.decimal ||
      text.replace(/[-.]/g, '').length > field.size ||
      (!field.decimal && (Number(text) < -2147483648 || Number(text) > 2147483647)) ||
      (field.decimal > 0 && !Number.isFinite(Math.fround(Number(text))))
    )
      invalid();
    return text;
  } else {
    if (typeof value !== 'string') invalid();
    const text = String(value);
    if (field.type !== 'DATE' && text.length > field.size) invalid();
    if (field.type === 'DATE' && text.length > 10) invalid();
    if (
      field.type === 'DATE' &&
      text &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(text) ||
        !Number.isFinite(Date.parse(text)) ||
        new Date(text).toISOString().slice(0, 10) !== text)
    )
      invalid();
    if (!cancel && field.type === 'ZEROFILL' && !/^\d*$/.test(text)) invalid();
  }
  return value;
}
