import { afterEach, expect, test, vi } from 'vitest';
import { httpRequest, type HttpInput } from './host-http';
import { isTerminalHostError } from './errors';
const transport = vi.hoisted(() => ({ calls: 0, code: '' }));
vi.mock('node:child_process', () => ({
  spawnSync: () => {
    transport.calls++;
    return {
      error: Object.assign(Error('injected child failure'), { code: transport.code }),
      status: null,
      stderr: '',
      stdout: '',
    };
  },
}));
afterEach(() => {
  transport.calls = 0;
  transport.code = '';
});
const origin = 'http://example.test';
const localLimits: [string, Partial<HttpInput>][] = [
  ['parameter count', { parameters: Array.from({ length: 1001 }, () => ['a', 'b']) }],
  ['header count', { headers: Array.from({ length: 101 }, (_, i) => ['X-' + i, 'a']) }],
  ['request characters', { parameters: [['a', 'x'.repeat(262144)]] }],
  ['encoded request bytes', { parameters: [['a', 'é'.repeat(60000)]] }],
  ['individual header', { headers: [['X', 'x'.repeat(16384)]] }],
  ['generated header overhead', { headers: [['X', 'x'.repeat(16350)]] }],
  [
    'aggregate headers',
    {
      headers: [
        ['X-A', 'x'.repeat(8190)],
        ['X-B', 'x'.repeat(8190)],
      ],
    },
  ],
  ['URI length', { uri: origin + '/' + 'x'.repeat(8192) }],
];
test.each(localLimits)(
  'HTTP local %s resource refusal is branded before transport',
  (_name, input) => {
    let failure: unknown;
    try {
      httpRequest({ uri: origin, ...input }, true, () => [origin]);
    } catch (error) {
      failure = error;
    }
    expect(isTerminalHostError(failure)).toBe(true);
    expect(transport.calls).toBe(0);
  },
);
test.each(['ENOBUFS', 'ETIMEDOUT'])(
  'child %s distinguishes an output resource bound from ordinary network timeout',
  (code) => {
    transport.code = code;
    let failure: unknown;
    try {
      httpRequest({ uri: origin }, false, () => [origin]);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(isTerminalHostError(failure)).toBe(code === 'ENOBUFS');
    expect(transport.calls).toBe(1);
  },
);
