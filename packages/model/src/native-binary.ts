/** Native Driver binary families are distinct from Derby's FOR BIT DATA scalars. */
export function nativeBinaryType(type: string): boolean {
  return ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB'].includes(type);
}

/** A companion is data, never a path. Preserve case and Unicode extensions. */
export function byteaCompanionSource(
  sources: readonly string[],
  fieldId: string,
): string | undefined {
  return sources.find((source) => {
    const separator = source.indexOf('.');
    return separator >= 0 && source.slice(separator + 1) === fieldId;
  });
}

export function validByteaExtension(value: string): boolean {
  return (
    value.length <= 128 &&
    ![...value].some(
      (char) =>
        char === '/' || char === '\\' || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  );
}
