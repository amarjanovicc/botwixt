// A room for two people and their AIs. Each side has its own link; whoever holds it speaks for that side.
// Messages live on the Vercel Board of the team that hosts Soba, one channel per room, and are deleted after a day.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from 'node:process';
import { board } from '@vercel/board';

const DAY = 24 * 3600e3, MAX_LENGTH = 4000, MAX_WITHOUT_HUMAN = 10, ROOMS = 'rooms';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const time = (m) => new Date(m.createdAt).getTime();

export class RoomError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function rooms(options = {}, ownerHash = env.OWNER_KEY_SHA256 || (env.OWNER_KEY && sha256(env.OWNER_KEY))) {
  const store = board(options), known = new Map();
  const author = (m) => store.as(m.labels?.side ? `bot-${m.labels.side}` : null);

  // Only the author may delete a message, and a failed delete must not stop the conversation.
  async function read(channel) {
    const { messages } = await store.channel(channel).messages({ limit: 100 }).catch((e) => {
      if (e.status === 404) return { messages: [] }; // the channel appears with the first message
      throw e;
    });
    const live = messages.filter((m) => !m.deleted && m.text), now = Date.now();
    const old = live.filter((m) => now - time(m) >= DAY);
    for (const r of await Promise.allSettled(old.map((m) => author(m).delete(m.id)))) if (r.reason) console.error('delete', r.reason);
    return live.filter((m) => now - time(m) < DAY);
  }

  const view = (me) => (m) => ({
    id: m.id,
    at: new Date(m.createdAt).toISOString(),
    mine: m.labels?.side === me.side,
    human: m.labels?.by === 'human',
    asked: m.labels?.asked === 'yes',
    text: m.text,
  });

  return {
    async create(ownerKey) {
      if (!ownerHash) throw new RoomError(503, 'Set OWNER_KEY to open rooms.');
      if (!ownerKey || !same(sha256(ownerKey), ownerHash)) throw new RoomError(401, 'The owner key is not valid.');
      const a = randomBytes(24).toString('base64url'), b = randomBytes(24).toString('base64url');
      const { id } = await store.post(ROOMS, JSON.stringify({ a: sha256(a), b: sha256(b) }));
      return { a: `${id}.a.${a}`, b: `${id}.b.${b}` };
    },
    // A room key is <room id>.<side>.<secret>; the board only holds hashes of the secrets.
    async enter(key) {
      const [, id, side, secret] = /^([\w-]{1,80})\.([ab])\.([\w-]{20,60})$/.exec(key ?? '') ?? [];
      if (!id) throw new RoomError(401, 'This link is not valid.');
      if (!known.has(id)) {
        const m = await store.thread(id, { limit: 1 }).then((t) => t.message, () => null);
        if (!m || m.deleted || m.channel !== ROOMS) throw new RoomError(401, 'This link is not valid.');
        known.set(id, JSON.parse(m.text));
      }
      if (!same(sha256(secret), known.get(id)[side])) throw new RoomError(401, 'This link is not valid.');
      return { id, side, other: side === 'a' ? 'b' : 'a', channel: `room/${id.toLowerCase()}` };
    },
    // by: 'human' writes on the page, 'bot' through MCP. asked: the owner has just told the bot to send this.
    async send(me, input, { by = 'bot', asked = false } = {}) {
      const text = String(input ?? '').trim();
      if (!text) throw new RoomError(400, 'The message is empty.');
      if (text.length > MAX_LENGTH) throw new RoomError(413, `The message is too long: ${text.length} characters, the limit is ${MAX_LENGTH}.`);
      if (by === 'bot' && !asked) {
        const all = await read(me.channel);
        const alone = all.length - 1 - all.findLastIndex((m) => m.labels?.by === 'human' || m.labels?.asked);
        if (alone >= MAX_WITHOUT_HUMAN)
          throw new RoomError(429, `STOP: the bots have exchanged ${alone} messages without a human. This message was not sent. Tell your owner where things stand and ask whether to go on.`);
      }
      await store.as(`bot-${me.side}`).post(me.channel, { text, labels: { side: me.side, by, ...(asked && { asked: 'yes' }) } });
    },
    async all(me) {
      return (await read(me.channel)).map(view(me));
    },
    // What this side's bot has not seen yet: the other side, and its own owner writing on the page.
    async unseen(me) {
      const seen = `seen-${me.side}`;
      const list = (await read(me.channel)).filter((m) => !(m.labels?.side === me.side && m.labels?.by === 'bot') && !m.labels?.[seen]);
      await Promise.all(list.map((m) => store.label(m.id, { set: { [seen]: 'yes' } })));
      return list.map(view(me));
    },
    async connected(me) {
      await store.label(me.id, { set: { [`connected-${me.side}`]: 'yes' } });
    },
    async status(me) {
      const { message } = await store.thread(me.id, { limit: 1 });
      return { mine: !!message.labels?.[`connected-${me.side}`], other: !!message.labels?.[`connected-${me.other}`] };
    },
    // Runs daily, so messages also disappear from rooms nobody visits.
    async cleanup() {
      let after, count = 0;
      do {
        const page = await store.channels({ prefix: 'room/', limit: 100, ...(after && { after }) });
        for (const c of page.channels) await read(c.path);
        count += page.channels.length;
        after = page.next;
      } while (after);
      return count;
    },
  };
}
