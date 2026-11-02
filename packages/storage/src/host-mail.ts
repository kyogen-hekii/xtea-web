import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { encodeJavaCharset } from './host-java-charset';

function encode(text: string, charset: string): Buffer {
  if (/\p{Surrogate}/u.test(text)) throw new Error('Invalid Unicode in mail text.');
  const kind = charset.toLowerCase().replaceAll('_', '-');
  if (['utf-8', 'utf8', ''].includes(kind)) return Buffer.from(text, 'utf8');
  if (['us-ascii', 'ascii'].includes(kind)) {
    // eslint-disable-next-line no-control-regex -- ASCII representability check, not text matching.
    if (/[^\x00-\x7f]/.test(text)) throw new Error('Character is not representable in US-ASCII.');
    return Buffer.from(text, 'ascii');
  }
  if (['iso-8859-1', 'latin1', 'latin-1'].includes(kind)) {
    if ([...text].some((char) => char.codePointAt(0)! > 255))
      throw new Error('Character is not representable in ISO-8859-1.');
    return Buffer.from(text, 'latin1');
  }
  if (['utf-16le', 'utf16le'].includes(kind)) return Buffer.from(text, 'utf16le');
  if (['utf-16be', 'utf16be'].includes(kind)) return Buffer.from(text, 'utf16le').swap16();
  if (['utf-16', 'utf16'].includes(kind))
    return Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
  if (['shift-jis', 'sjis', 'ms-kanji'].includes(kind)) return encodeJavaCharset(text, 'Shift_JIS');
  if (['ms932', 'windows-31j', 'cp932', 'windows-932'].includes(kind))
    return encodeJavaCharset(text, 'windows-31j');
  if (['euc-jp', 'eucjp'].includes(kind)) return encodeJavaCharset(text, 'EUC-JP');
  if (['windows-1252', 'cp1252'].includes(kind)) return encodeJavaCharset(text, 'windows-1252');
  if (kind === 'iso-2022-jp') return encodeJavaCharset(text, 'ISO-2022-JP');
  throw new Error('Unsupported mail charset: ' + charset);
}
// Shared strict encoder; HTTP and SMTP must not silently replace characters.
export { encode as encodeHostText };
const base64Lines = (bytes: Uint8Array) =>
  Buffer.from(bytes)
    .toString('base64')
    .match(/.{1,76}/g)
    ?.join('\r\n') ?? '';
function encodedHeader(text: string, charset: string) {
  // eslint-disable-next-line no-control-regex -- Reject header injection and MIME controls.
  if (/[\x00-\x1f\x7f]/.test(text)) throw new Error('Mail header contains a control character.');
  // Each encoded word stays below RFC 2047's 75-character limit, without splitting
  // a Unicode scalar or ISO-2022-JP escape state between words.
  const words: string[] = [];
  let chunk = '';
  for (const char of text) {
    if (encode(chunk + char, charset).length > 30 && chunk) {
      words.push(chunk);
      chunk = '';
    }
    chunk += char;
  }
  if (chunk || !words.length) words.push(chunk);
  return words
    .map((word) => `=?${charset}?B?${encode(word, charset).toString('base64')}?=`)
    .join('\r\n ');
}
function addresses(text: string) {
  const list = text.replaceAll(' ', '').split(',').filter(Boolean);
  if (list.some((address) => !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+$/.test(address)))
    throw new Error('Invalid mail address.');
  return list;
}
export function mailMessage(
  from: string,
  to: string,
  cc: string,
  subject: string,
  body: string,
  requestedCharset: string,
  attachment?: { name: string; bytes: Uint8Array },
) {
  const sender = addresses(from),
    recipients = addresses(to),
    copies = addresses(cc);
  if (sender.length !== 1 || !recipients.length)
    throw new Error('Mail requires one sender and at least one To recipient.');
  const charset = requestedCharset || 'UTF-8';
  if (!/^[A-Za-z0-9_-]+$/.test(charset)) throw new Error('Invalid mail charset.');
  const boundary = 'xtea-' + randomUUID();
  const headers = [
    `From: ${sender[0]}`,
    `To: ${recipients.join(', ')}`,
    ...(copies.length ? [`Cc: ${copies.join(', ')}`] : []),
    `Subject: ${encodedHeader(subject, charset)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];
  let data =
    headers.join('\r\n') +
    `\r\n\r\n--${boundary}\r\nContent-Type: text/plain; charset=${charset}\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Lines(encode(body, charset))}\r\n`;
  if (attachment)
    data += `--${boundary}\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="${encodedHeader(attachment.name, charset)}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Lines(attachment.bytes)}\r\n`;
  data += `--${boundary}--\r\n`;
  return { from: sender[0]!, recipients: [...recipients, ...copies], data };
}

// Kept as explicit JavaScript: this isolated transport must survive production
// bundling/minification and must not capture any parent lexical variable.
const transport = String.raw`
(async()=>{
  const net=await import('node:net');
  const input=JSON.parse(await new Promise(resolve=>{let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>resolve(s));}));
  const socket=net.createConnection({host:input.host,port:input.port});
  socket.setTimeout(3500,()=>socket.destroy(Error('SMTP timeout.')));
  let buffer='', lines=[], waiter, failure, received=0;
  const flush=()=>{if(waiter && (failure || lines.some(l=>/^\d{3} /.test(l)))){const w=waiter;waiter=null;w();}};
  socket.setEncoding('utf8');socket.on('data',chunk=>{received+=chunk.length;buffer+=chunk;if(received>65536 || buffer.length>16384){socket.destroy(Error('SMTP response limit.'));return;}let n;while((n=buffer.indexOf('\n'))>=0){lines.push(buffer.slice(0,n).replace(/\r$/,''));buffer=buffer.slice(n+1);}flush();});
  socket.on('error',e=>{failure=e;flush();});socket.on('close',()=>{failure=Error('SMTP connection closed.');flush();});
  const response=async expected=>{if(!failure && !lines.some(l=>/^\d{3} /.test(l)))await new Promise(r=>waiter=r);if(failure)throw failure;let last;while(lines.length){last=lines.shift();if(/^\d{3} /.test(last))break;}const code=Number(last.slice(0,3));if(!expected.includes(code))throw Error('SMTP rejected operation ('+code+').');};
  const command=async(text,codes)=>{socket.write(text+'\r\n');await response(codes);};
  try{
    await response([220]);await command('EHLO xtea.local',[250]);
    if(input.password){await command('AUTH LOGIN',[334]);await command(Buffer.from(input.user).toString('base64'),[334]);await command(Buffer.from(input.password).toString('base64'),[235]);}
    await command('MAIL FROM:<'+input.from+'>',[250]);
    for(const address of input.recipients)await command('RCPT TO:<'+address+'>',[250,251]);
    await command('DATA',[354]);await command(input.data.replace(/^\./gm,'..')+'\r\n.',[250]);
    socket.end('QUIT\r\n');
  }finally{socket.destroy();}
})().catch(error=>{process.stderr.write(/^SMTP rejected operation \(\d+\)\.$/.test(error.message)?error.message:'SMTP transport failed or timed out.');process.exitCode=1;});
`;
export function smtpSend(input: {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  recipients: string[];
  data: string;
}) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', transport], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    shell: false,
    timeout: 5000,
    killSignal: 'SIGKILL',
    maxBuffer: 8192,
    windowsHide: true,
    env: Object.fromEntries(
      ['SystemRoot', 'WINDIR'].flatMap((key) =>
        process.env[key] ? [[key, process.env[key]!]] : [],
      ),
    ),
  });
  if (child.error || child.status !== 0)
    throw new Error(child.stderr || 'SMTP transport failed or timed out.');
}
