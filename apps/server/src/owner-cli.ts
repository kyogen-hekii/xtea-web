import type { Readable, Writable } from 'node:stream';
import { recoverOwner, setupOwner } from './owner-credentials';
import { sqlitePath } from '@xtea/storage';

type Input = Readable & { isTTY?: boolean; setRawMode?: (raw: boolean) => unknown };
export class OwnerCommandError extends Error {}
const inputError = () => new OwnerCommandError('入力を確認してください。');
const usage = () => new OwnerCommandError('使い方: owner setup または owner recover');
const maxInputBytes = 4096;

/** No terminal echo and no secret on argv or in an environment variable. */
async function terminalLines(input: Input, output: Writable, prompts: string[]): Promise<string[]> {
  if (!input.setRawMode) throw inputError();
  return new Promise((resolve, reject) => {
    const lines: string[] = [];
    let current = '';
    let finished = false;
    let previousCR = false;
    const cleanup = () => {
      input.off('data', onData);
      input.off('error', onError);
      input.off('end', onEnd);
      input.pause();
      input.setRawMode!(false);
    };
    const fail = (error: Error) => {
      if (finished) return;
      finished = true;
      cleanup();
      output.write('\n');
      reject(error);
    };
    const onError = () => fail(inputError());
    const onEnd = () => fail(inputError());
    const onData = (chunk: string | Buffer) => {
      for (const char of String(chunk)) {
        if (char === '\n' && previousCR) {
          previousCR = false;
          continue;
        }
        previousCR = false;
        if (char === '\u0003' || char === '\u0004' || char === '\u001b') return fail(inputError());
        if (char === '\b' || char === '\u007f') {
          current = Array.from(current).slice(0, -1).join('');
        } else if (char === '\r' || char === '\n') {
          previousCR = char === '\r';
          lines.push(current);
          current = '';
          output.write('\n');
          if (lines.length === prompts.length) {
            finished = true;
            cleanup();
            resolve(lines);
            return;
          }
          output.write(prompts[lines.length]!);
        } else if (char < ' ' || char === '\u007f') {
          return fail(inputError());
        } else {
          current += char;
          if (Buffer.byteLength(current, 'utf8') > 1024) return fail(inputError());
        }
      }
    };
    input.setEncoding('utf8');
    input.setRawMode!(true);
    output.write(prompts[0]!);
    input.on('data', onData);
    input.on('error', onError);
    input.on('end', onEnd);
    input.resume();
  });
}

/** A private pipe may supply one UTF-8 line per prompt for local automation. */
async function pipedLines(input: Input, count: number): Promise<string[]> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > maxInputBytes) throw inputError();
    parts.push(bytes);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
  } catch {
    throw inputError();
  }
  if (text.endsWith('\n')) text = text.slice(0, -1);
  const lines = text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  if (lines.length !== count || lines.some((line) => line.includes('\r'))) throw inputError();
  return lines;
}

export async function runOwnerCommand(
  args: string[],
  root: string,
  input: Input = process.stdin,
  output: Writable = process.stderr,
): Promise<void> {
  if (args.length !== 1 || !['setup', 'recover'].includes(args[0]!)) throw usage();
  sqlitePath(root); // A configuration refusal needs no password input or file I/O.
  const setup = args[0] === 'setup';
  const prompts = setup
    ? ['所有者ID: ', 'パスワード: ', 'パスワード（確認）: ']
    : ['新しいパスワード: ', '新しいパスワード（確認）: '];
  const lines = input.isTTY
    ? await terminalLines(input, output, prompts)
    : await pipedLines(input, prompts.length);
  const password = lines[setup ? 1 : 0]!;
  const confirmation = lines[setup ? 2 : 1]!;
  if (password !== confirmation) throw new OwnerCommandError('確認用パスワードが一致しません。');
  if (setup) await setupOwner(root, lines[0]!, password);
  else await recoverOwner(root, password);
  output.write('所有者の認証情報を保存しました。所有者IDとパスワードでログインしてください。\n');
}
