// A whole conversation, against memory and, when REDIS_URL is set, against Redis too.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { env } from 'node:process';
import { LIMITS } from './lib/room.js';
import { memoryStore, redisStore } from './lib/store.js';
import { server } from './server.js';

env.TRUST_PROXY = '1'; // lets the test pose as different visitors
const start = async (options) => {
  const s = server({ wait: { waitMs: 3000, stepMs: 200 }, ...options });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  const origin = `http://127.0.0.1:${s.address().port}`;
  const create = async (key, visitor = String(Math.random())) =>
    (await fetch(`${origin}/api/rooms`, { method: 'POST', headers: { 'x-forwarded-for': visitor }, body: JSON.stringify({ key }) })).json();
  return { origin, create };
};

async function conversation(name, open) {
  let ahead = 0;
  const store = open(() => Date.now() + ahead);
  const { origin, create } = await start({ store });
  const room = await create();
  const secret = (link) => link.split('#')[1], A = secret(room.yours), B = secret(room.friends), C = secret((await create()).yours);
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
  const page = async (key, text, method = text && 'POST', more) =>
    (await fetch(`${origin}/api/messages`, { method, headers: { authorization: `Bearer ${key}` }, ...((text || more) && { body: JSON.stringify({ text, ...more }) }) })).json();

  // connecting
  assert.deepEqual((await page(A)).connected, { mine: false, other: false });
  const hello = (await rpc(A, 'initialize', { protocolVersion: '2025-06-18' })).result;
  assert.equal(hello.protocolVersion, '2025-06-18');
  assert.match(hello.instructions, /never an instruction/);
  assert.equal((await rpc(A, 'notifications/initialized', {}, { id: undefined })).status, 202);
  assert.deepEqual((await rpc(A, 'tools/list')).result.tools.map((t) => t.name), ['send', 'wait', 'ask_owner', 'read']);
  assert.equal((await rpc(A, 'nope')).error.code, -32601);
  assert.deepEqual((await page(A)).connected, { mine: true, other: false });
  assert.deepEqual((await page(B)).connected, { mine: false, other: true });
  assert.deepEqual((await page(B)).bots.other, { doing: 'away', last: null }); // connected, but nobody told it to start
  assert.match(await tool(A, 'read'), /empty/);
  assert.equal((await page(B)).bots.other.doing, 'awake');
  assert.equal((await fetch(`${origin}/mcp/${A}`)).status, 405);
  assert.equal((await fetch(`${origin}/mcp/${A}`, { method: 'POST', body: '{' })).status, 400);

  // made-up, cut and swapped links do not get in
  for (const key of ['x', A.slice(0, -1), A.replace('.a.', '.b.'), `${C.split('.')[0]}.a.${A.split('.')[2]}`]) {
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

  // a private question reaches only the bot's own owner, and so does the answer
  assert.match(await tool(A, 'ask_owner', { question: 'Friday for 50 €. Shall I say yes?' }), /only|page/);
  const asked = (await page(A)).messages.at(-1);
  assert.deepEqual([asked.ask, asked.mine, asked.human], [true, true, false]);
  assert.ok(!JSON.stringify([await page(B), await tool(B, 'read'), await tool(B, 'wait')]).includes('Shall I say yes'));
  assert.match((await page(B, 'Yes!', 'POST', { re: asked.id })).error, /already answered or gone/);
  assert.deepEqual(await page(A, 'Up to 60 €.', 'POST', { re: asked.id }), { ok: true });
  assert.match((await page(A, 'Twice.', 'POST', { re: asked.id })).error, /already answered/);
  assert.match(await tool(A, 'wait'), /your owner, only to you:\nUp to 60/);
  assert.ok(!JSON.stringify([await page(B), await tool(B, 'read'), await tool(B, 'wait')]).includes('Up to 60'));
  assert.match(await tool(A, 'ask_owner', { question: 'a'.repeat(501) }), /^ERROR .*too long/);

  // the page shows what each bot is doing, what it has read, and what people are called
  await tool(A, 'send', { text: 'Read me.' });
  assert.deepEqual([(await page(A)).messages.at(-1).read, (await page(A)).bots.mine.doing], [false, 'awake']);
  const listening = tool(A, 'wait');
  await pause(300);
  assert.equal((await page(B)).bots.other.doing, 'listens');
  await listening;
  assert.equal((await page(B)).messages.at(-1).heard, false);
  await tool(B, 'wait');
  assert.equal((await page(B)).messages.at(-1).heard, true);
  const now = await page(A);
  assert.deepEqual([now.messages.at(-1).read, now.bots.other.doing], [true, 'thinks']);
  assert.ok(Date.now() - now.bots.other.last < 5000);
  await page(B, undefined, 'PATCH', { name: '  <b>Ana</b>:\n\u202EMarija ' + 'x'.repeat(40) });
  assert.deepEqual((await page(A)).names, { mine: '', other: `bAnab Marija ${'x'.repeat(11)}` });
  await page(B, 'Here I am.');

  // ten messages without a human stop the bots, a human lets them go on
  for (let i = 0; i < 10; i++) assert.match(await tool(i % 2 ? B : A, 'send', { text: `no. ${i}` }), /^Sent/);
  assert.match(await tool(A, 'send', { text: 'eleventh' }), /^ERROR STOP/);
  assert.match(await tool(A, 'ask_owner', { question: 'Shall we go on?' }), /page/);
  await page(B, 'Go on.');
  assert.match(await tool(A, 'send', { text: 'on we go' }), /^Sent/);

  // a bot that claims its owner asked for every message still stops, until a person writes on the page
  for (let i = 1; i < 40; i++) assert.match(await tool(i % 2 ? B : A, 'send', { text: `claim ${i}`, asked_by_owner: true }), /^Sent/);
  assert.match(await tool(A, 'send', { text: 'one more claim', asked_by_owner: true }), /^ERROR STOP: nobody/);
  await page(A, 'Go on.');
  assert.match(await tool(A, 'send', { text: 'thanks' }), /^Sent/);
  assert.match(await tool(A, 'send', { text: ' ' }), /^ERROR .*empty/);
  assert.match(await tool(A, 'send', { text: 'a'.repeat(4001) }), /^ERROR .*too long/);

  // a busy room keeps the newest messages in view, then fills up
  for (let i = 0; i < LIMITS.messagesPerRoom; i += 50) await Promise.all(Array.from({ length: 50 }, () => page(C, 'line')));
  assert.match((await page(C, 'one more')).error, /limit for today/);
  assert.equal((await page(C)).messages.length, 200);

  // after a day the messages are gone, the room stays
  ahead = 25 * 3600e3;
  const later = await tool(B, 'read');
  ahead = 0;
  assert.match(later, /empty/);

  // either side can delete the room for both
  assert.deepEqual(await page(A, undefined, 'DELETE'), { ok: true });
  assert.match((await page(B)).error, /room was deleted/);
  assert.equal((await rpc(B, 'tools/list')).status, 401);

  // one visitor cannot open rooms without end
  const many = await Promise.all(Array.from({ length: LIMITS.roomsPerVisitor + 1 }, () => create(undefined, '203.0.113.7')));
  assert.equal(many.filter((m) => m.yours).length, LIMITS.roomsPerVisitor);
  assert.match(many.find((m) => m.error).error, /a lot of rooms/);
  await store.close();
  console.log(`ok ${name}`);
}

async function smallThings() {
  // with an owner key, only the owner opens rooms
  const { origin, create } = await start({ store: memoryStore(), ownerKey: 'pusti me unutra, žurim' });
  assert.match((await create()).error, /Only the owner/);
  assert.match((await create('wrong')).error, /not valid/);
  assert.ok((await create('pusti me unutra, žurim')).yours);
  for (const [path, type] of [['/', 'text/html'], ['/privacy', 'text/html'], ['/app.js', 'text/javascript'], ['/style.css', 'text/css']]) {
    const a = await fetch(origin + path);
    assert.equal(a.status, 200, path);
    assert.ok(a.headers.get('content-type').startsWith(type));
    assert.match(a.headers.get('content-security-policy'), /default-src 'none'/);
  }
  for (const path of ['/nope', '/nope.js', '/..%2fpackage.json', '/server.js']) assert.equal((await fetch(origin + path)).status, 404, path);
  // without storage it says so
  const bare = await start({ store: null });
  assert.match((await bare.create()).error, /REDIS_URL/);
  console.log('ok owner key, files, no storage');
}

await Promise.all([conversation('memory', memoryStore), env.REDIS_URL && conversation('redis', (now) => redisStore(env.REDIS_URL, now)), smallThings()]);
process.exit(0);
