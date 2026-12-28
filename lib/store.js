// Where rooms and messages live: Redis when REDIS_URL is set, otherwise the memory of this process.
// Both keep a room for 30 days after it was last used and forget its messages after a day.
import { env } from 'node:process';
import { createClient } from 'redis';

const DAY = 24 * 3600, ROOM_DAYS = 30;

// `now` lets the tests look a day ahead without moving the clock for everyone else.
export function redisStore(url, now = Date.now) {
  const dayAgo = () => now() - DAY * 1000;
  let connecting;
  const redis = () => {
    connecting ??= createClient({ url })
      .on('error', (e) => console.error('redis', e.message))
      .connect()
      .catch((e) => {
        connecting = undefined;
        throw e;
      });
    return connecting;
  };
  const room = (id) => `soba:room:${id}`, log = (id) => `soba:log:${id}`;
  const parse = (rows) => rows.map((r) => ({ id: r.id, ...JSON.parse(r.message.m) }));
  return {
    async set(id, fields) {
      await (await redis()).multi().hSet(room(id), fields).expire(room(id), ROOM_DAYS * DAY).exec();
    },
    async get(id) {
      const r = await (await redis()).hGetAll(room(id));
      return Object.keys(r).length ? { ...r } : null;
    },
    async append(id, message) {
      await (await redis()).multi()
        .xAdd(log(id), '*', { m: JSON.stringify(message) }, { TRIM: { strategy: 'MINID', threshold: dayAgo() } })
        .expire(log(id), DAY)
        .expire(room(id), ROOM_DAYS * DAY)
        .exec();
    },
    // The newest `limit` messages in the order they were written, or everything after a message id.
    async list(id, { after, limit = 200 } = {}) {
      const r = await redis();
      if (after) return parse(await r.xRange(log(id), `(${after}`, '+', { COUNT: limit })).filter((m) => Number.parseInt(m.id, 10) > dayAgo());
      return parse(await r.xRevRange(log(id), '+', String(dayAgo()), { COUNT: limit })).reverse();
    },
    async count(id) {
      return (await redis()).xLen(log(id));
    },
    async remove(id) {
      await (await redis()).del([room(id), log(id)]);
    },
    // How many times this was called with this name since the first call in the window.
    async hit(name, seconds) {
      const key = `soba:hit:${name}`;
      const [, n] = await (await redis()).multi().set(key, 0, { condition: 'NX', expiration: { type: 'EX', value: seconds } }).incr(key).exec();
      return Number(n);
    },
    async close() {
      if (connecting) (await connecting).destroy();
    },
  };
}

export function memoryStore(now = Date.now) {
  const dayAgo = () => now() - DAY * 1000;
  const rooms = new Map(), logs = new Map(), hits = new Map();
  let n = 0;
  const fresh = (map, key) => {
    const x = map.get(key);
    if (x && x.expires <= now()) map.delete(key);
    return map.get(key);
  };
  const time = (m) => Number.parseInt(m.id, 10), order = (m) => Number(m.id.split('-')[1]);
  const recent = (id) => (fresh(logs, id)?.list ?? []).filter((m) => time(m) >= dayAgo());
  const touch = (id) => rooms.has(id) && (rooms.get(id).expires = now() + ROOM_DAYS * DAY * 1000);
  return {
    async set(id, fields) {
      rooms.set(id, { ...fresh(rooms, id), fields: { ...fresh(rooms, id)?.fields, ...fields } });
      touch(id);
    },
    async get(id) {
      const r = fresh(rooms, id);
      return r ? { ...r.fields } : null;
    },
    async append(id, message) {
      logs.set(id, { list: [...recent(id), { id: `${now()}-${++n}`, ...message }], expires: now() + DAY * 1000 });
      touch(id);
    },
    async list(id, { after, limit = 200 } = {}) {
      return after ? recent(id).filter((m) => order(m) > order({ id: after })).slice(0, limit) : recent(id).slice(-limit);
    },
    async count(id) {
      return recent(id).length;
    },
    async remove(id) {
      rooms.delete(id);
      logs.delete(id);
    },
    async hit(name, seconds) {
      const h = fresh(hits, name) ?? { count: 0, expires: now() + seconds * 1000 };
      hits.set(name, h);
      return ++h.count;
    },
    async close() {},
  };
}

export function defaultStore() {
  const url = env.REDIS_URL || env.KV_URL;
  if (url) return redisStore(url);
  if (env.VERCEL) return null; // functions share no memory, so rooms would come and go
  console.warn('REDIS_URL is not set: rooms are kept in memory and lost when this process stops.');
  return memoryStore();
}
