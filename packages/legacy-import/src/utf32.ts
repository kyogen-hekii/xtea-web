type Utf32 = 'utf-32le' | 'utf-32be';

export function detectUtf32(bytes: Uint8Array): Utf32 | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0 && bytes[3] === 0) return 'utf-32le';
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0xfe && bytes[3] === 0xff) return 'utf-32be';
  if (bytes[0] === 0x3c && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0) return 'utf-32le';
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0x3c) return 'utf-32be';
}

export function decodeUtf32(bytes: Uint8Array, encoding: Utf32) {
  if (bytes.length % 4) throw new Error('Truncated UTF-32');
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = encoding === 'utf-32le';
  const parts: string[] = [];
  let chunk = '';
  for (let i = data.getUint32(0, little) === 0xfeff ? 4 : 0; i < bytes.length; i += 4) {
    const value = data.getUint32(i, little);
    if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff))
      throw new Error('Invalid UTF-32 scalar');
    chunk += String.fromCodePoint(value);
    if (chunk.length >= 4096) {
      parts.push(chunk);
      chunk = '';
    }
  }
  return parts.join('') + chunk;
}

export function encodeUtf32(text: string, encoding: Utf32, bom: boolean) {
  const bytes = new Uint8Array((text.length + Number(bom)) * 4);
  const data = new DataView(bytes.buffer);
  let offset = 0;
  for (const char of bom ? '\uFEFF' + text : text) {
    data.setUint32(offset, char.codePointAt(0)!, encoding === 'utf-32le');
    offset += 4;
  }
  return bytes.subarray(0, offset);
}
