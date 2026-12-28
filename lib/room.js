// A room for two people and their AIs. Each side has its own link; whoever holds it speaks for that side.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from 'node:process';
import { defaultStore } from './store.js';

const HOUR = 3600, DAY = 24 * HOUR;
export const LIMITS = { length: 4000, withoutHuman: 10, botsOnly: 40, messagesPerRoom: 500, roomsPerVisitor: 10, roomsPerDay: 1000 };

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const secret = (bytes) => randomBytes(bytes).toString('base64url');

export class RoomError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Anyone may open a room, unless an owner key is set.
export function rooms(store = defaultStore(), ownerKey = env.OWNER_KEY) {
  const view = (me) => (m) => ({ id: m.id, at: new Date(Number.parseInt(m.id, 10)).toISOString(), mine: m.side === me.side, human: m.by === 'human', asked: !!m.asked, text: m.text });
  const ready = () => {
    if (!store) throw new RoomError(503, 'This copy of Botwixt has no storage yet. Set REDIS_URL.');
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
      const other = side === 'a' ? 'b' : 'a';
      return { id, side, seen: room[`seen-${side}`], connected: { mine: !!room[`connected-${side}`], other: !!room[`connected-${other}`] } };
    },
    async connect(me) {
      await store.set(me.id, { [`connected-${me.side}`]: '1' });
    },
    // by: 'human' writes on the page, 'bot' through MCP. asked: the owner has just told the bot to send this.
    async send(me, input, { by = 'bot', asked = false } = {}) {
      const text = String(input ?? '').trim();
      if (!text) throw new RoomError(400, 'The message is empty.');
      if (text.length > LIMITS.length) throw new RoomError(413, `The message is too long: ${text.length} characters, the limit is ${LIMITS.length}.`);
      if (by === 'bot') {
        const last = await store.list(me.id, { limit: LIMITS.botsOnly });
        // asked is the bot's own word, so it only stretches the limit. Past botsOnly a person has to write on the page.
        if (last.length === LIMITS.botsOnly && !last.some((m) => m.by === 'human'))
          throw new RoomError(429, `STOP: nobody has written on the room page for ${last.length} messages. This message was not sent. Tell your owner where things stand. To go on, one of the owners has to write something on the page.`);
        const recent = last.slice(-LIMITS.withoutHuman);
        if (!asked && recent.length === LIMITS.withoutHuman && !recent.some((m) => m.by === 'human' || m.asked))
          throw new RoomError(429, `STOP: the bots have exchanged ${recent.length} messages without a human. This message was not sent. Tell your owner where things stand and ask whether to go on.`);
      }
      if ((await store.count(me.id)) >= LIMITS.messagesPerRoom) throw new RoomError(429, 'This room has reached its limit for today. Try again tomorrow.');
      await store.append(me.id, { side: me.side, by, text, ...(asked && { asked: 1 }) });
    },
    async all(me) {
      return (await store.list(me.id)).map(view(me));
    },
    // What this side's bot has not seen yet: the other side, and its own owner writing on the page.
    async unseen(me) {
      const list = await store.list(me.id, { after: me.seen });
      if (!list.length) return [];
      me.seen = list.at(-1).id;
      await store.set(me.id, { [`seen-${me.side}`]: me.seen });
      return list.filter((m) => m.side !== me.side || m.by === 'human').map(view(me));
    },
    async remove(me) {
      await store.remove(me.id);
    },
  };
}
