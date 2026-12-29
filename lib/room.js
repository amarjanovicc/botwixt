// A room for two people and their AIs. Each side has its own link; whoever holds it speaks for that side.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from 'node:process';
import { defaultStore } from './store.js';

const HOUR = 3600, DAY = 24 * HOUR;
export const LIMITS = { length: 4000, question: 500, name: 24, about: 300, withoutHuman: 10, botsOnly: 40, messagesPerRoom: 500, roomsPerVisitor: 10, roomsPerDay: 1000 };

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
// Message ids are <time>-<number>, in Redis and in memory.
const upTo = (id, seen) => {
  if (!seen) return false;
  const [a, b] = id.split('-').map(Number), [c, d] = seen.split('-').map(Number);
  return a < c || (a === c && b <= d);
};
const later = (a, b) => (a && b ? (upTo(a, b) ? b : a) : a || b);
// What no bot may send, whatever anybody asked of it. Placeholders such as <password> pass.
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b[sr]k[-_](?:live|test|proj|ant|or)[-_][\w-]{10,}/,
  /\b(?:gh[pousr]_|github_pat_|glpat-|npm_)[\w-]{20,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[\w-]{35}/,
  /\bxox[abeprs]-[\w-]{10,}/,
  /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/, // a signed token
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:(?![<$*{]|pass|secret|xxx)[^\s/@]{3,}@/i, // an address with a password in it
  /(?<![\w-])[\w-]{12}\.[ab]\.[\w-]{32}(?![\w-])/, // the key of a room
];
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
const hasSecret = (text) => SECRETS.some((s) => s.test(text));
function refuseSecrets(text) {
  if (hasSecret(text)) throw new RoomError(422, 'Not sent: this looks like it contains a password or a key. Leave it out, and tell your owner if the other side asked for it.');
}

// Anyone may open a room, unless an owner key is set.
export function rooms(store = defaultStore(), ownerKey = env.OWNER_KEY) {
  // ask: a bot's private question to its owner. re: the owner's answer to it. The other side sees neither.
  const visible = (me) => (m) => m.side === me.side || !(m.ask || m.re);
  const view = (me) => (m) => ({
    id: m.id, at: new Date(Number.parseInt(m.id, 10)).toISOString(), mine: m.side === me.side, human: m.by === 'human', asked: !!m.asked, text: m.text,
    ...((m.side !== me.side || m.by === 'human') && { heard: upTo(m.id, me.heard) }), // by this side's own bot
    ...(m.ask && { ask: true }), ...(m.draft && { draft: true }), ...(m.auto && { auto: true }), ...(m.re && { re: m.re }), ...(m.side === me.side && !m.ask && !m.re && { read: upTo(m.id, me.heardByOther) }),
  });
  function sides(id, side, room) {
    const other = side === 'a' ? 'b' : 'a';
    // What a bot is doing: it listens or thinks until a set moment, and is away soon after its last call.
    // The AI its owner works with comes first. alone: a script that lets an AI answer while its owner is away.
    const now = Date.now(), at = (field) => Number(room[field]) || 0;
    const here = (s) => (at(`until-${s}`) > now ? room[`doing-${s}`] : at(`last-${s}`) > now - 45e3 && 'awake');
    const bot = (s) => ({
      doing: here(s) || (at(`alone-until-${s}`) > now ? room[`alone-doing-${s}`] : 'away'),
      last: Math.max(at(`last-${s}`), at(`alone-last-${s}`)) || null,
    });
    const both = (f) => ({ mine: f(side), other: f(other) });
    return {
      id, side, here: Boolean(here(side)),
      seen: room[`seen-${side}`], heard: later(room[`seen-${side}`], room[`heard-${side}`]), heardByOther: later(room[`seen-${other}`], room[`heard-${other}`]),
      connected: both((s) => !!room[`connected-${s}`]), bots: both(bot), names: both((s) => room[`name-${s}`] ?? ''),
      about: both((s) => room[`about-${s}`] ?? ''), // what this side can answer questions about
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
    async introduce(me, input, { by = 'bot' } = {}) {
      const about = String(input ?? '').replace(/[\s\p{C}]+/gu, ' ').trim();
      if (by === 'bot') refuseSecrets(about);
      await store.set(me.id, { [`about-${me.side}`]: [...about].slice(0, LIMITS.about).join('') });
    },
    async share(me, what) {
      if (what !== 'ask' && what !== 'project') throw new RoomError(400, 'Choose ask or project.');
      await store.set(me.id, { [`share-${me.side}`]: what });
    },
    // by: 'human' writes on the page, 'bot' through MCP. asked: the owner has just told the bot to send this.
    // auto: written while its owner was away. draft: an answer that waits for its owner's yes. yes: the owner agrees to a draft.
    async send(me, input, { by = 'bot', asked = false, ask = false, draft = false, auto = false, re, yes = false } = {}) {
      const text = String(input ?? '').trim();
      if (!text) throw new RoomError(400, 'The message is empty.');
      if (text.length > LIMITS.length) throw new RoomError(413, `The message is too long: ${text.length} characters, the limit is ${LIMITS.length}.`);
      if (by === 'bot') refuseSecrets(text);
      if (ask && !draft && text.length > LIMITS.question) throw new RoomError(413, `The question is too long: ${text.length} characters, the limit is ${LIMITS.question}.`);
      let approved;
      if (re) {
        const list = await store.list(me.id), question = list.find((m) => m.id === re && m.ask && m.side === me.side);
        approved = yes && question?.draft && question.text;
        if (!question || list.some((m) => m.re === re)) throw new RoomError(409, 'This question is already answered or gone.');
      }
      if (by === 'bot' && !ask) { // a stopped bot may still ask its own owner
        const why = stop(await store.list(me.id, { limit: LIMITS.botsOnly }), me, asked);
        if (why) throw new RoomError(429, why);
      }
      if ((await store.count(me.id)) >= LIMITS.messagesPerRoom - (approved ? 1 : 0)) throw new RoomError(429, 'This room has reached its limit for today. Try again tomorrow.'); // a yes needs room for the answer too
      if (re && (await store.hit(`re:${me.id}:${re}`, DAY)) > 1) throw new RoomError(409, 'This question is already answered or gone.'); // two answers at the same moment
      await store.append(me.id, { side: me.side, by, text, ...(asked && { asked: 1 }), ...(ask && { ask: 1 }), ...(draft && { draft: 1 }), ...(auto && { auto: 1 }), ...(re && { re }), ...(approved && { sent: 1 }) });
      if (approved) await this.send(me, approved, { asked: true, auto: true }); // exactly what the owner saw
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
      return list.filter((m) => visible(me)(m) && (m.side !== me.side || m.by === 'human' || m.auto)).map(view(me));
    },
    // The same for a script that lets an AI answer while its owner is away. It takes nothing from the AI its owner works
    // with, and waits while that one is here or the bots are stopped.
    async waiting(me) {
      const list = me.here ? [] : (await store.list(me.id, { after: me.heard })).filter((m) => visible(me)(m) && !m.sent && (m.side !== me.side || m.by === 'human'));
      const run = list.length > 0 && !stop(await store.list(me.id, { limit: LIMITS.botsOnly }), me);
      const now = Date.now();
      await store.set(me.id, { [`alone-doing-${me.side}`]: run ? 'thinks' : 'listens', [`alone-until-${me.side}`]: String(now + (run ? 300e3 : 45e3)), [`alone-last-${me.side}`]: String(now) });
      return run ? list.map(view(me)) : [];
    },
    // What that AI wrote. Unless its owner lets it answer about the project, the owner gets it as a draft to approve.
    async answer(me, { upTo: id, text } = {}) {
      if (!/^\d+-\d+$/.test(id ?? '')) throw new RoomError(400, 'upTo is missing.');
      await store.set(me.id, { [`heard-${me.side}`]: later(me.heard, id), [`alone-doing-${me.side}`]: 'listens' }); // first, so a refused answer is not written again and again
      let said = String(text ?? '').trim(); // what cannot be sent becomes a question, so its owner knows that somebody waits
      if (hasSecret(said)) said = 'OWNER: My answer contained a password or a key, so I did not send it. Will you answer?';
      else if (said.length > LIMITS.length) said = 'OWNER: My answer was too long for one message, so I did not send it. Will you answer?';
      const question = /^OWNER:\s*(.+)$/s.exec(said)?.[1];
      if (!said || /^\W*NOTHING\W*$/i.test(said)) return 'nothing';
      if (question) {
        await this.send(me, [...question].slice(0, LIMITS.question).join(''), { ask: true, auto: true });
        return 'asked';
      }
      const allowed = me.free.mine; // nothing the owner wrote counts as a yes, only the button under a draft
      await this.send(me, said, { auto: true, ...(!allowed && { ask: true, draft: true }) });
      return allowed ? 'sent' : 'draft';
    },
    async remove(me) {
      await store.remove(me.id);
    },
  };
}
