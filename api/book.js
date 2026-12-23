// 聯絡簿的雲端儲存(Vercel Function + Upstash Redis)
// 瀏覽器只會呼叫這一支 API:POST /api/book  { action, ... }
//
// Redis 裡的資料:
//   b:{聯絡簿代碼}              這本聯絡簿存在
//   d:{聯絡簿代碼}              有內容的日期(set)
//   s:{聯絡簿代碼}:{日期}       那一天的筆畫(list,依照畫的順序)
//   f:{聯絡簿代碼}:{日期}       那一天打的字(hash)
//   g:{簽名代碼}                簽名代碼 -> 哪一本、哪一天、家長或老師(24:00 失效)
//   h:{聯絡簿代碼}:{日期}:{身分} 當天已經產生過的簽名代碼
import { randomInt } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 去掉容易看錯的 I L O 0 1
const BOOK = /^[A-HJKMNP-Z2-9]{12}$/;
const SIGN = /^[A-HJKMNP-Z2-9]{6}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FIELDS = new Set(['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'm1', 'm2', 'm3', 'year', 'month', 'day', 'week', 'weather']);
const MAX_STROKES = 6000;   // 一頁最多筆畫數
const GRACE = 90 * 1000;    // 剛過 24:00 時,讓最後一筆還來得及存進去

const taipeiDate = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

function env(...suffixes) {
  for (const s of suffixes) {
    const key = Object.keys(process.env).find((k) => k.endsWith(s) && process.env[k]);
    if (key) return process.env[key];
  }
}

async function redis(commands) {
  const url = env('KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL');
  const token = env('KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN');
  if (!url || !token) throw new Fail(503, 'no-database');
  const r = await fetch(url.replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Fail(502, 'database-error');
  return (await r.json()).map((x) => {
    if (x.error) throw new Fail(502, 'database-error');
    return x.result;
  });
}

class Fail extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

// 擋住一直亂猜代碼的人:同一個網路 10 分鐘內最多猜錯 30 次
const ipKey = (req) => 'x:' + String(req.headers['x-forwarded-for'] || 'local').split(',')[0].trim();
async function wrongCode(req) {
  await redis([['INCR', ipKey(req)], ['EXPIRE', ipKey(req), 600]]);
  throw new Fail(404, 'not-found');
}

function cleanStroke(s, by) {
  const ok = s && typeof s.i === 'string' && /^[a-z0-9]{6,20}$/.test(s.i)
    && ['k', 'b', 'r', 'w'].includes(s.c) && [0, 1, 2].includes(s.s)
    && Number.isFinite(s.t) && Array.isArray(s.p)
    && s.p.length >= 2 && s.p.length <= 8000 && s.p.length % 2 === 0
    && s.p.every((n) => Number.isInteger(n) && Math.abs(n) < 40000);
  if (!ok) throw new Fail(400, 'bad-stroke');
  return JSON.stringify({ i: s.i, c: s.c, s: s.s, t: Math.round(s.t), p: s.p, by });
}

function cleanField(f) {
  const ok = f && typeof f.v === 'string' && f.v.length <= 40
    && typeof f.c === 'string' && /^[kbr]*$/.test(f.c) && f.c.length === f.v.length
    && Number.isFinite(f.t);
  if (!ok) throw new Fail(400, 'bad-field');
  return JSON.stringify({ v: f.v, c: f.c, t: Math.round(f.t) });
}

// 確認身分:聯絡簿代碼 = 主人;簽名代碼 = 家長或老師,只能碰當天那一頁
async function whoIs(req, body) {
  if (body.sign !== undefined) {
    if (!SIGN.test(body.sign)) throw new Fail(404, 'not-found');
    const [g, tries] = await redis([['GET', 'g:' + body.sign], ['GET', ipKey(req)]]);
    if (Number(tries) >= 30) throw new Fail(429, 'too-many');
    if (!g) return wrongCode(req);
    return JSON.parse(g); // { book, date, role }
  }
  if (!BOOK.test(body.book)) throw new Fail(400, 'bad-book');
  return { book: body.book, role: 'o' };
}

const actions = {
  // 新的聯絡簿
  async create(req, body) {
    if (!BOOK.test(body.book)) throw new Fail(400, 'bad-book');
    await redis([['SET', 'b:' + body.book, '1', 'NX']]);
    return {};
  },

  // 換裝置:確認這個聯絡簿代碼真的存在
  async join(req, body) {
    if (!BOOK.test(body.book)) throw new Fail(404, 'not-found');
    const [found, tries] = await redis([['EXISTS', 'b:' + body.book], ['GET', ipKey(req)]]);
    if (Number(tries) >= 30) throw new Fail(429, 'too-many');
    if (!found) return wrongCode(req);
    return {};
  },

  // 哪幾天有內容(給日曆畫記號)
  async days(req, body) {
    const me = await whoIs(req, body);
    if (me.role !== 'o') throw new Fail(403, 'not-allowed');
    const [days] = await redis([['SMEMBERS', 'd:' + me.book]]);
    return { days };
  },

  // 產生當天的簽名代碼
  async code(req, body) {
    const me = await whoIs(req, body);
    if (me.role !== 'o' || !['p', 't'].includes(body.role)) throw new Fail(403, 'not-allowed');
    const now = Date.now(), date = taipeiDate(now);
    const until = Math.ceil((Date.parse(date + 'T24:00:00+08:00') + GRACE - now) / 1000);
    const slot = `h:${me.book}:${date}:${body.role}`;
    for (let i = 0; i < 5; i++) {
      const [old] = await redis([['GET', slot]]);
      if (old) return { code: old, date };
      const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
      const [set] = await redis([['SET', 'g:' + code, JSON.stringify({ book: me.book, date, role: body.role }), 'EX', until, 'NX']]);
      if (!set) continue;
      const [mine] = await redis([['SET', slot, code, 'EX', until, 'NX']]);
      if (mine) return { code, date };
      await redis([['DEL', 'g:' + code]]);
    }
    throw new Fail(500, 'try-again');
  },

  // 讀取一頁;有帶 strokes / fields 時順便存檔
  async page(req, body) {
    const me = await whoIs(req, body);
    const date = me.date || body.date;
    if (!DATE.test(date)) throw new Fail(400, 'bad-date');
    const strokes = body.strokes || [], fields = Object.entries(body.fields || {});
    const from = Number.isInteger(body.from) && body.from > 0 ? body.from : 0;
    const S = `s:${me.book}:${date}`, F = `f:${me.book}:${date}`;

    if (strokes.length || fields.length) {
      const now = Date.now();
      if (date !== taipeiDate(now) && date !== taipeiDate(now - GRACE)) throw new Fail(409, 'day-over');
      if (!Array.isArray(strokes) || strokes.length > 200) throw new Fail(400, 'bad-stroke');
      if (fields.length && me.role !== 'o') throw new Fail(403, 'not-allowed');
      if (fields.some(([k]) => !FIELDS.has(k))) throw new Fail(400, 'bad-field');
      const list = strokes.map((s) => cleanStroke(s, me.role));
      const pairs = fields.flatMap(([k, f]) => [k, cleanField(f)]);
      const [count] = await redis([['LLEN', S]]);
      if (count + list.length > MAX_STROKES) throw new Fail(413, 'page-full');
      const save = [['SADD', 'd:' + me.book, date]];
      if (list.length) save.push(['RPUSH', S, ...list]);
      if (pairs.length) save.push(['HSET', F, ...pairs]);
      await redis(save);
    }

    const [list, hash] = await redis([['LRANGE', S, from, -1], ['HGETALL', F]]);
    const out = {};
    for (let i = 0; i < (hash || []).length; i += 2) out[hash[i]] = JSON.parse(hash[i + 1]);
    return { date, role: me.role, strokes: list.map((x) => JSON.parse(x)), next: from + list.length, fields: out };
  },
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method !== 'POST') throw new Fail(405, 'post-only');
    let body;
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch { throw new Fail(400, 'bad-json'); }
    if (!body || !Object.hasOwn(actions, body.action)) throw new Fail(400, 'bad-action');
    const out = await actions[body.action](req, body);
    res.status(200).json({ ...out, now: Date.now() });
  } catch (e) {
    if (!(e instanceof Fail)) console.error(e);
    res.status(e.status || 500).json({ error: e.code || 'server-error', now: Date.now() });
  }
}
