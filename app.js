'use strict';
/* 聯絡簿 — 打字、畫圖、每日換頁、簽名代碼 */

// ===== 可以自己調整的數字(座標和範例圖一樣,整頁 1000 x 2164) =====
const W = 1000, H = 2164;
const COLORS = { k: '#000000', b: '#162d7d', r: '#a82730', w: '#ffffff' };
const SIZES = [6, 11, 27];              // 三種筆刷粗細,和按鈕上的黑點一樣大
const WHITE_SIZE = 2;                   // 立可白和最粗的筆一樣
const SIGN_BOX = {                      // 兩個簽名白框:x, y, 寬, 高
  p: [622, 549, 274, 364],              // 家長
  t: [622, 1328, 274, 364],             // 老師
};
// 可以打字的地方:x, 上緣, 寬, 高, 基線, 字的大小, 是否置中, 最多幾個字
const FIELDS = {
  w1: [132, 206, 468, 104, 301, 62, 0, 24], w2: [132, 315, 468, 97, 402, 62, 0, 24],
  w3: [132, 417, 468, 95, 502, 62, 0, 24], w4: [132, 517, 468, 89, 596, 62, 0, 24],
  w5: [132, 610, 468, 101, 701, 62, 0, 24], w6: [132, 716, 468, 89, 796, 62, 0, 24],
  m1: [132, 986, 468, 103, 1079, 62, 0, 24], m2: [132, 1094, 468, 97, 1182, 62, 0, 24],
  m3: [132, 1196, 468, 95, 1282, 62, 0, 24],
  year: [636, 205, 110, 56, 258, 54, 1, 4],
  month: [630, 262, 80, 46, 299, 50, 1, 3], day: [758, 262, 80, 46, 299, 50, 1, 3],
  week: [750, 309, 86, 42, 345, 46, 1, 4], weather: [750, 354, 86, 60, 402, 48, 1, 6],
};
const LINES = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'm1', 'm2', 'm3'];
const VIEW = { x: 45, y: 40, w: 910, h: 2035 }; // 手機上一定要看得到的範圍
const FONT = "'Contact Book Hand','DFKai-SB','BiauKai','Kaiti TC','KaiTi',cursive";
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const $ = (q) => document.querySelector(q), $$ = (q) => [...document.querySelectorAll(q)];
const body = document.body, sheet = $('#sheet'), canvas = $('#ink'), ctx = canvas.getContext('2d');

// ===== 小工具 =====
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('cb:' + k)) ?? d; } catch { return d; } },
  set(k, v) {
    const text = JSON.stringify(v);
    for (let i = 0; i < 8; i++) {
      try { localStorage.setItem('cb:' + k, text); return; } catch {
        // 空間滿了:先清掉最舊、而且雲端已經有的那一頁
        try {
          const old = Object.keys(localStorage).filter((x) => x.startsWith('cb:p:') && x !== 'cb:' + k)
            .filter((x) => !JSON.parse(localStorage.getItem(x)).local)
            .sort((a, b) => a.slice(-10) < b.slice(-10) ? -1 : 1)[0];
          if (!old) return;
          localStorage.removeItem(old);
        } catch { return; }
      }
    }
  },
};
let clock = Number(store.get('clock', 0)) || 0; // 伺服器時間 - 這台裝置的時間
const now = () => Date.now() + clock;
const today = () => new Date(now() + 8 * 3600e3).toISOString().slice(0, 10); // 台灣時間
const parts = (d) => d.split('-').map(Number);
const weekday = (d) => '日一二三四五六'[new Date(d + 'T00:00:00Z').getUTCDay()];
const cleanCode = (s) => s.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
const showCode = (s) => s.replace(/(.{4})(?=.)/g, '$1-');
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), (n) => 'abcdefghijklmnopqrstuvwxyz012345'[n & 31]).join('');
function newBook() {
  let s = '';
  while (s.length < 12) { const n = crypto.getRandomValues(new Uint8Array(1))[0]; if (n < 248) s += ALPHABET[n % 31]; }
  return s;
}
let toastTimer;
function toast(text) {
  const t = $('#toast'), home = $('#menu').open ? $('#menu') : body;
  if (t.parentNode !== home) home.append(t);
  t.textContent = text;
  requestAnimationFrame(() => t.classList.add('on'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2800);
}

// ===== 狀態 =====
const me = store.get('me', null) || { book: newBook(), created: false, others: [] };
const saveMe = () => store.set('me', me);
saveMe();
const queue = store.get('queue', {}); // 還沒傳到雲端的內容
const saveQueue = () => store.set('queue', queue);

let view = null;   // { date, sign, role, key, page }
let mode = 'type', color = 'b', size = 0, white = false, zooming = false;
let cloud = 'wait'; // wait | ok | off
const isToday = () => view.date === today();

function pending(v, make) {
  if (!queue[v.key] && make) queue[v.key] = { date: v.date, ...(v.sign ? { sign: v.sign } : { book: v.book }), strokes: [], fields: {} };
  return queue[v.key] || { strokes: [], fields: {} };
}
const emptyPage = () => ({ strokes: [], fields: {}, next: 0 });
const cacheKey = (v) => 'p:' + (v.sign ? 'S' + v.sign : v.book) + ':' + v.date;

function fieldOf(k) {
  const f = pending(view).fields[k] || view.page.local?.fields[k] || view.page.fields[k];
  if (f) return f;
  const [y, m, d] = parts(view.date);
  const v = { year: String(y - 1911), month: String(m), day: String(d), week: weekday(view.date) }[k] || '';
  return { v, c: 'b'.repeat(v.length), t: 0 };
}

// ===== 畫到紙上 =====
ctx.scale(canvas.width / W, canvas.height / H);
ctx.lineCap = ctx.lineJoin = 'round';

function decode(p) {
  const out = []; let x = 0, y = 0;
  for (let i = 0; i < p.length; i += 2) out.push([(x += p[i]) / 10, (y += p[i + 1]) / 10]);
  return out;
}
function clipFor(s) {
  const no = new Set();
  if (s.c === 'r') no.add('p').add('t');       // 紅筆不能畫進兩個簽名框
  if (s.by === 'p') no.add('t');               // 家長不能動老師的簽名框
  if (s.by === 't') no.add('p');               // 老師不能動家長的簽名框
  if (!no.size) return;
  ctx.beginPath(); ctx.rect(0, 0, W, H);
  for (const k of no) ctx.rect(...SIGN_BOX[k]);
  ctx.clip('evenodd');
}
// 從第 i 個點開始畫;last = 這一筆已經結束
function paint(s, pts, i, last) {
  ctx.save(); clipFor(s);
  ctx.strokeStyle = ctx.fillStyle = COLORS[s.c]; ctx.lineWidth = SIZES[s.s];
  ctx.beginPath();
  if (pts.length === 1) { ctx.arc(...pts[0], SIZES[s.s] / 2, 0, 7); ctx.fill(); ctx.restore(); return; }
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  i = Math.max(1, i);
  ctx.moveTo(...(i === 1 ? pts[0] : mid(pts[i - 2], pts[i - 1])));
  for (; i < pts.length; i++) {
    if (i === 1) ctx.lineTo(...mid(pts[0], pts[1]));
    else ctx.quadraticCurveTo(...pts[i - 1], ...mid(pts[i - 1], pts[i]));
  }
  if (last) ctx.lineTo(...pts[pts.length - 1]);
  ctx.stroke(); ctx.restore();
}

function fitSize(k, v) { // 字太多時自動縮小,不超出底線
  const [, , w, , , fs] = FIELDS[k];
  ctx.font = `100px ${FONT}`;
  const need = ctx.measureText(v).width / 100;
  return need * fs > w - 6 ? (w - 6) / need : fs;
}
const runs = (f) => f.v.match(/./gsu)?.reduce((a, ch) => {
  const c = f.c[a.n] || 'b'; a.n += ch.length;
  const l = a.at(-1); if (l && l[0] === c) l[1] += ch; else a.push([c, ch]);
  return a;
}, Object.assign([], { n: 0 })) || [];
function paintText(k, f) {
  const [x, , w, , base, , center] = FIELDS[k], fs = fitSize(k, f.v);
  ctx.save(); ctx.font = `${fs}px ${FONT}`; ctx.lineWidth = .7;
  let at = x + 2;
  if (center) at = x + (w - ctx.measureText(f.v).width) / 2;
  for (const [c, t] of runs(f)) {
    ctx.fillStyle = ctx.strokeStyle = COLORS[c];
    ctx.fillText(t, at, base); ctx.strokeText(t, at, base);
    at += ctx.measureText(t).width;
  }
  ctx.restore();
}

// 字和筆畫照時間先後疊上去,這樣立可白才會蓋住舊的、不會蓋住新的
let drawn = [], focused = null;
function render(force) {
  const p = pending(view), have = new Set();
  const strokes = [...view.page.strokes, ...(view.page.local?.strokes || []), ...p.strokes]
    .filter((s) => !have.has(s.i) && have.add(s.i));
  const texts = Object.keys(FIELDS).filter((k) => k !== focused).map((k) => [k, fieldOf(k)])
    .filter(([, f]) => f.v).sort((a, b) => a[1].t - b[1].t);
  const items = []; let n = 0;
  const putText = () => { const [k, f] = texts[n++]; items.push(['f' + k + f.t + f.v + f.c, () => paintText(k, f)]); };
  for (const s of strokes) {
    while (n < texts.length && texts[n][1].t <= s.t) putText();
    items.push([s.i, () => paint(s, decode(s.p), 0, true)]);
  }
  while (n < texts.length) putText();

  let from = 0;
  if (force || drawn.length > items.length || drawn.some((id, i) => id !== items[i][0])) ctx.clearRect(0, 0, W, H);
  else from = drawn.length;
  for (let i = from; i < items.length; i++) items[i][1]();
  drawn = items.map((x) => x[0]);
  if (live) paint(live.s, live.pts, 0, false);
}
document.fonts?.addEventListener('loadingdone', () => { if (view) { render(true); if (focused) showField(focused); } });

// ===== 打字 =====
const inputs = {};
for (const [k, [x, y, w, h, , , center, max]] of Object.entries(FIELDS)) {
  const box = document.createElement('div'), show = document.createElement('div'), input = document.createElement('input');
  box.className = 'field';
  box.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;text-align:${center ? 'center' : 'left'}`;
  Object.assign(input, { type: 'text', maxLength: max, autocomplete: 'off', spellcheck: false, enterKeyHint: LINES.includes(k) ? 'next' : 'done' });
  input.style.textAlign = 'inherit';
  if (['year', 'month', 'day'].includes(k)) input.inputMode = 'numeric';
  input.setAttribute('aria-label', { year: '年', month: '月', day: '日', week: '星期', weather: '天氣', m1: '心情小語第一行', m2: '心情小語第二行', m3: '心情小語第三行' }[k] || '聯絡事項第' + k[1] + '行');
  box.append(show, input); $('#fields').append(box);
  inputs[k] = { box, show, input };

  input.addEventListener('focus', () => {
    focused = k; box.classList.add('on'); input.value = fieldOf(k).v; showField(k); render(); keyColors();
  });
  input.addEventListener('blur', () => {
    focused = null; box.classList.remove('on'); render(true); keyColors(); syncSoon(200);
    setTimeout(() => { if (!focused) { scrollTo(0, 0); layout(); } }, 60);
  });
  input.addEventListener('input', (e) => { typed(k); if (!e.isComposing) syncSoon(900); });
  input.addEventListener('compositionend', () => syncSoon(900));
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    const next = LINES[LINES.indexOf(k) + 1];
    if (LINES.includes(k) && next) inputs[next].input.focus(); else input.blur();
  });
}
function typed(k) { // 新打的字用現在選的顏色,原本的字保留原本的顏色
  const old = fieldOf(k), v = inputs[k].input.value;
  if (v === old.v) return;
  let a = 0, z = 0;
  while (a < v.length && a < old.v.length && v[a] === old.v[a]) a++;
  while (z < v.length - a && z < old.v.length - a && v.at(-1 - z) === old.v.at(-1 - z)) z++;
  const c = old.c.slice(0, a) + color.repeat(v.length - a - z) + old.c.slice(old.c.length - z);
  pending(view, true).fields[k] = { v, c, t: now() };
  saveQueue(); showField(k);
}
function showField(k) {
  const { show, input } = inputs[k], f = fieldOf(k), [, y, , h, base, , center] = FIELDS[k], fs = fitSize(k, f.v);
  show.replaceChildren(...runs(f).map(([c, t]) => Object.assign(document.createElement('span'), { className: c, textContent: t })));
  const top = base - .945 * fs - y;
  for (const el of [show, input]) {
    el.style.fontSize = fs + 'px';
    el.style.padding = `${Math.max(0, top)}px ${center ? 0 : 2}px ${Math.max(0, h - top - 1.3 * fs)}px`;
    if (top < 0) el.style.top = top + 'px', el.style.height = h - top + 'px';
    else el.style.top = '', el.style.height = '';
  }
}

// ===== 畫圖 =====
let live = null;
const inBox = ([x, y], [bx, by, bw, bh]) => x > bx && x < bx + bw && y > by && y < by + bh;
function toSheet(e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height];
}
canvas.addEventListener('pointerdown', (e) => {
  if (zooming || mode !== 'draw' || live || e.button) return;
  e.preventDefault();
  try { canvas.setPointerCapture(e.pointerId); } catch {}
  sheet.classList.remove('turn'); // 翻頁動畫還沒跑完就下筆:直接定位,線才不會歪
  const pt = toSheet(e);
  live = { id: e.pointerId, pts: [pt], s: { c: white ? 'w' : color, s: white ? WHITE_SIZE : size, by: view.role } };
  if (live.s.c === 'r' && (inBox(pt, SIGN_BOX.p) || inBox(pt, SIGN_BOX.t))) toast('簽名的地方不能用紅筆');
  else if (view.role === 'p' && inBox(pt, SIGN_BOX.t)) toast('這是老師簽名的地方');
  else if (view.role === 't' && inBox(pt, SIGN_BOX.p)) toast('這是家長簽名的地方');
  paint(live.s, live.pts, 0, false);
});
canvas.addEventListener('pointermove', (e) => {
  if (!live || e.pointerId !== live.id) return;
  const from = live.pts.length;
  const events = e.getCoalescedEvents?.() || [];
  for (const ev of events.length ? events : [e]) {
    const pt = toSheet(ev), l = live.pts.at(-1);
    if (Math.hypot(pt[0] - l[0], pt[1] - l[1]) >= 1) live.pts.push(pt);
  }
  if (live.pts.length > from) paint(live.s, live.pts, from, false);
  if (live.pts.length > 3000) { // 一筆太長:先存一段,接著畫
    const { id, s, pts } = live; endStroke();
    live = { id, s, pts: [pts.at(-1)] };
  }
});
function endStroke() {
  if (!live) return;
  const { s, pts } = live; live = null;
  const p = []; let x = 0, y = 0;
  for (const [a, b] of pts) {
    const nx = Math.round(Math.max(-500, Math.min(1500, a)) * 10), ny = Math.round(Math.max(-500, Math.min(2700, b)) * 10);
    p.push(nx - x, ny - y); x = nx; y = ny;
  }
  const stroke = { i: newId(), c: s.c, s: s.s, t: now(), p, by: s.by };
  paint(s, pts, pts.length, true);
  pending(view, true).strokes.push(stroke); drawn.push(stroke.i);
  saveQueue(); syncSoon(700);
}
for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, (e) => { if (live?.id === e.pointerId) endStroke(); });

// ===== 放大縮小 =====
const cam = { z: 1, x: 0, y: 0 };
let base = { s: 1, x: 0, y: 0 };
function layout() {
  const vw = innerWidth, vh = innerHeight;
  const s = Math.min(vw / VIEW.w, vh / VIEW.h);
  base = { s, x: vw / 2 - (VIEW.x + VIEW.w / 2) * s, y: vh / 2 - (VIEW.y + VIEW.h / 2) * s };
  $('#ui').style.transform = `translate(${base.x}px,${base.y}px) scale(${s})`;
  place();
}
function place() {
  cam.z = Math.max(1, Math.min(6, cam.z));
  const s = base.s * cam.z, w = W * s, h = H * s;
  if (cam.z === 1) { cam.x = base.x; cam.y = base.y; } else {
    cam.x = w <= innerWidth ? (innerWidth - w) / 2 : Math.max(innerWidth - w, Math.min(0, cam.x));
    cam.y = h <= innerHeight ? (innerHeight - h) / 2 : Math.max(innerHeight - h, Math.min(0, cam.y));
  }
  sheet.style.transform = `translate(${cam.x}px,${cam.y}px) scale(${s})`;
}
function zoomAt(x, y, k) {
  const z = Math.max(1, Math.min(6, cam.z * k)); k = z / cam.z;
  cam.x = x - (x - cam.x) * k; cam.y = y - (y - cam.y) * k; cam.z = z; place();
}
const fingers = new Map();
addEventListener('pointerdown', (e) => { if (zooming && e.target === canvas) fingers.set(e.pointerId, [e.clientX, e.clientY]); });
addEventListener('pointermove', (e) => {
  if (!zooming || !fingers.has(e.pointerId)) return;
  const before = [...fingers.values()].slice(0, 2).map((p) => [...p]);
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
  const after = [...fingers.values()].slice(0, 2);
  const mid = (a) => a.length < 2 ? a[0] : [(a[0][0] + a[1][0]) / 2, (a[0][1] + a[1][1]) / 2];
  const gap = (a) => Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]);
  const a = mid(before), b = mid(after);
  cam.x += b[0] - a[0]; cam.y += b[1] - a[1];
  if (after.length === 2 && gap(before) > 5) zoomAt(b[0], b[1], gap(after) / gap(before)); else place();
});
for (const t of ['pointerup', 'pointercancel']) addEventListener(t, (e) => fingers.delete(e.pointerId));
addEventListener('wheel', (e) => { // 電腦:滑鼠滾輪縮放
  if ($('#menu').open) return;
  e.preventDefault();
  if (zooming) zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY / 400));
}, { passive: false });
for (const t of ['gesturestart', 'dblclick']) addEventListener(t, (e) => { if (e.target.tagName !== 'INPUT') e.preventDefault(); });
addEventListener('resize', () => { if (!focused) layout(); });

// ===== 工具列 =====
function tools() {
  const typing = mode === 'type';
  body.classList.toggle('typing', typing); body.classList.toggle('drawing', !typing);
  body.classList.toggle('zooming', zooming);
  body.classList.toggle('signing', !!view.sign);
  $$('.color').forEach((b) => b.classList.toggle('on', b.dataset.color === color && (typing || !white)));
  $$('.size').forEach((b) => b.classList.toggle('on', !white && +b.dataset.size === size));
  $('#whiteBtn').classList.toggle('on', white); $('#zoomBtn').classList.toggle('on', zooming);
  $$('.color,.size,#whiteBtn,#zoomBtn').forEach((b) => b.setAttribute('aria-pressed', b.classList.contains('on')));
  for (const k in inputs) inputs[k].input.disabled = !typing;
  const [, m, d] = parts(view.date), old = !isToday(), who = view.role === 'p' ? '家長' : '老師';
  $('#banner').hidden = !view.sign && !old;
  $('#banner span').textContent = view.sign ? '幫忙' + who + '簽名' : `${m}月${d}日這一頁`;
  $('#banner button').textContent = view.sign ? '簽好了' : '回到今天';
}
function setMode(m) {
  endStroke(); mode = m; zooming = false; fingers.clear();
  if (m === 'type') { white = false; cam.z = 1; place(); }
  tools();
}
$('#modeBtn').onclick = () => view.sign ? toast('幫忙簽名時只能畫圖') : setMode(mode === 'type' ? 'draw' : 'type');
$$('.color').forEach((b) => {
  b.addEventListener('pointerdown', (e) => e.preventDefault()); // 換顏色時鍵盤不要收起來
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.onclick = () => { color = b.dataset.color; white = false; tools(); };
});
$$('.size').forEach((b) => { b.onclick = () => { size = +b.dataset.size; white = false; tools(); }; });
$('#whiteBtn').onclick = () => { white = !white; if (white) { zooming = false; toast('立可白'); } tools(); };
$('#zoomBtn').onclick = () => {
  endStroke(); zooming = !zooming; fingers.clear(); tools();
  toast(zooming ? '兩指放大縮小，一指移動' : '可以繼續畫圖了');
};
$('#banner button').onclick = () => { if (view.sign) leaveSign(); else openPage(today()); };
function keyColors() {
  const vv = window.visualViewport, open = focused && vv && innerHeight - vv.height > 120;
  $('#keyColors').hidden = !open;
  if (open) $('#keyColors').style.top = vv.offsetTop + vv.height - 52 + 'px';
}
window.visualViewport?.addEventListener('resize', keyColors);
window.visualViewport?.addEventListener('scroll', keyColors);

// ===== 雲端 =====
async function api(action, data) {
  let r;
  try {
    const text = JSON.stringify({ action, ...data });
    r = await fetch('/api/book', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text, keepalive: document.hidden && text.length < 20000 });
  } catch { cloud = 'off'; throw Object.assign(new Error('offline'), { code: 'offline' }); }
  const out = await r.json().catch(() => null);
  if (!out || !out.now) { cloud = 'off'; throw Object.assign(new Error('offline'), { code: 'offline' }); }
  clock = out.now - Date.now(); store.set('clock', clock);
  cloud = ['no-database', 'database-error'].includes(out.error) ? 'off' : 'ok';
  if (out.error) throw Object.assign(new Error(out.error), { code: out.error });
  return out;
}
const WHY = {
  offline: '現在連不上雲端', 'no-database': '還沒接上雲端資料庫', 'database-error': '雲端資料庫沒有回應，請再試一次',
  'not-found': '找不到這個代碼，可能打錯或已經換過了', 'too-many': '試太多次了，請 10 分鐘後再試',
};
const why = (e) => WHY[e.code] || '沒有成功，請再試一次';

async function ensureBook() {
  if (me.created) return;
  const book = me.book;
  await api('create', { book });
  if (me.book === book) { me.created = true; saveMe(); }
}
let syncTimer, syncing = null, again = false, failed = false;
function syncSoon(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, ms); }
function sync() {
  if (syncing) { again = true; return syncing; }
  syncing = doSync().finally(() => {
    syncing = null;
    const more = again || (cloud === 'ok' && Object.keys(queue).length > 0); again = false;
    syncSoon(failed ? 15e3 : more ? 400 : pollDelay()); failed = false;
  });
  return syncing;
}
let lastTouch = Date.now(), fastUntil = 0;
addEventListener('pointerdown', () => { const idle = Date.now() - lastTouch > 600e3; lastTouch = Date.now(); if (idle) syncSoon(0); }, true);
function pollDelay() { // 有人在簽名時更新快一點,平常慢一點,省下雲端用量
  if (document.hidden || Date.now() - lastTouch > 600e3) return 3600e3;
  if (cloud !== 'ok') return 15e3;
  return Date.now() < fastUntil || view.sign ? 3e3 : 30e3;
}
async function doSync() {
  const v = view, keys = [...new Set([v.key, ...Object.keys(queue)])];
  for (const key of keys) {
    const q = queue[key], here = key === v.key;
    const strokes = (q?.strokes || []).slice(0, 60), fields = q?.fields ? { ...q.fields } : {};
    try {
      if (!(q || v).sign) await ensureBook();
      const out = await api('page', {
        ...(q ? { book: q.book, sign: q.sign, date: q.date } : { book: v.book, sign: v.sign, date: v.date }),
        from: here ? v.page.next : 1e9, strokes: strokes.map(({ by, ...s }) => s), fields,
      });
      if (q) {
        const sent = new Set(strokes.map((s) => s.i));
        q.strokes = q.strokes.filter((s) => !sent.has(s.i));
        for (const k in fields) if (q.fields[k]?.t === fields[k].t) delete q.fields[k];
        if (!q.strokes.length && !Object.keys(q.fields).length) delete queue[key];
      }
      if (here) receive(v, out);
      saveQueue();
    } catch (e) {
      if (['day-over', 'page-full', 'not-found', 'bad-stroke', 'bad-field', 'not-allowed'].includes(e.code)) {
        if (q) keepLocal(v, key, q);
        if (v.sign && here && e.code === 'not-found') { if (view === v) leaveSign('這組代碼已經不能用了'); return; }
        if (q) toast(e.code === 'page-full' ? '這一頁畫滿了，存不下了' : '有些內容沒傳到雲端，只留在這台裝置');
        continue;
      }
      failed = true; return; // 等一下再試
    }
  }
}
// 傳不上去的內容留在這台裝置,不要弄丟
function keepLocal(v, key, q) {
  delete queue[key]; saveQueue();
  const ck = cacheKey(q), page = key === v.key ? v.page : store.get(ck, emptyPage());
  page.local ||= { strokes: [], fields: {} };
  page.local.strokes.push(...q.strokes); Object.assign(page.local.fields, q.fields);
  store.set(ck, page);
}
function receive(v, out) {
  const first = !v.loaded; v.loaded = true;
  v.page.strokes.push(...out.strokes); v.page.next = out.next; v.page.fields = out.fields;
  if (out.next || Object.keys(out.fields).length || v.page.local) store.set(cacheKey(v), v.page);
  if (view !== v) return;
  if (focused && document.activeElement !== inputs[focused].input) focused = null;
  render();
  if (!v.sign) for (const role of ['p', 't']) {
    if (out.strokes.some((s) => s.by === role && inBox([s.p[0] / 10, s.p[1] / 10], SIGN_BOX[role]))) {
      if (!first && !v['told' + role]) toast((role === 'p' ? '家長' : '老師') + '來簽名了！');
      v['told' + role] = true; fastUntil = Date.now() + 300e3;
    }
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { lastTouch = Date.now(); tick(); syncSoon(0); return; }
  endStroke();
  const q = queue[view.key]; // 關掉網頁前把最後的內容送出去
  if (q && cloud === 'ok' && !syncing) sync();
});
addEventListener('online', () => syncSoon(0));

// ===== 換頁 =====
function openPage(date, sign) {
  document.activeElement?.blur?.(); endStroke();
  const v = { date, sign: sign?.code, role: sign?.role || 'o', book: sign ? undefined : me.book };
  v.key = (v.sign ? 'S' + v.sign : v.book) + ':' + date;
  v.page = { ...emptyPage(), ...store.get(cacheKey(v), {}) };
  const turn = view && view.key !== v.key;
  view = v; focused = null; drawn = []; white = false; cam.z = 1;
  setMode(v.sign ? 'draw' : mode); layout(); render(true);
  if (turn) { sheet.classList.remove('turn'); void sheet.offsetWidth; sheet.classList.add('turn'); }
  syncSoon(0);
}
sheet.addEventListener('animationend', () => sheet.classList.remove('turn'));

let day = null;
function tick() { // 每天 24:00(台灣時間)換新的一頁
  const t = today();
  if (t === day) return;
  const before = day; day = t;
  if (!before) return;
  if (view.date === t) tools();
  else if (view.sign || view.date === before) {
    openPage(t, view.sign && { code: view.sign, role: view.role }); toast('新的一天，新的一頁');
  }
  else tools();
  if ($('#menu').open) drawMenu();
}
setInterval(tick, 1000);

// ===== 選單 =====
const menu = $('#menu');
let month = null, cloudDays = [], codes = {};
$('#menuBtn').onclick = () => {
  endStroke(); month = view.sign ? today().slice(0, 7) : view.date.slice(0, 7);
  drawMenu(); menu.showModal(); menu.scrollTop = 0; $('#closeMenu').focus({ preventScroll: true });
  const book = me.book;
  ensureBook().then(() => api('days', { book })).then((o) => { if (book === me.book) { cloudDays = o.days; codes = o.codes; } }, () => {}).finally(() => menu.open && drawMenu());
};
$('#closeMenu').onclick = () => menu.close();
menu.addEventListener('click', (e) => { if (e.target === menu) menu.close(); });
menu.addEventListener('close', () => { const t = $('#toast'); if (t.parentNode !== body) body.append(t); });

function savedDays() {
  const set = new Set(cloudDays);
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('cb:p:' + me.book + ':')) set.add(k.slice(-10));
  } catch {}
  for (const k in queue) if (k.startsWith(me.book + ':')) set.add(k.slice(-10));
  return set;
}
function drawMenu() {
  const [y, m] = month.split('-').map(Number), t = today(), have = savedDays();
  $('#monthName').textContent = `${y - 1911}年${m}月`;
  $('#prevMonth').disabled = month <= '2000-01'; $('#nextMonth').disabled = month >= '2099-12';
  const cells = [...'日一二三四五六'].map((x) => Object.assign(document.createElement('span'), { textContent: x }));
  const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(), count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let i = 0; i < lead; i++) cells.push(document.createElement('span'));
  for (let d = 1; d <= count; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`, b = document.createElement('button');
    b.type = 'button'; b.textContent = d;
    b.classList.toggle('has', have.has(date)); b.classList.toggle('today', date === t);
    b.classList.toggle('here', !view.sign && date === view.date);
    b.setAttribute('aria-label', `${m}月${d}日${date === t ? '，今天' : ''}${have.has(date) ? '，有紀錄' : ''}`);
    b.onclick = () => { menu.close(); if (view.sign) leaveSign(null, date); else if (date !== view.date) openPage(date); };
    cells.push(b);
  }
  $('#days').replaceChildren(...cells);

  $$('.sign').forEach((box) => {
    const code = codes[box.dataset.role], renew = box.querySelector('.renew');
    box.querySelector('output').textContent = code || '';
    box.querySelector('button').textContent = code ? '傳送' : '產生代碼';
    renew.hidden = !code; renew.textContent = '換一組代碼'; delete renew.dataset.sure;
  });
  $('#bookCode').textContent = showCode(me.book);
  $('#otherBooks').replaceChildren(...me.others.map((b) => {
    const x = document.createElement('button'); x.type = 'button'; x.textContent = '換回 ' + showCode(b);
    x.onclick = () => { menu.close(); useBook(b); }; return x;
  }));
  $('#cloud').textContent = { ok: '內容會自動存到雲端', off: '還沒連上雲端，內容先存在這台裝置', wait: '正在連線' }[cloud];
}
const moveMonth = (n) => { const [y, m] = month.split('-').map(Number); month = new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); drawMenu(); };
$('#prevMonth').onclick = () => moveMonth(-1);
$('#nextMonth').onclick = () => moveMonth(1);

async function copy(text, ok) {
  try { await navigator.clipboard.writeText(text); toast(ok); } catch { toast('沒辦法自動複製，請長按代碼'); }
}
// 找家長簽名 / 找老師簽名:代碼一直有效,對方每次輸入都會到「當天」那一頁
$$('.sign').forEach((box) => {
  const role = box.dataset.role, who = role === 'p' ? '家長' : '老師';
  const btn = box.querySelector('button'), renew = box.querySelector('.renew');
  const make = async (again) => {
    const book = me.book;
    btn.disabled = renew.disabled = true;
    try {
      await ensureBook();
      const out = await api('code', { book, role, renew: again });
      if (book === me.book) codes[role] = out.code;
      fastUntil = Date.now() + 600e3; syncSoon(3000);
      if (again) toast('換好了，舊的代碼不能用了');
    } catch (e) { toast(why(e)); }
    btn.disabled = renew.disabled = false; drawMenu();
  };
  btn.onclick = async () => {
    const code = codes[role];
    if (!code) return make(false);
    fastUntil = Date.now() + 600e3; syncSoon(3000);
    const url = location.protocol.startsWith('http') ? `\n${location.origin}${location.pathname}#sign=${code}` : '';
    const text = `請幫我在聯絡簿${who}簽名！\n代碼：${code}\n每天都用同一組代碼，打開就是當天那一頁。${url}`;
    if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    return copy(text, '已複製，貼給' + who + '吧');
  };
  renew.onclick = () => {
    if (renew.dataset.sure) { delete renew.dataset.sure; return make(true); }
    renew.dataset.sure = '1'; renew.textContent = '舊的會失效，確定？'; // 再按一次才會換
  };
});

// 輸入代碼:6 個字 = 幫別人簽名,12 個字 = 打開整本聯絡簿
async function enterCode(raw) {
  const code = cleanCode(raw);
  if (code.length !== 6 && code.length !== 12) { toast('代碼好像少打或多打了'); return false; }
  try {
    if (code.length === 6) {
      const out = await api('page', { sign: code, from: 1e9 });
      if (syncing) await syncing;
      menu.close(); joinSign({ code, role: out.role, date: out.date });
    } else {
      if (code === me.book) { toast('現在打開的就是這一本'); return false; }
      await api('join', { book: code });
      menu.close(); useBook(code);
    }
    return true;
  } catch (e) { toast(why(e)); return false; }
}
for (const [f, i] of [['#signForm', '#signInput'], ['#bookForm', '#bookInput']]) {
  $(f).onsubmit = async (e) => {
    e.preventDefault(); const b = $(f + ' button'); b.disabled = true;
    if (await enterCode($(i).value)) $(i).value = '';
    b.disabled = false;
  };
}
$('#bookCode').onclick = () => copy(showCode(me.book), '已複製聯絡簿代碼');

function useBook(book) {
  me.others = [me.book, ...me.others].filter((b, i, a) => b !== book && a.indexOf(b) === i).slice(0, 5);
  me.book = book; me.created = true; saveMe(); cloudDays = []; codes = {};
  signSession(null); openPage(today()); toast('已打開 ' + showCode(book));
}
const signSession = (s) => { try { s ? sessionStorage.setItem('cb:sign', JSON.stringify(s)) : sessionStorage.removeItem('cb:sign'); } catch {} };
function joinSign(s) {
  signSession(s); color = 'b'; size = 1; openPage(s.date, s);
  toast(`請在${s.role === 'p' ? '家長' : '老師'}簽名的框框裡簽名`);
}
async function leaveSign(text, date) {
  endStroke(); signSession(null); clearTimeout(syncTimer);
  const saved = sync(); openPage(date || today());
  if (text) return toast(text);
  await saved;
  toast(cloud === 'ok' ? '簽名送出了，謝謝！' : '還沒連上雲端，連線後會自動送出');
}

// ===== 開始 =====
async function start() {
  day = today();
  let s = null; try { s = JSON.parse(sessionStorage.getItem('cb:sign')); } catch {}
  if (s?.code) { mode = 'draw'; openPage(day, s); } else openPage(day);
  await fromLink();
}
async function fromLink() { // 從分享的連結打開:網址#sign=代碼
  const m = location.hash.match(/^#sign=([A-Za-z0-9]+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  await enterCode(m[1]);
}
addEventListener('hashchange', fromLink);
start();
