import { expect, test } from 'vitest';
import { getQuickJS } from 'quickjs-emscripten';
import { fieldEnvironment } from './application-field-environment';

test('actual guest byte codec preserves every octet, signed indices, padding and chunk edges', async () => {
  const module = await getQuickJS();
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  const vm = runtime.newContext();
  try {
    const setup = vm.evalCode(fieldEnvironment);
    if (setup.error) throw Error(String(vm.dump(setup.error)));
    setup.value.dispose();
    for (const size of [0, 1, 2, 3, 4, 5, 255, 256, 257, 3071, 3072, 3073, 4095, 4096, 4097]) {
      const bytes = Buffer.alloc(size);
      for (let i = 0; i < size; i++) bytes[i] = i % 256;
      const encoded = bytes.toString('base64');
      const result = vm.evalCode(`(() => {
        const bytes=__bytesFromWire(${JSON.stringify(encoded)});
        if(!(bytes instanceof Int8Array) || bytes.length!==${size}) throw Error('shape');
        for(let i=0;i<bytes.length;i++) if(bytes[i]!==((i%256)>127?(i%256)-256:i%256))throw Error('signed octet');
        return __bytesToWire(bytes);
      })()`);
      if (result.error) throw Error(String(vm.dump(result.error)));
      expect(vm.dump(result.value), 'size ' + size).toBe(encoded);
      result.value.dispose();
    }
    const nil = vm.evalCode('__bytesFromWire(null)===null && __bytesFromWire(undefined)===null');
    if (nil.error) throw Error(String(vm.dump(nil.error)));
    expect(vm.dump(nil.value)).toBe(true);
    nil.value.dispose();
  } finally {
    vm.dispose();
    runtime.dispose();
  }
});

test('guest byte codec rejects bad alphabet, internal/excess padding and nonzero discarded bits, then recovers', async () => {
  const module = await getQuickJS();
  const vm = module.newContext();
  try {
    const setup = vm.evalCode(fieldEnvironment);
    if (setup.error) throw Error(String(vm.dump(setup.error)));
    setup.value.dispose();
    for (const value of [
      '=',
      '===',
      '====',
      'YQ',
      'YQ=',
      'YQ===',
      'Y=Q=',
      '=YQ=',
      'YQ==AAAA',
      'YR==',
      'AAB=',
      'AAA\n',
      ' A==',
      '-_==',
      'ＡＡ==',
      1,
      {},
      [],
    ]) {
      const result = vm.evalCode(`__bytesFromWire(${JSON.stringify(value)})`);
      expect(result.error, JSON.stringify(value)).toBeDefined();
      if (result.error) result.error.dispose();
      else result.value.dispose();
    }
    const valid = vm.evalCode('__bytesToWire(__bytesFromWire("AP+A"))');
    if (valid.error) throw Error(String(vm.dump(valid.error)));
    expect(vm.dump(valid.value)).toBe('AP+A');
    valid.value.dispose();
  } finally {
    vm.dispose();
  }
});
