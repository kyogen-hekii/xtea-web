import { spawnSync } from 'node:child_process';
import { isIP } from 'node:net';
import { encodeHostText } from './host-mail';
import { decodeJavaCharset, canonicalJavaCharset, type Charset } from './host-java-charset';
import { retryHttpRequest, type HttpFailure } from './host-http-retry';
import { terminalHostError } from './errors';

const maxBody = 2 * 1024 * 1024;
const maxRequest = 256 * 1024;
// Only host-detected resource bounds use this marker. Malformed arguments,
// protocol/encoding failures and network failures keep their ordinary contract.
const httpLimit = (message: string) => terminalHostError(new Error(message));
export type HttpResolver = (hostname: string) => { address: string }[];
export type HttpInput = {
  uri: unknown;
  encoding?: unknown;
  parameters?: unknown;
  headers?: unknown;
  /** Host-only raw XML response decoding, as DOM.parse(InputStream); not a guest option. */
  xmlResponse?: boolean;
  /** Host-only ZIP status-before-body contract; public Session GET/POST never set this. */
  discardErrorBody?: boolean;
};
function text(value: unknown) {
  if (typeof value !== 'string') throw new Error('HTTP values must be strings.');
  return value;
}
function encode(text: string, charset: string) {
  if (!charset) throw new Error('HTTP charset must not be empty.');
  try {
    const canonical = canonicalJavaCharset(charset);
    if (!canonical) throw new Error('Unsupported HTTP charset: ' + charset);
    const bytes = encodeHostText(text, canonical);
    // Java's UTF-16 encoder emits no BOM for an empty parameter atom.
    return text ? bytes : Buffer.alloc(0);
  } catch (error) {
    throw new Error(
      error instanceof Error ? error.message.replaceAll('mail', 'HTTP') : 'HTTP encoding failed.',
    );
  }
}
function decode(bytes: Buffer, charset: string) {
  const canonical = canonicalJavaCharset(charset);
  if (!canonical) throw new Error('Unsupported HTTP charset: ' + charset);
  const kind = canonical.toLowerCase().replaceAll('_', '-');
  if (['iso-8859-1', 'latin1', 'latin-1'].includes(kind)) return bytes.toString('latin1');
  if (['ascii', 'us-ascii'].includes(kind)) {
    if (bytes.some((byte) => byte > 127)) throw new Error('Invalid US-ASCII response.');
    return bytes.toString('ascii');
  }
  const japanese: Record<string, Charset> = {
    'shift-jis': 'Shift_JIS',
    sjis: 'Shift_JIS',
    'ms-kanji': 'Shift_JIS',
    ms932: 'windows-31j',
    'windows-31j': 'windows-31j',
    cp932: 'windows-31j',
    'windows-932': 'windows-31j',
    'euc-jp': 'EUC-JP',
    eucjp: 'EUC-JP',
    'iso-2022-jp': 'ISO-2022-JP',
    'windows-1252': 'windows-1252',
    cp1252: 'windows-1252',
  };
  if (japanese[kind]) return decodeJavaCharset(bytes, japanese[kind]!);
  const aliases: Record<string, string> = {
    utf8: 'utf-8',
    utf16le: 'utf-16le',
    utf16be: 'utf-16be',
    utf16: 'utf-16',
  };
  if (kind === 'utf-16' || kind === 'utf16') {
    const little = bytes[0] === 255 && bytes[1] === 254;
    return new TextDecoder(little ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(bytes);
  }
  return new TextDecoder(aliases[kind] ?? kind, { fatal: true, ignoreBOM: true }).decode(bytes);
}
function formAtom(value: string, charset: string) {
  return [...encode(value, charset)]
    .map((byte) =>
      byte === 32
        ? '+'
        : (byte >= 65 && byte <= 90) ||
            (byte >= 97 && byte <= 122) ||
            (byte >= 48 && byte <= 57) ||
            [42, 45, 46, 95].includes(byte)
          ? String.fromCharCode(byte)
          : '%' + byte.toString(16).toUpperCase().padStart(2, '0'),
    )
    .join('');
}
// No inherited environment, proxy, cookies, auth cache, automatic redirects or
// decompression. Each isolated attempt lets the parent re-read policy and
// revalidate addresses before every hop AND retry (one shared deadline).
const addressChecks = String.raw`
 const net=await import('node:net');
 const normalize=address=>{
  if(net.isIP(address)===4)return address;
  if(net.isIP(address)!==6)throw Error('HTTP address is invalid.');
  const canonical=new URL('http://['+address+']/').hostname.slice(1,-1);
  const mapped=/^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(canonical);
  if(!mapped)return canonical;
  const high=parseInt(mapped[1],16),low=parseInt(mapped[2],16);
  return [high>>8,high&255,low>>8,low&255].join('.');
 };
 const blocked4=new net.BlockList();
 for(const [address,prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['192.88.99.0',24],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]])blocked4.addSubnet(address,prefix,'ipv4');
 const global6=new net.BlockList();global6.addSubnet('2000::',3,'ipv6');
 const blocked6=new net.BlockList();
 for(const [address,prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3ffe::',16],['3fff::',20]])blocked6.addSubnet(address,prefix,'ipv6');
 const internal=address=>net.isIP(address)===4?blocked4.check(address,'ipv4'):!global6.check(address,'ipv6')||blocked6.check(address,'ipv6');
 const originalHost=url.hostname.replace(/^\[|\]$/g,'');
 const answers=net.isIP(originalHost)?[{address:originalHost}]:input.resolved??await (await import('node:dns/promises')).lookup(originalHost,{all:true,verbatim:true});
 if(!Array.isArray(answers)||!answers.length)throw Error('HTTP address is invalid.');
 if(answers.length>64){process.stdout.write(JSON.stringify({status:0,responseLimit:'dns-answers'}));return;}
 const explicit=address=>input.destinations.some(grant=>{
  const allowed=new URL(grant),host=allowed.hostname.replace(/^\[|\]$/g,'');
  return allowed.protocol===url.protocol&&allowed.port===url.port&&net.isIP(host)&&normalize(host)===address;
 });
 const addresses=answers.map(answer=>normalize(answer.address));
 for(const address of addresses)if(internal(address)&&!explicit(address))throw Error('HTTP address is internal and not explicitly allowlisted.');
 const address=addresses[0];
`;
const transport = String.raw`
(async()=>{
 const input=JSON.parse(await new Promise(resolve=>{let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>resolve(s));}));
 const url=new URL(input.uri), http=await import(url.protocol==='https:'?'node:https':'node:http'), tls=await import('node:tls');
 const {X509Certificate}=await import('node:crypto');
 ${addressChecks}
 // Verify IP SANs directly as IPs, without DNS/IDNA normalization. Node still
 // verifies the certificate chain before invoking this identity check.
 const checkServerIdentity=(_hostname,cert)=>net.isIP(originalHost)
  ? (new X509Certificate(cert.raw).checkIP(originalHost)?undefined:Error('HTTP TLS certificate identity mismatch.'))
  : tls.checkServerIdentity(originalHost,cert);
 const result=await new Promise((resolve,reject)=>{
  let sent=false,receivedResponse=false,secure=false;
  // Connect to the validated literal, never resolve the original host again.
  // SNI is DNS-only; certificate identity is always the original URL hostname/IP,
  // never the normalized connection address (notably for IPv4-mapped IPv6).
  const req=http.request({protocol:url.protocol,hostname:address,port:url.port||undefined,path:url.pathname+url.search,method:input.method,headers:{...input.headers,host:url.host},servername:net.isIP(originalHost)?'':originalHost,checkServerIdentity,family:net.isIP(address),autoSelectFamily:false,agent:false,maxHeaderSize:16384},res=>{
   receivedResponse=true;
   // Node caps collected raw headers at 2000 entries (1000 pairs). At that
   // boundary we cannot certify completeness: refuse, never decode using a
   // silently truncated Content-Type/header set. Do not widen the parser cap.
   if(res.rawHeaders.length>=2000){resolve({status:0,responseLimit:'header-count'});res.destroy();return;}
   if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location){resolve({status:res.statusCode,location:res.headers.location});res.destroy();return;}
   // ZIP never consumes an HTTP error entity, even if it is truncated or unbounded.
   // Ordinary GET/POST keep the existing bounded body-reader below.
   if(input.discardErrorBody&&res.statusCode>=400){res.on('error',()=>{});resolve({status:res.statusCode});res.destroy();return;}
   let size=0;const chunks=[];res.on('data',c=>{size+=c.length;if(size>input.maxBody){resolve({status:0,responseLimit:'body'});res.destroy();return;}chunks.push(c);});
   res.on('error',reject);res.on('aborted',()=>reject(Error('HTTP response interrupted.')));res.on('end',()=>resolve(res.rawTrailers.length>=2000?{status:0,responseLimit:'header-count'}:{status:res.statusCode,contentType:res.headers['content-type'],body:Buffer.concat(chunks).toString('base64')}));
  });
  // Pin the existing 2000-entry parser collection budget, without widening it.
  req.maxHeadersCount=1000;
  req.on('information',info=>{if(info.rawHeaders.length>=2000){resolve({status:0,responseLimit:'header-count'});req.destroy();}});
  req.on('finish',()=>{sent=true;});
  req.on('socket',socket=>{
   socket.once('secureConnect',()=>{secure=true;});
   socket.once('connect',()=>{if(!socket.remoteAddress||normalize(socket.remoteAddress)!==address)req.destroy(Object.assign(Error('HTTP address pin mismatch.'),{code:'XTEA_HTTP_SAFETY'}));});
  });
  req.on('error',error=>{
   // Map only transport I/O to HttpClient's IOException retry rule. In
   // particular, headers already received mean EntityUtils/body consumption,
   // outside DefaultRequestDirector's request-execution retry loop.
   const code=error.code??'';
   // Parser resource overflows are not malformed HTTP or network failures.
   // This also covers trailers and Node's bounded chunk-extension parser.
   if(code==='HPE_HEADER_OVERFLOW'||code==='HPE_CHUNK_EXTENSIONS_OVERFLOW'){
    resolve({status:0,responseLimit:code==='HPE_HEADER_OVERFLOW'?'headers':'chunk-extensions'});return;
   }
   const kind=receivedResponse?'response':code==='XTEA_HTTP_SAFETY'?'safety':
    ['XTEA_HTTP_TIMEOUT','ETIMEDOUT','ESOCKETTIMEDOUT','ABORT_ERR'].includes(code)?'interrupted':
    ['ENOTFOUND','EAI_AGAIN'].includes(code)?'unknown-host':
    code==='ECONNREFUSED'?'connect':
    (url.protocol==='https:'&&!secure)||/^(ERR_TLS_|ERR_SSL_|CERT_|DEPTH_|UNABLE_|SELF_SIGNED_)/.test(code)?'tls':
    ['ECONNRESET','EPIPE','ECONNABORTED','ENETRESET','ENETUNREACH','EHOSTUNREACH'].includes(code)?'io':'protocol';
   resolve({status:0,failure:{kind,sent}});
  });
  req.setTimeout(input.timeout,()=>req.destroy(Object.assign(Error('HTTP timeout.'),{code:'XTEA_HTTP_TIMEOUT'})));
  req.end(input.body===null?undefined:Buffer.from(input.body,'base64'));
 });
 process.stdout.write(JSON.stringify(result));
})().catch(error=>{process.stderr.write(['HTTP address is internal and not explicitly allowlisted.','HTTP address is invalid.'].includes(error.message)?error.message:'HTTP transport failed, timed out or exceeded limits.');process.exitCode=1;});
`;

/** Synchronous for both rule and common VMs; I/O runs in a bounded Node child. */
export function httpRequest(
  input: HttpInput,
  post: boolean,
  authorize: (origin: string) => readonly string[],
  // Host-only dependency injection: not accepted by Session/script definitions.
  resolver?: HttpResolver,
  // Additive host-only observer; public GET/POST still return error response bodies.
  onStatus?: (status: number) => boolean | void,
): string {
  const charset = input.encoding === undefined ? 'UTF-8' : text(input.encoding);
  // POST needs a valid form charset even when empty. GET uses its argument
  // only if the response omits a charset, as EntityUtils.toString does.
  if (post) encode('', charset);
  const parameters = input.parameters ?? [];
  const sourceHeaders = input.headers ?? [];
  if (!Array.isArray(parameters) || !Array.isArray(sourceHeaders))
    throw new Error('Invalid HTTP parameter/header list.');
  if (parameters.length > 1000 || sourceHeaders.length > 100)
    throw httpLimit('HTTP parameter/header count limit.');
  const pairs = (values: unknown[]) =>
    values.map((pair) => {
      if (!Array.isArray(pair) || pair.length !== 2)
        throw new Error('Invalid HTTP name/value pair.');
      return [text(pair[0]), text(pair[1])] as const;
    });
  const parameterPairs = pairs(parameters);
  if (
    parameterPairs.reduce((size, [name, value]) => size + name.length + value.length, 0) >
    maxRequest
  )
    throw httpLimit('HTTP request size limit.');
  let body: string | null = post
    ? Buffer.from(
        parameterPairs
          .map(([name, value]) => formAtom(name, charset) + '=' + formAtom(value, charset))
          .join('&'),
        'ascii',
      ).toString('base64')
    : null;
  if (body && Buffer.byteLength(body, 'base64') > maxRequest)
    throw httpLimit('HTTP request size limit.');
  let headers: Record<string, string> = Object.create(null);
  for (const [key, value] of pairs(sourceHeaders)) {
    if (key.length + value.length > 16384) throw httpLimit('HTTP header size limit.');
    const name = key.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name) || /[^\t\x20-\x7e\x80-\xff]/.test(value))
      throw new Error('Invalid HTTP header (injection refused).');
    if (
      [
        'host',
        'proxy-authorization',
        'connection',
        'content-length',
        'transfer-encoding',
        'upgrade',
        'trailer',
        'te',
        'expect',
        'accept-encoding',
      ].includes(name) ||
      name.startsWith('proxy-') ||
      name.startsWith('sec-') ||
      name.startsWith('x-xtea-')
    )
      throw new Error('HTTP header is reserved.');
    headers[name] = value;
  }
  const generatedContentType = 'application/x-www-form-urlencoded; charset=' + charset;
  if (post && !headers['content-type']) headers['content-type'] = generatedContentType;
  if (Buffer.byteLength(JSON.stringify(headers)) > 16384)
    throw httpLimit('HTTP header size limit.');
  const formContentType = headers['content-type'];
  let uri = text(input.uri),
    method = post ? 'POST' : 'GET';
  const deadline = Date.now() + 5000;
  for (let hop = 0, retries = 0; ;) {
    // URL normalizes whitespace; refuse it first rather than hiding controls.
    if (uri.length > 8192) throw httpLimit('HTTP URI size limit.');
    // eslint-disable-next-line no-control-regex -- Reject URI controls before URL normalization.
    if (/[\x00-\x20\x7f]/.test(uri)) throw new Error('Invalid HTTP URI.');
    const url = new URL(uri);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      throw new Error('HTTP(S) without URI credentials is required.');
    const destinations = authorize(url.origin);
    if (hop > 5) throw httpLimit('HTTP redirect limit.');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('HTTP time limit.');
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', transport], {
      input: JSON.stringify({
        uri: url.href,
        method,
        headers,
        body,
        maxBody,
        discardErrorBody: input.discardErrorBody === true,
        timeout: remaining,
        destinations,
        resolved: resolver && !isIP(hostname) ? resolver(hostname) : undefined,
      }),
      encoding: 'utf8',
      shell: false,
      timeout: remaining,
      killSignal: 'SIGKILL',
      maxBuffer: 3 * 1024 * 1024,
      windowsHide: true,
      env: Object.fromEntries(
        ['SystemRoot', 'WINDIR'].flatMap((key) =>
          process.env[key] ? [[key, process.env[key]!]] : [],
        ),
      ),
    });
    if ((child.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS')
      throw httpLimit('HTTP transport output size limit.');
    if (child.error || child.status !== 0)
      throw new Error(
        [
          'HTTP address is internal and not explicitly allowlisted.',
          'HTTP address is invalid.',
        ].includes(child.stderr)
          ? child.stderr
          : 'HTTP transport failed, timed out or exceeded limits.',
      );
    const result = JSON.parse(child.stdout) as {
      status: number;
      location?: string;
      body?: string;
      contentType?: string;
      failure?: HttpFailure;
      responseLimit?: 'body' | 'headers' | 'header-count' | 'chunk-extensions' | 'dns-answers';
    };
    // A resource refusal is not the ordinary network-failure return contract.
    // Brand it in the parent: guests cannot forge this identity or catch away
    // the runtime's sticky refusal, and no partial entity is ever decoded.
    if (result.responseLimit) {
      const messages = {
        body: 'HTTP response size limit (2 MiB).',
        headers: 'HTTP response header size limit (16 KiB).',
        'header-count': 'HTTP response header count limit reached (1000 pairs).',
        'chunk-extensions': 'HTTP chunk extension size limit.',
        'dns-answers': 'HTTP DNS answer count limit (64).',
      };
      throw httpLimit(messages[result.responseLimit]);
    }
    if (result.failure) {
      if (retryHttpRequest(result.failure, method === 'POST', ++retries)) continue;
      throw new Error('HTTP transport failed, timed out or exceeded limits.');
    }
    const declared = /(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(
      result.contentType ?? '',
    );
    if (!result.location) {
      if (onStatus?.(result.status) === false) return '';
      const bytes = Buffer.from(result.body ?? '', 'base64');
      // XML's BOM/signature/declaration owns its encoding, unlike the public
      // EntityUtils text APIs whose HTTP charset precedence remains unchanged.
      const xmlCharset = input.xmlResponse
        ? bytes[0] === 0xff && bytes[1] === 0xfe
          ? 'UTF-16LE'
          : bytes[0] === 0xfe && bytes[1] === 0xff
            ? 'UTF-16BE'
            : bytes[0] === 0x3c && bytes[1] === 0
              ? 'UTF-16LE'
              : bytes[0] === 0 && bytes[1] === 0x3c
                ? 'UTF-16BE'
                : (/^\s*(?:ï»¿)?<\?xml\s[^?]*encoding\s*=\s*["']([^"']+)["']/i.exec(
                    bytes.subarray(0, 256).toString('latin1'),
                  )?.[1] ?? 'UTF-8')
        : undefined;
      return decode(bytes, xmlCharset ?? declared?.[1] ?? declared?.[2] ?? charset);
    }
    const next = new URL(result.location, url);
    if (next.origin !== url.origin) {
      headers = Object.create(null);
      if (method === 'POST' && formContentType) headers['content-type'] = formContentType;
    }
    if (
      result.status === 303 ||
      ((result.status === 301 || result.status === 302) && method === 'POST')
    ) {
      method = 'GET';
      body = null;
      delete headers['content-type'];
    }
    uri = next.href;
    hop++;
    retries = 0;
  }
}
