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
    if (url.pathname === '/zip') {
      const code = url.searchParams.get('zn');
      if (code === 'error-truncated' || code === 'errortruncated') {
        res.writeHead(503, { 'content-length': 200, connection: 'close' });
        res.end('partial');
      } else if (code === 'error-large' || code === 'errorlarge') {
        res.writeHead(503);
        res.end(Buffer.alloc(2 * 1024 * 1024 + 1));
      } else if (code === 'error-open' || code === 'erroropen') {
        res.writeHead(503);
        res.flushHeaders(); // Intentionally never end the body; the ZIP client must close it.
      } else if (code === 'legacy' || code === 'utf16') {
        const prefix =
          '<?xml version="1.0" encoding="' +
          (code === 'legacy' ? 'Shift_JIS' : 'UTF-16') +
          '"?><ZIP_result><value/><value/><value/><value/><value state="';
        const suffix =
          '"/><value city="C"/><value address="none"/><value company="none"/></ZIP_result>';
        // Fixed Shift_JIS bytes for 東京都; no HTTP charset, just the XML declaration.
        res.setHeader('content-type', 'text/xml');
        res.end(
          code === 'legacy'
            ? Buffer.concat([
                Buffer.from(prefix),
                Buffer.from('938c8b9e9373', 'hex'),
                Buffer.from(suffix),
              ])
            : Buffer.from('\ufeff' + prefix + '東京都' + suffix, 'utf16le'),
        );
      } else if (code === 'error' || code === '4000000') {
        res.writeHead(503, { 'content-type': 'text/xml; charset=unsupported' });
        res.end('not XML');
      } else if (code === 'malformed' || code === '5000000') res.end('<ZIP_result><value>');
      else if (code === 'empty' || code === '0000000') res.end('<ZIP_result/>');
      else if (code === 'short') res.end('<ZIP_result><value/></ZIP_result>');
      else {
        res.setHeader('content-type', 'text/xml; charset=UTF-8');
        const tail =
          code === 'partial'
            ? '<value address="none"/><value company="none"/>'
            : '<value address="神宮前"/><value company="会社 &amp; 支店"/>';
        res.end(
          '<ZIP_result><result><value/><value/><value/><value/><value state="東京都"/><value city="渋谷区"/>' +
            tail +
            '</result></ZIP_result>',
        );
      }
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
