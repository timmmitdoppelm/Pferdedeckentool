import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const port = Number(process.env.PORT || 4178);
const server = createServer((req, res) => {
  let path;
  try { path = decodeURIComponent((req.url || '/').split('?')[0]); }
  catch { res.writeHead(400); res.end(); return; }
  const rel = path === '/' ? '/index.html' : path;
  if (rel.includes('..')) { res.writeHead(400); res.end(); return; }
  const file = new URL('.' + rel, root);
  if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
  const ext = rel.slice(rel.lastIndexOf('.'));
  res.writeHead(200, { 'content-type': types[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(file));
});

server.listen(port, '127.0.0.1');
