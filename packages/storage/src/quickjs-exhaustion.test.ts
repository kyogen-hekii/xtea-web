import { getQuickJS, newAsyncContext, type QuickJSAsyncContext } from 'quickjs-emscripten';
import { expect, test } from 'vitest';
import { exhaustQuickJSHeap } from '../../../tests/fixtures/quickjs-exhaustion';

for (const mode of ['sync', 'async'] as const)
  test(`the ${mode} heap-exhaustion stimulus accounts real bytes and catches the engine limit`, async () => {
    const vm = mode === 'async' ? await newAsyncContext() : (await getQuickJS()).newContext();
    vm.runtime.setMemoryLimit(16 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    const evaluate = async (source: string) => {
      const result =
        mode === 'async'
          ? await (vm as QuickJSAsyncContext).evalCodeAsync(source)
          : vm.evalCode(source);
      if (result.error) {
        const error = vm.dump(result.error);
        result.error.dispose();
        throw new Error(JSON.stringify(error));
      }
      try {
        return vm.dump(result.value);
      } finally {
        result.value.dispose();
      }
    };
    const usage = () => {
      const value = vm.runtime.computeMemoryUsage();
      try {
        return vm.dump(value) as { memory_used_size: number; malloc_limit: number };
      } finally {
        value.dispose();
      }
    };
    try {
      const before = usage();
      await evaluate(
        'var measured=[]; for(var i=0;i<4;i++) measured.push(new Uint8Array(1048576));',
      );
      const allocated = usage();
      expect(allocated.malloc_limit).toBe(16 * 1024 * 1024);
      expect(allocated.memory_used_size - before.memory_used_size).toBeGreaterThanOrEqual(
        4 * 1024 * 1024,
      );
      await evaluate('measured=null;');
      const deadline = Date.now() + 5000;
      vm.runtime.setInterruptHandler(() => Date.now() > deadline);
      const result = JSON.parse(
        String(
          await evaluate(`
            var count=0, name='', message='';
            try { ${exhaustQuickJSHeap} }
            catch(error) { count=heap.length; heap=null; name=error.name; message=error.message; }
            JSON.stringify({count,name,message});
          `),
        ),
      );
      expect(result.count).toBe(0); // Allocation rejected before any block enters heap.
      expect(result.name).toBe('InternalError');
      expect(result.message).toContain('memory');
      expect(await evaluate('40+2')).toBe(42); // Caught OOM and released heap leave the VM usable.
    } finally {
      vm.dispose();
    }
  });
