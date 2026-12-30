// Static server for the interactive demo in tools/live (run npm run dev).
import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../tools/live/', import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

export function demoServer(root = ROOT) {
  return createServer(async (req, res) => {
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (path.includes('\0') || path.includes('\\')) throw new URIError('bad path');
    } catch {
      res.writeHead(400).end('invalid path');
      return;
    }
    try {
      const base = await realpath(root);
      const file = await realpath(resolve(base, '.' + path + (path.endsWith('/') ? 'index.html' : '')));
      const rel = relative(base, file);
      if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
        res.writeHead(404).end('not found');
        return;
      }
      const bytes = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
      res.end(bytes);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : '';
      if (code === 'ENOENT' || code === 'ENOTDIR') res.writeHead(404).end('not found');
      else res.writeHead(500).end('read error');
    }
  });
}

if (import.meta.main) {
  const port = Number(process.env['PORT'] ?? 8080);
  demoServer().listen(port, () => console.log(`mpl live demo at http://localhost:${port}/`));
}
