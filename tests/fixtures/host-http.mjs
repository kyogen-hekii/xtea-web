import http from 'node:http';
import { writeFileSync } from 'node:fs';
const requests = [];
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const url = new URL(req.url, 'http://localhost');
    const body = Buffer.concat(chunks).toString('ascii');
    const charset = /charset=([^;\s]+)/i.exec(req.headers['content-type'] ?? '')?.[1] ?? 'UTF-8';
    const decodeAtom = (atom) => {
      const bytes = Buffer.from(
        atom
          .replaceAll('+', ' ')
          .replace(/%([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
        'latin1',
      );
      const label = /^(MS932|windows-31j)$/i.test(charset)
        ? 'shift_jis'
        : /^UTF-16$/i.test(charset)
          ? bytes[0] === 255
            ? 'utf-16le'
            : 'utf-16be'
          : charset;
      return new TextDecoder(label).decode(bytes);
    };
    const parameters =
      (req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded') && body
        ? body.split('&').map((pair) => pair.split('=').map(decodeAtom))
        : [];
    requests.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body,
      parameters,
    });
    writeFileSync(process.argv[2], JSON.stringify(requests));
    if (url.pathname === '/timeout') return;
    if (url.pathname === '/redirect') {
      res.writeHead(Number(url.searchParams.get('status') || 302), {
        location: url.searchParams.get('to'),
      });
      res.end();
      return;
    }
    if (url.pathname === '/loop') {
      res.writeHead(302, { location: '/loop' });
      res.end();
      return;
    }
    if (url.pathname === '/large') {
      res.end(Buffer.alloc(2 * 1024 * 1024 + 1));
      return;
    }
    if (url.pathname === '/broken') {
      res.writeHead(200, { 'content-length': 200 });
      res.write('partial');
      res.destroy();
      return;
    }
    if (url.pathname === '/bytes') {
      if (url.searchParams.has('type')) res.setHeader('content-type', url.searchParams.get('type'));
      res.end(Buffer.from(url.searchParams.get('hex'), 'hex'));
      return;
    }
    if (url.pathname === '/xml') {
      res.end('<ZIP_result><address>local address</address></ZIP_result>');
      return;
    }
    if (url.pathname === '/status') res.statusCode = 503;
    res.setHeader('set-cookie', 'remote=never-forward');
    if (url.pathname === '/echo') res.setHeader('content-type', 'application/json; charset=UTF-8');
    res.end(url.pathname === '/echo' ? JSON.stringify(requests.at(-1)) : 'local response');
  });
});
server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port) + '\n'));
