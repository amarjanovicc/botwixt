// Runs Yappbot on any machine with Node: `npm start`. On Vercel the files in api/ do this job.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { env } from 'node:process';
import { fileURLToPath } from 'node:url';
import { routes } from './lib/routes.js';

const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml', woff2: 'font/woff2' };
const { headers } = JSON.parse(readFileSync(new URL('vercel.json', import.meta.url), 'utf8')).headers[0];
const common = Object.fromEntries(headers.map((h) => [h.key, h.value]));

export function server(options) {
  const r = routes(options);
  const api = { '/api/rooms': { POST: r.create }, '/api/answer': { GET: r.question, POST: r.answer }, '/api/messages': { GET: r.messages, POST: r.write, PATCH: r.settings, DELETE: r.remove } };
  return http.createServer(async (q, res) => {
    const send = (status, more, body) => res.writeHead(status, { ...common, ...more }).end(body);
    try {
      const url = new URL(q.url, `${env.TRUST_PROXY && q.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${q.headers.host}`);
      const f = url.pathname.startsWith('/mcp/') ? r.mcp : url.pathname.startsWith('/unseen/') ? r.unseen : api[url.pathname]?.[q.method];
      if (!f) {
        const name = { '/': 'index.html', '/privacy': 'privacy.html', '/guide': 'guide.html' }[url.pathname] ?? url.pathname.slice(1);
        if (q.method !== 'GET' || !/^\w+\.(html|css|js|svg|woff2)$/.test(name)) return send(404);
        return send(200, { 'content-type': TYPES[name.split('.')[1]] }, readFileSync(new URL(`public/${name}`, import.meta.url)));
      }
      const chunks = [];
      let size = 0;
      for await (const c of q) {
        if ((size += c.length) > 100_000) return send(413);
        chunks.push(c);
      }
      const from = (env.TRUST_PROXY && q.headers['x-forwarded-for']) || q.socket.remoteAddress;
      const a = await f(new Request(url, { method: q.method, headers: { ...q.headers, 'x-forwarded-for': from }, ...(size && { body: Buffer.concat(chunks) }) }));
      send(a.status, Object.fromEntries(a.headers), Buffer.from(await a.arrayBuffer()));
    } catch (e) {
      if (e.code === 'ENOENT') return send(404);
      console.error(e);
      if (!res.headersSent) send(500);
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(env.PORT) || 3000;
  server().listen(port, () => console.log(`Yappbot is on http://localhost:${port}`));
}
