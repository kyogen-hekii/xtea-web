// Offline fixture: launched only by delegate-pi.test.mjs, never by the wrapper CLI.
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
const scenario = JSON.parse(process.argv[2]);
const args = process.argv.slice(3),
  get = (key) => args[args.indexOf(key) + 1];
const file = get('--session');
let input = '';
for await (const b of process.stdin) input += b;
const emit = (e) => process.stdout.write(JSON.stringify(e) + '\n');
const append = (e) => fs.appendFileSync(file, JSON.stringify({ id: randomUUID(), ...e }) + '\n');
let header;
if (fs.existsSync(file)) header = JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0]);
else {
  header = { type: 'session', id: randomUUID(), version: 3, cwd: process.cwd() };
  append(header);
}
emit({
  ...header,
  ...(scenario.wrongSession ? { id: randomUUID() } : {}),
  ...(scenario.wrongCwd ? { cwd: fs.realpathSync(process.cwd() + '/..') } : {}),
});
if (scenario.delay) await new Promise((r) => setTimeout(r, scenario.delay));
if (scenario.stderr) process.stderr.write('private diagnostics must only be in stderr.log\n');
if (scenario.invalid) process.stdout.write('not json\n');
append({
  type: 'thinking_level_change',
  thinkingLevel: scenario.clamp ? 'low' : get('--thinking'),
});
const [provider, model] = get('--model').includes('/')
  ? get('--model').split('/')
  : ['fake', get('--model')];
const u = (n) => ({
  input: n,
  output: 2,
  cacheRead: 3,
  cacheWrite: 0,
  totalTokens: n + 5,
  cost: { total: 0.01 },
});
const message = {
  role: 'assistant',
  provider,
  model: scenario.wrongModel ? 'wrong' : model,
  content: [
    { type: 'thinking', thinking: 'private reasoning' },
    { type: 'text', text: 'Completed bounded task.' },
  ],
  stopReason: scenario.error
    ? 'error'
    : scenario.abort
      ? 'aborted'
      : scenario.toolOnly
        ? 'toolUse'
        : 'stop',
  usage: u(10),
};
if (scenario.toolOnly)
  message.content = [{ type: 'toolCall', name: 'read', id: 'tool-1', arguments: {} }];
emit({ type: 'agent_start' });
emit({
  type: 'message_update',
  usage: u(9999),
  assistantMessageEvent: { type: 'thinking_delta', delta: 'private reasoning' },
});
if (scenario.progress) {
  const progress = {
    ...message,
    content: [{ type: 'text', text: 'Progress only.' }],
    stopReason: 'toolUse',
  };
  emit({ type: 'message_end', message: progress });
  append({ type: 'message', message: progress });
}
if (!scenario.noFinal) {
  emit({ type: 'message_end', message });
  if (!scenario.skipPersist) append({ type: 'message', message });
}
if (scenario.compaction)
  append({ type: 'compaction', usage: u(20), summary: 'private old conversation' });
if (scenario.otherUsage) append({ type: 'usage', kind: 'cache_warm', usage: u(30) });
if (!scenario.noAgentEnd) emit({ type: 'agent_end', messages: scenario.noFinal ? [] : [message] });
process.exitCode = scenario.exit ?? 0;
