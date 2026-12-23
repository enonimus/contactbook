// 聯絡簿的雲端儲存(Vercel Function + Upstash Redis)
// 瀏覽器只會呼叫這一支 API:POST /api/book  { action, ... }
//
// Redis 裡的資料:
//   b:{聯絡簿代碼}              這本聯絡簿存在
//   d:{聯絡簿代碼}              有內容的日期(set)
//   s:{聯絡簿代碼}:{日期}       那一天的筆畫(list,依照畫的順序)
//   f:{聯絡簿代碼}:{日期}       那一天打的字(hash)
//   c:{簽名代碼}                簽名代碼 -> 哪一本、家長或老師(一直有效)
//   k:{聯絡簿代碼}:{身分}       這本聯絡簿的家長 / 老師簽名代碼
import { randomInt } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 去掉容易看錯的 I L O 0 1
const BOOK = /^[A-HJKMNP-Z2-9]{12}$/;
const SIGN = /^[A-HJKMNP-Z2-9]{6}$/;
const isDate = (d) => typeof d === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(d) // 2000 到 2099 年的真實日期
  && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
const FIELDS = new Set(['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'm1', 'm2', 'm3', 'year', 'month', 'day', 'week', 'weather']);
const MAX_STROKES = 6000;   // 一頁最多筆畫數
const GRACE = 90 * 1000;    // 剛過 24:00 時,讓簽名的最後一筆還來得及存進去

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
    // g: 是舊版當天有效的代碼,更新網站那天還能繼續用
    const [c, g, tries] = await redis([['GET', 'c:' + body.sign], ['GET', 'g:' + body.sign], ['GET', ipKey(req)]]);
    if (Number(tries) >= 30) throw new Fail(429, 'too-many');
    if (!c && !g) return wrongCode(req);
    const { book, role } = JSON.parse(c || g), now = Date.now(), day = taipeiDate(now);
    // 只能簽「當天」;剛過 24:00 時,前一天的最後一筆還可以存
    if (body.date !== undefined && body.date !== day && body.date !== taipeiDate(now - GRACE)) throw new Fail(409, 'day-over');
    return { book, role, date: body.date || day };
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

  // 哪幾天有內容(給日曆畫記號),還有目前的簽名代碼
  async days(req, body) {
    const me = await whoIs(req, body);
    if (me.role !== 'o') throw new Fail(403, 'not-allowed');
    const [days, p, t] = await redis([['SMEMBERS', 'd:' + me.book], ['GET', `k:${me.book}:p`], ['GET', `k:${me.book}:t`]]);
    return { days, codes: { p, t } };
  },

  // 簽名代碼:每本聯絡簿家長、老師各一組,一直有效;renew = 換一組,舊的立刻失效
  async code(req, body) {
    const me = await whoIs(req, body);
    if (me.role !== 'o' || !['p', 't'].includes(body.role)) throw new Fail(403, 'not-allowed');
    const slot = `k:${me.book}:${body.role}`;
    if (body.renew) {
      const [old] = await redis([['GET', slot]]);
      if (old) await redis([['DEL', 'c:' + old], ['DEL', slot]]);
    }
    for (let i = 0; i < 5; i++) {
      const [have] = await redis([['GET', slot]]);
      if (have) return { code: have };
      const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
      const [set] = await redis([['SET', 'c:' + code, JSON.stringify({ book: me.book, role: body.role }), 'NX']]);
      if (!set) continue;
      const [mine] = await redis([['SET', slot, code, 'NX']]);
      if (mine) return { code };
      await redis([['DEL', 'c:' + code]]);
    }
    throw new Fail(500, 'try-again');
  },

  // 讀取一頁;有帶 strokes / fields 時順便存檔
  async page(req, body) {
    const me = await whoIs(req, body);
    const date = me.date || body.date;
    if (!isDate(date)) throw new Fail(400, 'bad-date');
    const strokes = body.strokes || [], fields = Object.entries(body.fields || {});
    const from = Number.isInteger(body.from) && body.from > 0 ? body.from : 0;
    const S = `s:${me.book}:${date}`, F = `f:${me.book}:${date}`;

    if (strokes.length || fields.length) {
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
