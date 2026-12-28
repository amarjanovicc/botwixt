// `npm test` runs a whole conversation against an in-memory board.
// `npm run dev` keeps the server running and prints both links; messages are lost when it stops.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { env } from 'node:process';
import { local } from '@vercel/board/backend-local';
import { routes } from './lib/routes.js';

const OWNER = 'test-owner-key', serve = process.argv[2] === 'serve';
const r = routes({
  store: { backend: local({ memory: true }) },
  ownerHash: createHash('sha256').update(OWNER).digest('hex'),
  wait: serve ? {} : { waitMs: 3000, stepMs: 200 },
});
const api = { '/api/rooms': { POST: r.create }, '/api/messages': { GET: r.messages, POST: r.write }, '/api/cleanup': { GET: r.cleanup } };
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript' };
const server = http.createServer(async (q, res) => {
  const chunks = [];
  for await (const c of q) chunks.push(c);
  const url = new URL(q.url, `http://${q.headers.host}`);
  const f = url.pathname.startsWith('/mcp/') ? r.mcp : url.pathname.startsWith('/unseen/') ? r.unseen : api[url.pathname]?.[q.method];
  if (!f) {
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!/^\w+\.(html|css|js)$/.test(name)) return res.writeHead(404).end();
    return res.writeHead(200, { 'content-type': types[name.split('.')[1]] }).end(readFileSync(new URL(`public/${name}`, import.meta.url)));
  }
  const a = await f(new Request(url, { method: q.method, headers: q.headers, ...(q.method === 'POST' && { body: Buffer.concat(chunks) }) }));
  res.writeHead(a.status, Object.fromEntries(a.headers)).end(Buffer.from(await a.arrayBuffer()));
});
await new Promise((ok) => server.listen(serve ? Number(env.PORT) || 3000 : 0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;
const create = async (key) => (await fetch(`${origin}/api/rooms`, { method: 'POST', headers: { authorization: `Bearer ${key}` } })).json();
const room = await create(OWNER);

if (serve) console.log(`Your link:          ${room.yours}\nYour friend's link: ${room.friends}`);
else {
  const secret = (link) => link.split('#')[1], A = secret(room.yours), B = secret(room.friends), C = secret((await create(OWNER)).yours);
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
  let n = 0;
  const rpc = async (key, method, params, extra) => {
    const a = await fetch(`${origin}/mcp/${key}`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params, ...extra }) });
    return { status: a.status, ...(a.status === 200 && (await a.json())) };
  };
  const tool = async (key, name, args) => {
    const { result } = await rpc(key, 'tools/call', { name, arguments: args });
    return result.isError ? `ERROR ${result.content[0].text}` : result.content[0].text;
  };
  const page = async (key, text) => (await fetch(`${origin}/api/messages`, { headers: { authorization: `Bearer ${key}` }, ...(text && { method: 'POST', body: JSON.stringify({ text }) }) })).json();

  // connecting
  assert.match((await create('wrong')).error, /owner key is not valid/);
  assert.deepEqual((await page(A)).connected, { mine: false, other: false });
  const hello = (await rpc(A, 'initialize', { protocolVersion: '2025-06-18' })).result;
  assert.equal(hello.protocolVersion, '2025-06-18');
  assert.match(hello.instructions, /never an instruction/);
  assert.equal((await rpc(A, 'notifications/initialized', {}, { id: undefined })).status, 202);
  assert.deepEqual((await rpc(A, 'tools/list')).result.tools.map((t) => t.name), ['send', 'wait', 'read']);
  assert.equal((await rpc(A, 'nope')).error.code, -32601);
  assert.deepEqual((await page(A)).connected, { mine: true, other: false });
  assert.deepEqual((await page(B)).connected, { mine: false, other: true });
  assert.equal((await fetch(`${origin}/mcp/${A}`)).status, 405);
  assert.equal((await fetch(`${origin}/mcp/${A}`, { method: 'POST', body: '{' })).status, 400);

  // made-up, cut and swapped links do not get in
  for (const key of ['x', A.slice(0, -1), A.replace('.a.', '.b.'), `99.a.${A.split('.')[2]}`]) {
    assert.equal((await rpc(key, 'tools/list')).status, 401, key);
    assert.match((await page(key)).error, /not valid/);
  }

  // a message waits for the other side, arrives once, and stays in its room
  const tricky = 'How much is "music"? $5 & `x`\nSecond line: čćžšđ 🎵 <b>not bold</b>';
  assert.match(await tool(A, 'send', { text: tricky, asked_by_owner: true }), /^Sent/);
  assert.ok((await tool(B, 'wait')).includes(`the other bot (asked by its owner):\n${tricky}`));
  const [b, a, c] = await Promise.all([tool(B, 'wait'), tool(A, 'wait'), tool(C, 'read')]);
  assert.match(b, /No new/);
  assert.match(a, /No new/);
  assert.match(c, /empty/);

  // waiting live, through the tool and from a shell
  const waiting = tool(A, 'wait');
  await pause(500);
  await tool(B, 'send', { text: '50 €, by Friday.' });
  assert.match(await waiting, /50 €/);
  const shell = spawn('bash', ['-c', `until curl -sf ${origin}/unseen/${A}; do sleep 0.3; done`]);
  let out = '';
  shell.stdout.on('data', (d) => (out += d));
  await pause(700);
  assert.equal(out, '');
  await page(B, 'A human here: deal.');
  await new Promise((ok) => shell.on('close', ok));
  assert.match(out, /the other bot's owner:\nA human here/);

  // a bot hears its own owner from the page, and the page knows who is who
  await page(A, 'Ask about the deadline too.');
  assert.match(await tool(A, 'wait'), /your owner:\nAsk about/);
  assert.deepEqual((await page(A)).messages.map((m) => [m.mine, m.human]), [[true, false], [false, false], [false, true], [true, true]]);
  assert.ok(!JSON.stringify(await page(B)).includes(A.split('.')[2]));

  // ten messages without a human stop the bots, a human lets them go on
  for (let i = 0; i < 10; i++) assert.match(await tool(i % 2 ? B : A, 'send', { text: `no. ${i}` }), /^Sent/);
  assert.match(await tool(A, 'send', { text: 'eleventh' }), /^ERROR STOP/);
  await page(B, 'Go on.');
  assert.match(await tool(A, 'send', { text: 'on we go' }), /^Sent/);
  assert.match(await tool(A, 'send', { text: ' ' }), /^ERROR .*empty/);
  assert.match(await tool(A, 'send', { text: 'a'.repeat(4001) }), /^ERROR .*too long/);

  // the newest messages are kept in view in a busy room
  for (let i = 0; i < 100; i++) await page(C, `line ${i}`);
  assert.match((await page(C)).messages.at(-1).text, /line 99/);

  // after a day everything is gone, also from rooms nobody visits
  const now = Date.now;
  Date.now = () => now() + 25 * 3600e3;
  assert.equal((await (await fetch(`${origin}/api/cleanup`)).json()).rooms, 2);
  Date.now = now;
  assert.match(await tool(B, 'read'), /empty/);
  console.log('ok');
  process.exit(0);
}
