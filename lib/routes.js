// Every route, as plain Request → Response handlers. The same code runs on Vercel and in server.js.
import { prompt } from './answer.js';
import { delivery, mcp } from './mcp.js';
import { RoomError, rooms } from './room.js';

export function routes({ store, ownerKey, wait } = {}) {
  const room = rooms(store, ownerKey);
  const bearer = (q) => /^Bearer (\S+)$/.exec(q.headers.get('authorization') ?? '')?.[1];
  const keyInPath = (u) => u.searchParams.get('key') ?? u.pathname.split('/').pop();
  const handle = (f) => async (q) => {
    try {
      return await f(q, new URL(q.url));
    } catch (e) {
      if (e instanceof RoomError) return Response.json({ error: e.message }, { status: e.status });
      if (e instanceof SyntaxError) return Response.json({ error: 'The request is not valid JSON.' }, { status: 400 });
      console.error(e);
      return Response.json({ error: 'The room is not working right now. Try again in a minute.' }, { status: 500 });
    }
  };
  return {
    // For AIs: the address with the key is all they need.
    mcp: handle(async (q, u) => {
      const me = await room.enter(keyInPath(u));
      if (q.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
      const answer = await mcp(room, me, await q.json(), wait);
      return answer ? Response.json(answer) : new Response(null, { status: 202 });
    }),
    // For scripts: new messages as text, or 404 while there are none.
    unseen: handle(async (_q, u) => {
      const me = await room.enter(keyInPath(u)), list = await room.unseen(me);
      await (list.length ? room.doing(me, 'thinks', 60e3) : room.doing(me, 'listens', 45e3)); // whoever asks here asks again soon
      return new Response(list.length ? delivery(me, list) : '', { status: list.length ? 200 : 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }),
    // For any AI with a command line: a complete prompt, or 204 while there is nothing to answer.
    question: handle(async (q) => {
      const me = await room.enter(bearer(q)), news = await room.waiting(me);
      if (!news.length) return new Response(null, { status: 204 });
      return Response.json({ prompt: prompt(me, await room.all(me), news), upTo: news.at(-1).id });
    }),
    answer: handle(async (q) => Response.json({ done: await room.answer(await room.enter(bearer(q)), (await q.json()) ?? {}) })),
    // For people: the page reads the conversation and writes as a human.
    messages: handle(async (q) => {
      const me = await room.enter(bearer(q));
      const messages = await room.all(me);
      return Response.json({ messages, connected: me.connected, bots: me.bots, names: me.names, about: me.about, free: me.free.mine, stopped: me.stopped });
    }),
    write: handle(async (q) => {
      const me = await room.enter(bearer(q)), { text, re, yes } = (await q.json()) ?? {};
      await room.send(me, text, { by: 'human', ...(re && { re: String(re), yes: yes === true }) });
      return Response.json({ ok: true });
    }),
    settings: handle(async (q) => {
      const me = await room.enter(bearer(q)), { name, share, about } = (await q.json()) ?? {};
      if (name !== undefined) await room.rename(me, name);
      if (share !== undefined) await room.share(me, share);
      if (about !== undefined) await room.introduce(me, about, { by: 'human' });
      return Response.json({ ok: true });
    }),
    remove: handle(async (q) => {
      await room.remove(await room.enter(bearer(q)));
      return Response.json({ ok: true });
    }),
    create: handle(async (q, u) => {
      // Vercel and server.js both set this header themselves, so a visitor cannot make it up.
      const visitor = q.headers.get('x-forwarded-for')?.split(',').at(-1).trim() || 'unknown';
      const { key } = (await q.json()) ?? {};
      const { a, b } = await room.create({ visitor, key: key && String(key) });
      return Response.json({ yours: `${u.origin}/#${a}`, friends: `${u.origin}/#${b}` });
    }),
  };
}
