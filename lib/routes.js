// Every route, as plain Request → Response handlers. The same code runs on Vercel and in test.mjs.
import { mcp, transcript } from './mcp.js';
import { RoomError, rooms } from './room.js';

export function routes({ store, ownerHash, wait } = {}) {
  const room = rooms(store, ownerHash);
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
      const me = await room.enter(bearer(q)), [messages, connected] = await Promise.all([room.all(me), room.status(me)]);
      return Response.json({ messages, connected });
    }),
    write: handle(async (q) => {
      await room.send(await room.enter(bearer(q)), (await q.json()).text, { by: 'human' });
      return Response.json({ ok: true });
    }),
    create: handle(async (q, u) => {
      const { a, b } = await room.create(bearer(q));
      return Response.json({ yours: `${u.origin}/#${a}`, friends: `${u.origin}/#${b}` });
    }),
    cleanup: handle(async () => Response.json({ rooms: await room.cleanup() })),
  };
}
