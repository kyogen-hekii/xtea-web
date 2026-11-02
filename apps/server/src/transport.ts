import { readFileSync, lstatSync } from 'node:fs';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { createSecureContext } from 'node:tls';
import { isIP } from 'node:net';
import { createServer } from 'node:https';

export type TransportOptions = {
  hostname?: string;
  tls?: { certificate: string; key: string };
  publicOrigin?: string;
  trustedProxy?: { origin: string; address: string };
};
function httpsOrigin(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.origin !== value ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new Error('公開originはパスや認証情報を含まない正確なHTTPS originで指定してください。');
  return url;
}
function pem(path: string, privateKey: boolean) {
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size > 1024 * 1024 ||
    (privateKey && process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
  )
    throw Error('Invalid TLS file');
  return readFileSync(path);
}
/** Explicit owner startup configuration, never inferred from request headers. */
export function transportConfig(options: TransportOptions, port: number, devSkipLogin: boolean) {
  const hostname = options.hostname ?? process.env.XTEA_HOST ?? '127.0.0.1';
  const certificate = options.tls?.certificate ?? process.env.XTEA_TLS_CERT;
  const key = options.tls?.key ?? process.env.XTEA_TLS_KEY;
  const proxyOrigin = options.trustedProxy?.origin ?? process.env.XTEA_TRUSTED_PROXY_ORIGIN;
  const proxyAddress = options.trustedProxy?.address ?? process.env.XTEA_TRUSTED_PROXY_ADDRESS;
  const publicOrigin = options.publicOrigin ?? process.env.XTEA_PUBLIC_ORIGIN;
  if (devSkipLogin && (hostname !== '127.0.0.1' || proxyOrigin || proxyAddress))
    throw new Error('開発ログイン省略は127.0.0.1の直接ループバック接続でのみ利用できます。');
  if (!!certificate !== !!key || !!proxyOrigin !== !!proxyAddress || (certificate && proxyOrigin))
    throw new Error(
      'TLS証明書と鍵、または信頼するプロキシのHTTPS originと接続元IPを組で指定してください。',
    );
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(hostname);
  if (!loopback && !certificate && !proxyOrigin)
    throw new Error('ループバック以外で待ち受けるにはTLSまたは明示した信頼プロキシが必要です。');
  if (publicOrigin && !certificate) throw new Error('公開originにはTLS証明書と鍵が必要です。');
  const protocol = certificate ? 'https' : 'http';
  const host = hostname === '::1' ? '[::1]' : hostname;
  const origins =
    certificate && publicOrigin
      ? [httpsOrigin(publicOrigin).origin]
      : proxyOrigin
        ? [httpsOrigin(proxyOrigin).origin]
        : [`${protocol}://${host}:${port}`, `${protocol}://localhost:${port}`];
  if (certificate && !loopback && !publicOrigin)
    throw new Error('TLSの非ループバック待受にはXTEA_PUBLIC_ORIGINも指定してください。');
  if (proxyAddress && !isIP(proxyAddress))
    throw new Error('信頼プロキシの接続元は単一のIPアドレスで指定してください。');
  let tls;
  if (certificate && key) {
    try {
      const cert = pem(certificate, false),
        privateKey = pem(key, true);
      const leaf = new X509Certificate(cert);
      const now = Date.now();
      const name = new URL(origins[0]!).hostname.replace(/^\[|\]$/g, '');
      if (
        now < Date.parse(leaf.validFrom) ||
        now >= Date.parse(leaf.validTo) ||
        !leaf.checkPrivateKey(createPrivateKey(privateKey)) ||
        !(isIP(name) ? leaf.checkIP(name) : leaf.checkHost(name))
      )
        throw Error('Invalid certificate');
      createSecureContext({ cert, key: privateKey, minVersion: 'TLSv1.2' });
      tls = {
        createServer,
        serverOptions: { cert, key: privateKey, minVersion: 'TLSv1.2' as const },
      };
    } catch {
      throw new Error(
        'TLS証明書・秘密鍵・有効期限・公開ホスト名・ファイル権限を確認してください。',
      );
    }
  }
  const proxy = proxyOrigin ? { origin: origins[0]!, address: proxyAddress! } : undefined;
  return { hostname, origins: [...new Set(origins)], tls, proxy };
}

/** Authenticate the transport peer BEFORE accepting forwarding metadata. Static
 * external origin determines request URL/Secure cookies; arbitrary Forwarded,
 * X-Forwarded-* and Host values cannot add an allowed browser origin. */
export function proxyRequest(
  request: Request,
  peer: string | undefined,
  proxy: { origin: string; address: string },
): Request | undefined {
  const normalized = peer?.replace(/^::ffff:/, '');
  const url = new URL(proxy.origin);
  if (
    normalized !== proxy.address.replace(/^::ffff:/, '') ||
    request.headers.get('x-forwarded-proto') !== 'https' ||
    request.headers.get('x-forwarded-host')?.toLowerCase() !== url.host.toLowerCase()
  )
    return undefined;
  const incoming = new URL(request.url);
  return new Request(proxy.origin + incoming.pathname + incoming.search, request);
}
