/**
 * Vite plugin: serves the repo's Vercel functions (api/**) from the dev server,
 * so the local pilot runs the same handlers as production.
 */
import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Build a route list from files. Static segments beat [param], which beats [...rest]. */
export function buildRoutes(files) {
  return files
    .filter((f) => /\.(js|ts)$/.test(f) && !/\.test\.|\.d\.ts$/.test(f) && !f.split('/').some((s) => s.startsWith('_')))
    .map((file) => {
      const segments = file.replace(/\.(js|ts)$/, '').replace(/\/index$/, '').split('/');
      let score = 0;
      const pattern = segments.map((s) => {
        if (/^\[\[?\.\.\./.test(s)) { score += 100; return s.startsWith('[[') ? '(?:/.*)?' : '/.+'; }
        if (s.startsWith('[')) { score += 10; return '/[^/]+'; }
        return `/${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;
      }).join('');
      return { file, re: new RegExp(`^${pattern}/?$`), score };
    })
    .sort((a, b) => a.score - b.score);
}

function listFiles(dir, root) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    return e.isDirectory() ? listFiles(full, root) : [relative(root, full).split(sep).join('/')];
  });
}

export function pilotApiPlugin(root) {
  return {
    name: 'pilot-api',
    enforce: 'pre',
    configureServer(server) {
      const routes = buildRoutes(listFiles(join(root, 'api'), root));
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
        if (!url.pathname.startsWith('/api/')) return next();
        const route = routes.find((r) => r.re.test(url.pathname));
        try {
          if (!route) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: 'No such API route' }));
          }
          const mod = await server.ssrLoadModule(`/${route.file}`);
          const handler = mod.default ?? mod[req.method];
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
          headers.set('x-real-ip', req.socket.remoteAddress || '127.0.0.1');
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const hasBody = !['GET', 'HEAD'].includes(req.method || 'GET') && chunks.length > 0;
          const response = await handler(new Request(url, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined }), {
            waitUntil: (p) => { Promise.resolve(p).catch(() => {}); },
          });
          const out = Object.fromEntries(response.headers);
          delete out['content-encoding']; // fetch already decoded upstream bodies
          delete out['content-length'];
          res.writeHead(response.status, out);
          return res.end(Buffer.from(await response.arrayBuffer()));
        } catch (err) {
          console.error(`[pilot] ${req.method} ${url.pathname}: ${err.message}`);
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Handler failed' }));
        }
      });
    },
  };
}
