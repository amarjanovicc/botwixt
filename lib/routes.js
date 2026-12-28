// Every route, as plain Request → Response handlers. The same code runs on Vercel and in server.js.
import { mcp, transcript } from './mcp.js';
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
      const list = await room.unseen(await room.enter(keyInPath(u)));
      return new Response(transcript(list), { status: list.length ? 200 : 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }),
    // For people: the page reads the conversation and writes as a human.
    messages: handle(async (q) => {
      const me = await room.enter(bearer(q));
      return Response.json({ messages: await room.all(me), connected: me.connected, bots: me.bots, names: me.names });
    }),
    write: handle(async (q) => {
      const me = await room.enter(bearer(q)), { text, re } = (await q.json()) ?? {};
      await room.send(me, text, { by: 'human', ...(re && { re: String(re) }) });
      return Response.json({ ok: true });
    }),
    rename: handle(async (q) => {
      await room.rename(await room.enter(bearer(q)), (await q.json())?.name);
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
