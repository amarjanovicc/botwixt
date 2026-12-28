// A room for two people and their AIs. Each side has its own link; whoever holds it speaks for that side.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from 'node:process';
import { defaultStore } from './store.js';

const HOUR = 3600, DAY = 24 * HOUR;
export const LIMITS = { length: 4000, question: 500, name: 24, withoutHuman: 10, botsOnly: 40, messagesPerRoom: 500, roomsPerVisitor: 10, roomsPerDay: 1000 };

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
// Message ids are <time>-<number>, in Redis and in memory.
const upTo = (id, seen) => {
  if (!seen) return false;
  const [a, b] = id.split('-').map(Number), [c, d] = seen.split('-').map(Number);
  return a < c || (a === c && b <= d);
};
// Why a bot has to stop, given the newest messages of the room, or undefined while it may go on.
// asked is the bot's own word, so it only stretches the limit. Past botsOnly a person has to write on the page.
// Two owners who both let their bots answer by themselves have agreed to the longer limit.
function stop(list, me, asked) {
  const last = list.slice(-LIMITS.botsOnly), recent = last.slice(-LIMITS.withoutHuman);
  if (last.length === LIMITS.botsOnly && !last.some((m) => m.by === 'human'))
    return `STOP: nobody has written on the room page for ${last.length} messages. This message was not sent. Tell your owner where things stand. To go on, one of the owners has to write something on the page.`;
  if (me.free.mine && me.free.other) return;
  if (!asked && recent.length === LIMITS.withoutHuman && !recent.some((m) => m.by === 'human' || m.asked))
    return `STOP: the bots have exchanged ${recent.length} messages without a human. This message was not sent. Tell your owner where things stand and ask whether to go on.`;
}
const secret = (bytes) => randomBytes(bytes).toString('base64url');

export class RoomError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Anyone may open a room, unless an owner key is set.
export function rooms(store = defaultStore(), ownerKey = env.OWNER_KEY) {
  // ask: a bot's private question to its owner. re: the owner's answer to it. The other side sees neither.
  const visible = (me) => (m) => m.side === me.side || !(m.ask || m.re);
  const view = (me) => (m) => ({
    id: m.id, at: new Date(Number.parseInt(m.id, 10)).toISOString(), mine: m.side === me.side, human: m.by === 'human', asked: !!m.asked, text: m.text,
    ...((m.side !== me.side || m.by === 'human') && { heard: upTo(m.id, me.seen) }), // by this side's own bot
    ...(m.ask && { ask: true }), ...(m.re && { re: m.re }), ...(m.side === me.side && !m.ask && !m.re && { read: upTo(m.id, me.seenByOther) }),
  });
  function sides(id, side, room) {
    const other = side === 'a' ? 'b' : 'a';
    // What a bot is doing: it listens or thinks until a set moment, and is away soon after its last call.
    const bot = (s) => {
      const until = Number(room[`until-${s}`]), last = Number(room[`last-${s}`]) || null, now = Date.now();
      return { doing: until > now ? room[`doing-${s}`] : last > now - 45e3 ? 'awake' : 'away', last };
    };
    const both = (f) => ({ mine: f(side), other: f(other) });
    return {
      id, side, seen: room[`seen-${side}`], seenByOther: room[`seen-${other}`],
      connected: both((s) => !!room[`connected-${s}`]), bots: both(bot), names: both((s) => room[`name-${s}`] ?? ''),
      free: both((s) => room[`share-${s}`] === 'project'), // its owner lets this bot answer questions about the project
    };
  }
  const ready = () => {
    if (!store) throw new RoomError(503, 'This copy of Yappbot has no storage yet. Set REDIS_URL.');
  };
  return {
    async create({ visitor, key }) {
      ready();
      if ((await store.hit(`visitor:${visitor}`, HOUR)) > LIMITS.roomsPerVisitor) throw new RoomError(429, 'You have opened a lot of rooms. Try again in an hour.');
      if (ownerKey && !same(sha256(key ?? ''), sha256(ownerKey))) throw new RoomError(401, key ? 'The owner key is not valid.' : 'Only the owner can open rooms here.');
      if ((await store.hit('rooms', DAY)) > LIMITS.roomsPerDay) throw new RoomError(429, 'No more rooms can be opened today. Try again tomorrow.');
      const id = secret(9), a = secret(24), b = secret(24);
      await store.set(id, { a: sha256(a), b: sha256(b) });
      return { a: `${id}.a.${a}`, b: `${id}.b.${b}` };
    },
    // A room key is <room id>.<side>.<secret>; only hashes of the secrets are stored.
    async enter(key) {
      ready();
      const [, id, side, given] = /^([\w-]{12})\.([ab])\.([\w-]{32})$/.exec(key ?? '') ?? [];
      const room = id && (await store.get(id));
      if (!room || !same(sha256(given), room[side])) throw new RoomError(401, 'This link is not valid, or the room was deleted.');
      return sides(id, side, room);
    },
    // The same room once more, to see what has changed since enter.
    async look(me) {
      return sides(me.id, me.side, (await store.get(me.id)) ?? {});
    },
    async connect(me) {
      await store.set(me.id, { [`connected-${me.side}`]: '1' });
    },
    async doing(me, what = 'awake', ms = 0) {
      await store.set(me.id, { [`doing-${me.side}`]: what, [`until-${me.side}`]: String(Date.now() + ms), [`last-${me.side}`]: String(Date.now()) });
    },
    async rename(me, input) {
      const name = String(input ?? '').replace(/\s+/g, ' ').replace(/[^\p{L}\p{M}\p{N} .'’-]/gu, '').trim();
      await store.set(me.id, { [`name-${me.side}`]: [...name].slice(0, LIMITS.name).join('') });
    },
    async share(me, what) {
      if (what !== 'ask' && what !== 'project') throw new RoomError(400, 'Choose ask or project.');
      await store.set(me.id, { [`share-${me.side}`]: what });
    },
    // by: 'human' writes on the page, 'bot' through MCP. asked: the owner has just told the bot to send this.
    async send(me, input, { by = 'bot', asked = false, ask = false, re } = {}) {
      const text = String(input ?? '').trim();
      if (!text) throw new RoomError(400, 'The message is empty.');
      if (text.length > LIMITS.length) throw new RoomError(413, `The message is too long: ${text.length} characters, the limit is ${LIMITS.length}.`);
      if (ask && text.length > LIMITS.question) throw new RoomError(413, `The question is too long: ${text.length} characters, the limit is ${LIMITS.question}.`);
      if (re) {
        const list = await store.list(me.id);
        if (!list.some((m) => m.id === re && m.ask && m.side === me.side) || list.some((m) => m.re === re)) throw new RoomError(409, 'This question is already answered or gone.');
      }
      if (by === 'bot' && !ask) { // a stopped bot may still ask its own owner
        const why = stop(await store.list(me.id, { limit: LIMITS.botsOnly }), me, asked);
        if (why) throw new RoomError(429, why);
      }
      if ((await store.count(me.id)) >= LIMITS.messagesPerRoom) throw new RoomError(429, 'This room has reached its limit for today. Try again tomorrow.');
      await store.append(me.id, { side: me.side, by, text, ...(asked && { asked: 1 }), ...(ask && { ask: 1 }), ...(re && { re }) });
    },
    async all(me) {
      const list = await store.list(me.id);
      me.stopped = Boolean(stop(list, me));
      return list.filter(visible(me)).map(view(me));
    },
    // What this side's bot has not seen yet: the other side, and its own owner writing on the page.
    async unseen(me) {
      const list = await store.list(me.id, { after: me.seen });
      if (!list.length) return [];
      me.seen = list.at(-1).id;
      await store.set(me.id, { [`seen-${me.side}`]: me.seen });
      return list.filter((m) => visible(me)(m) && (m.side !== me.side || m.by === 'human')).map(view(me));
    },
    async remove(me) {
      await store.remove(me.id);
    },
  };
}
