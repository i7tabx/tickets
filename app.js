'use strict';
// ---------- PDF reading (runs in the browser) ----------
// pages: [[{s, x, y}]]  ->  { plain, left, right }
function pdfLines(items) {
  const rows = [];
  for (const i of [...items].sort((a, b) => b.y - a.y)) {
    const r = rows.at(-1);
    if (r && Math.abs(r.y - i.y) < 3) r.a.push(i); else rows.push({ y: i.y, a: [i] });
  }
  return rows.map(r => r.a.sort((a, b) => a.x - b.x).map(i => i.s).join(' ')).join('\n');
}
function pagesToText(pages) {
  // The payment block has two columns. Reading straight across mixes the fare
  // calculation with the fare amounts, so each side is read on its own.
  let plain = '', left = '', right = '';
  for (const p of pages) {
    plain += pdfLines(p) + '\n';
    const head = p.find(i => /^FARE DETAILS/i.test(i.s.trim()));
    const cut = head ? head.x - 4 : Infinity;
    left += pdfLines(p.filter(i => i.x < cut)) + '\n';
    right += pdfLines(p.filter(i => i.x >= cut)) + '\n';
  }
  return { plain, left, right };
}
const toNum = v => v ? Number(String(v).replace(/,/g, '')) : null;
const upTo1000 = v => v == null ? null : Math.ceil(v / 1000) * 1000;
const NOT_AIRPORT = new Set(['END', 'USD', 'NUC', 'IQD', 'ROE', 'EUR', 'AED', 'TRY']);
const isStatement = t => /Customer Statement/i.test(t.plain);

function parseTicket(t) {
  const g = (s, re) => (s.match(re)?.[1] || '').trim();
  let calc = g(t.left, /Fare\s*Calculation\s*:\s*([\s\S]+?)END/i);
  calc = calc.split(/(?:USD|NUC|IQD|EUR)\s*\d/)[0].replace(/\b[XO][/]/g, ' ');
  const route = [];
  for (const m of calc.matchAll(/(?<![A-Z])[A-Z]{3}(?![A-Z])/g))
    if (!NOT_AIRPORT.has(m[0]) && route.at(-1) !== m[0]) route.push(m[0]);
  const d = t.plain.match(/\bDate\s*:\s*(\d{1,2})\s*([A-Za-z]{3})\s*(\d{4})/);
  const mon = d ? 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(d[2].toLowerCase()) / 3 + 1 : 0;
  const side = t.right.trim() ? t.right : t.plain;
  const type = g(t.plain, /Passenger\s*:[^\n(]*\(([A-Z]{2,4})\)/);
  const total = toNum(g(side, /Total\s*Amount\s*:\s*IQD\s*([\d,]+(?:\.\d+)?)/i));
  return {
    no: g(t.plain, /Ticket\s*number\s*:\s*(\d{3}\s?\d{10})/i),
    name: g(t.plain, /Passenger\s*:\s*([^\n(]+?)\s*(?:\(|\n|$)/i).replace(/\s+/g, ' '),
    pnr: g(t.plain, /Booking\s*Reference\s*:\s*([A-Z0-9]{5,8})\b/i).toUpperCase(),
    route: route.length > 1 ? route.join(' ').toLowerCase() : '',
    date: d && mon >= 1 ? `${d[3]}-${String(mon).padStart(2, '0')}-${d[1].padStart(2, '0')}` : '',
    fare: toNum(g(side, /Fare\s*equivalent\s*:\s*IQD\s*([\d,]+(?:\.\d+)?)/i)),
    total: upTo1000(total),
    swap: /Taxes\s*:\s*IQD\s*PD|NO\s*ADC|\d\s*A(?:DC)?\b/i.test(side) && !/Fare\s*equivalent/i.test(side),
    cls: [...new Set([...t.plain.matchAll(/\bClass\s*:\s*([A-Z])\b/g)].map(m => m[1]))].slice(0, 2).join('/'),
    kind: { CHD: 'طفل', INF: 'رضيع' }[type] || ''
  };
}

function parseStatement(t) {
  const items = [], day = v => { const m = v.match(/^(\d\d)-(\d\d)-(\d\d)$/); return m ? `20${m[3]}-${m[2]}-${m[1]}` : ''; };
  let wait = null, date = '';
  for (const line of t.plain.split('\n')) {
    const s = line.trim();
    const inv = s.match(/^(\d\d-\d\d-\d\d)\s+Invoice\s+\d+/);
    if (inv) { date = day(inv[1]); }
    const m = s.match(/([A-Z0-9]{6})\s*\/\s*(\d{12,14})\s*\/\s*([^\n/]+)/);
    if (m) { wait = { pnr: m[1], no: m[2], name: m[3].replace(/\($/, '').trim(), date }; }
    const a = s.match(/IA--\w+\s*\/\s*([\d,]+\.\d{2})\s*[/]{2}/);
    if (a && wait) { items.push({ ...wait, amount: toNum(a[1]) }); wait = null; }
  }
  const o = t.plain.match(/Total\s+Outstanding\s*IQD\s*(-?[\d,]+\.\d{2,3})/);
  const p = t.plain.match(/From\s*:\s*(\S+)\s*-\s*To\s*:\s*(\S+)/);
  return { items, balance: o ? toNum(o[1]) : 0, period: p ? [p[1], p[2]] : null };
}

{
const KINDS = ['غرامة', 'دين', 'رصيد سابق', 'تذكرة قديمة'];
const $ = s => document.querySelector(s), app = $('#app');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = v => Math.round(v || 0).toLocaleString('en-US'), sum = (a, k) => a.reduce((s, x) => s + (x[k] || 0), 0);
const key = v => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const path = r => `<span class="ltr">${esc((r || '—').toUpperCase()).trim().split(/\s+/).join(' → ')}</span>`;
const count = (k, one, two, few, many) => k === 1 ? one : k === 2 ? two : k + ' ' + (k < 11 ? few : many);
const tickets = k => count(k, 'تذكرة وحدة', 'تذكرتين', 'تذاكر', 'تذكرة');
const shift = (d, k) => { const x = new Date(d + 'T12:00'); x.setDate(x.getDate() + k); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
const age = d => d ? Math.round((new Date(S.today + 'T12:00') - new Date(d + 'T12:00')) / 864e5) : 0;
const dayName = d => new Date(d + 'T12:00').toLocaleDateString('ar-IQ-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });

// ---------- server ----------
const call = (fn, ...a) => window.__api ? window.__api(fn, a) : Door.call(fn, a);

let S = null, view = 'home', cur = null, cl = null, q = '', day = null, stmt = null, msg = '', reading = '', undo = null, timer;
const hidden = new Set(), split = new Set(), edits = {};
let line = Promise.resolve(), waitingOps = 0;
const info = () => { $('#info').textContent = reading || (waitingOps ? 'جاري الحفظ بالشيت...' : S?.title ? S.title : ''); };
/** Writes go one after another in the background, so the screen never waits. The sheet has the last word: its answer replaces what is on screen, and a save that failed is taken back. */
let truth = null;
const settle = r => { truth = JSON.stringify(r); S = r; };
const send = (fn, args, done, fail) => {
  waitingOps++; info();
  line = line.then(async () => {
    let r, good = false;
    try { r = await call(fn, ...args); good = true; if (r?.clients) { truth = JSON.stringify(r); if (waitingOps === 1 || r.refs) S = r; } }
    catch (e) {
      fail?.(e); if (!S) { waitingOps--; info(); $('#info').textContent = e.message; return; }
      let back = truth, seen = false; if (e.net) try { back = truth = JSON.stringify(await call('boot')); seen = true; } catch (x) {}
      if (S) { S = JSON.parse(back); toast(fn === 'boot' ? e.message : seen ? 'انقطع الاتصال. المعروض هسه هو الموجود بالشيت، تأكد منه.' : e.net ? e.message + ' ما أعرف إذا انحفظت، حدّث الصفحة من يرجع الاتصال.' : 'ما انحفظت: ' + e.message); }
    }
    if (good) done?.(r);
    waitingOps--; draw(true);
  });
};
const toast = (m, back, more = '') => { undo = back || null; const e = $('#toast'); e.innerHTML = `<span>${esc(m)}</span>${back ? '<button data-a="undo">تراجع</button>' : ''}${more}`; e.hidden = false; clearTimeout(timer); timer = setTimeout(() => e.hidden = true, 9000); };
// ---------- the door: nothing is shown or read before the password ----------
const Door = (() => {
  const API = 'https://script.google.com/macros/s/AKfycbzYFLH7xRcKnj4F_Uk4wiOQn8U1KskM_eZ5q1PzF_DKgblHX9hugqEgminuD6qBqvGs/exec', KEEP = 'tickets.session', READS = ['hello', 'boot', 'newMail', 'mailPdfs'], ROUNDS = 600000, el = $('#door'), wait = ms => new Promise(r => setTimeout(r, ms));
  let s = '', salt = '', after = null, busy = false; try { s = localStorage.getItem(KEEP) || ''; } catch (e) {}
  const keep = v => { s = v; try { v ? localStorage.setItem(KEEP, v) : localStorage.removeItem(KEEP); } catch (e) {} };
  const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''), unhex = h => Uint8Array.from(h.match(/../g), x => parseInt(x, 16));
  /** The browser sends no cookies, so it does not matter which Google accounts are open. A read is tried again, a write never is. */
  const post = async body => {
    for (let k = 1; ; k++) {
      let out;
      try { const r = await fetch(API, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout?.(120000) }); out = await r.json(); }
      catch (e) { if (READS.includes(body.fn) && k < 3) { await wait(800 * k); continue; } throw Object.assign(Error(navigator.onLine ? 'ما وصل جواب من جوجل، جرب مرة ثانية.' : 'ماكو إنترنت.'), { net: true }); }
      if (out.error) throw Object.assign(Error(out.error), { shut: out.shut }); return out.ok;
    }
  };
  /** Arabic digits count as the same digits, so the keyboard does not matter. */
  const stretch = async (pass, salt) => { const t = pass.normalize('NFKC').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)), k = await crypto.subtle.importKey('raw', new TextEncoder().encode(t), 'PBKDF2', false, ['deriveBits']); return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(salt), iterations: ROUNDS }, k, 256)); };
  const box = (title, text, form, more = '') => { el.innerHTML = `<div class="gate"><h1>${title}</h1>${text ? `<p>${text}</p>` : ''}${form}<p class="say2" role="alert" aria-live="assertive"></p>${more}</div>`; };
  const pass = (id, label, kind) => `<label class="fl" for="${id}">${label}</label><div class="eye"><input id="${id}" name="${id}" type="password" dir="ltr" autocomplete="${kind}" required><button type="button" data-door="eye" aria-pressed="false">شوفها</button></div>`, me = '<input type="text" name="username" value="tickets" autocomplete="username" hidden>';
  const tell = (m, good) => { const p = el.querySelector('.say2'); if (p) { p.textContent = m; p.classList.toggle('good', !!good); } };
  const show = () => { document.body.classList.add('shut'); document.body.dataset.view = 'home'; el.hidden = false; const i = el.querySelector('input[type=password]'); if (i && matchMedia('(hover:hover)').matches) i.focus(); };
  const open = async () => { document.body.classList.remove('shut'); el.hidden = true; el.innerHTML = ''; await after(); };
  const work = async (b, text, fn) => { if (busy) return; busy = true; const t = b.textContent; b.disabled = true; b.textContent = text; try { await fn(); } catch (e) { tell(e.message); } busy = false; b.disabled = false; b.textContent = t; };
  const asks = why => {
    box('البرسيم للطيران', '<span class="br-en" dir="ltr">AL-BARSEEM AVIATION</span>', `<form data-door="in">${me}${pass('door-pass', 'كلمة السر', 'current-password')}<button class="go">ادخل</button></form>`, '<button class="txt" data-door="mail">نسيت كلمة السر</button>');
    show(); if (why) tell(why);
  };
  const first = () => { box('أول دخول', 'ادز رابط على إيميل التذاكر، ومنه تختار كلمة السر.', '<button class="go" data-door="mail">دز الرابط</button>'); show(); };
  const picks = code => {
    box('اختار كلمة سر', '8 خانات أو أكثر، حروف وأرقام. لا تستعملها بمكان ثاني.', `<form data-door="new" data-code="${esc(code)}">${me}${pass('door-new', 'كلمة السر الجديدة', 'new-password')}${pass('door-two', 'اكتبها مرة ثانية', 'new-password')}<button class="go">احفظ وادخل</button></form>`); show();
  };
  el.addEventListener('click', e => {
    const b = e.target.closest('button[data-door]'); if (!b) return;
    if (b.dataset.door === 'eye') { const i = b.previousElementSibling, on = i.type === 'password'; i.type = on ? 'text' : 'password'; b.setAttribute('aria-pressed', on); b.textContent = on ? 'اخفيها' : 'شوفها'; }
    if (b.dataset.door === 'mail') work(b, 'جاري الإرسال...', async () => { await post({ fn: 'forgot' }); tell('انرسل الرابط. افتح إيميل التذاكر ودوس عليه خلال نص ساعة.', true); });
  });
  el.addEventListener('submit', e => {
    e.preventDefault(); const f = e.target, b = f.querySelector('.go');
    if (f.dataset.door === 'in') work(b, 'جاري الدخول...', async () => { const v = f['door-pass'].value; if (!v) return; if (!salt) salt = (await post({ fn: 'hello' })).salt; keep(await post({ fn: 'login', key: await stretch(v, salt) })); await open(); });
    if (f.dataset.door === 'new') work(b, 'جاري الحفظ...', async () => {
      const v = f['door-new'].value; if (v.length < 8 || !/\p{L}/u.test(v) || !/\p{Nd}/u.test(v)) throw Error('لازم 8 خانات أو أكثر، وبيها حرف ورقم.'); if (v !== f['door-two'].value) throw Error('الكلمتين مو نفس الشي.');
      const fresh = hex(crypto.getRandomValues(new Uint8Array(16))); keep(await post({ fn: 'choose', code: f.dataset.code, salt: fresh, key: await stretch(v, fresh) })); salt = fresh; await open(); toast('انحفظت كلمة السر.');
    });
  });
  const shut = why => { keep(''); S = null; $('#dlg').close(); asks(why); };
  return {
    call: async (fn, args) => { try { return await post({ fn, args, s }); } catch (e) { if (e.shut) shut(e.message); throw e; } },
    async start(then) {
      after = then; if (top !== self) return; const m = location.hash.match(/^#new=([0-9a-f]{64})$/); if (location.hash) history.replaceState(null, '', location.pathname);
      if (m) return picks(m[1]); if (s) return open();
      asks(); try { const h = await post({ fn: 'hello' }); salt = h.salt; if (!h.set) first(); } catch (e) { tell(e.message); }
    },
    /** Leaves here, or on every device. */
    async leave(all) { try { await post({ fn: all ? 'leaveAll' : 'leave', s }); shut(); } catch (e) { e.shut ? shut() : toast('ما كدرت أقفله: ' + e.message); } }
  };
})();

const client = id => S.clients.find(c => c.id === id), cname = id => client(id)?.name || '';
const savable = () => S.clients.filter(c => !c.loose);
const myShare = () => `حصتك ${Math.round(S.terms.mine * 100)}%`;
const isTicket = r => !KINDS.includes(r.route);
const pending = () => S.pending.filter(p => !hidden.has(p.f)).map(p => ({ ...p, ...edits[p.f] }));
/** Tickets of one booking go together, because a booking belongs to one client. */
const groups = () => { const g = new Map(); for (const p of pending()) { const k = p.pnr && !split.has(p.pnr) ? p.pnr : p.f; g.has(k) ? g.get(k).push(p) : g.set(k, [p]); } return [...g].map(([k, t]) => ({ k, t })); };
const inSheet = no => key(no) && S.rows.find(r => key(r.no) === key(no));
const doubles = () => { const m = new Map(); S.rows.forEach(r => { const k = key(r.no); if (k) m.has(k) ? m.get(k).push(r) : m.set(k, [r]); }); return [...m.values()].filter(a => a.length > 1 && !a.some(r => memo(r).includes('مو مكررة'))); };

// ---------- look ----------
const TONE = ['#c8102e'];
const tone = id => TONE[Math.max(0, S.clients.findIndex(c => c.id === id)) % TONE.length];
const av = c => !c.loose ? crest(c.name) : `<span class="av" style="--k:${tone(c.id)}" aria-hidden="true">${esc(c.loose ? '؟' : c.name.split(' ').slice(0, 2).map(w => w.replace(/^ال/, '')[0]).join('\u200c'))}</span>`;
const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
// ---------- icons: Lucide ----------
const ICON = { home: svg('<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'), inbox: svg('<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2"/><path d="M13 17v2"/><path d="M13 11v2"/>'), review: svg('<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>'), radar: svg('<path d="M19.07 4.93A10 10 0 0 0 6.99 3.34"/><path d="M4 6h.01"/><path d="M2.29 9.62a10 10 0 1 0 19.02-1.27"/><path d="M16.24 7.76a6 6 0 1 0-8.01 8.91"/><path d="M12 18h.01"/><path d="M17.99 11.66a6 6 0 0 1-2.22 5.01"/><circle cx="12" cy="12" r="2"/><path d="m13.41 10.59 5.66-5.66"/>'), clients: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>'), statement: svg('<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M12 18v-6"/><path d="m9 15 3 3 3-3"/>') };
const SIGN = { day: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>'), night: svg('<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>'), loud: svg('<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>'), mute: svg('<path d="M11 4.702a.7.7 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.7.7 0 0 0 11 19.298z"/><path d="m16.5 14.5 5-5"/><path d="m16.5 9.5 5 5"/>') };

const PLANE = svg('<path d="M4 12h15M13 6l6 6-6 6"/>');
const NEXT = svg('<path d="M14.500 5.500L8 12l6.500 6.500"/>'), PREV = svg('<path d="M9.500 5.500L16 12l-6.500 6.500"/>');
const CITY = { BSR: 'البصرة', BGW: 'بغداد', EBL: 'أربيل', NJF: 'النجف', ISU: 'السليمانية', KIK: 'كركوك', OSM: 'الموصل', XNH: 'الناصرية', IST: 'إسطنبول', SAW: 'إسطنبول', ESB: 'أنقرة', AYT: 'أنطاليا', DXB: 'دبي', SHJ: 'الشارقة', AUH: 'أبوظبي', DOH: 'الدوحة', KWI: 'الكويت', BAH: 'البحرين', MCT: 'مسقط', JED: 'جدة', MED: 'المدينة', RUH: 'الرياض', BEY: 'بيروت', DAM: 'دمشق', AMM: 'عمّان', CAI: 'القاهرة', IKA: 'طهران', THR: 'طهران', MHD: 'مشهد', TBS: 'تبليسي', GYD: 'باكو', DEL: 'دلهي', BOM: 'مومباي', KUL: 'كوالالمبور', CAN: 'كوانزو', FRA: 'فرانكفورت', CPH: 'كوبنهاغن', MSQ: 'مينسك', SVO: 'موسكو', VKO: 'موسكو' };
const flight = r => {
  const c = (r || '').toUpperCase().split(/\s+/).filter(Boolean), back = c.length === 3 && c[0] === c[2];
  if (c.length !== 2 && !back) return `<div class="many">${path(r)}</div>`;
  const end = x => `<div><b>${esc(x)}</b><span>${CITY[x] || '&nbsp;'}</span></div>`;
  return `<div class="fl8">${end(c[0])}<div class="ln"><i>${PLANE}</i><span>${back ? 'ذهاب وعودة' : 'ذهاب فقط'}</span></div>${end(c[1])}</div>`;
};
/** Decorative bars drawn from the ticket number. */
const barcode = no => { let x = 0, s = ''; for (const d of (key(no) || '2073410435') + '073241') { const a = 1 + d % 3, b = 1.5 + d % 2; s += `#0a0a0a ${x}px ${x + a}px,#0000 ${x + a}px ${x + a + b}px,`; x += a + b; } return `<span class="code" aria-hidden="true" style="--bars:repeating-linear-gradient(90deg,${s.slice(0, -1)})"></span>`; };
const fig = (l, v, k = '') => `<div><dt>${l}</dt><dd class="${k}">${v}</dd></div>`;

// ---------- screens: each returns [sky part, page part, sky size] ----------
// ---------- small sounds, made on the spot. Off until the owner turns them on ----------
const Sound = (() => {
  let on = false, ctx, hiss, last = 0;
  try { on = localStorage.sound === 'on'; } catch (e) {}
  const button = () => { const b = $('#sndbtn'); b.innerHTML = SIGN[on ? 'loud' : 'mute']; b.setAttribute('aria-label', on ? 'سكّت الصوت' : 'شغّل الصوت'); b.setAttribute('aria-pressed', on); };
  /** The browser allows sound only after a touch, so the engine starts on the first one. */
  const ready = () => { if (!on) return false; if (!ctx) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return false; ctx = new C(); hiss = ctx.createBuffer(1, ctx.sampleRate * .4, ctx.sampleRate); const d = hiss.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; } if (ctx.state === 'suspended') ctx.resume(); return ctx.state === 'running'; };
  const noise = (from, to, q, loud, len, rise) => { const t = ctx.currentTime, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(); s.buffer = hiss; f.type = 'bandpass'; f.Q.value = q; f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + len); g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(loud, t + rise); g.gain.exponentialRampToValueAtTime(.0001, t + len); s.connect(f).connect(g).connect(ctx.destination); s.start(t, Math.random() * .1, len + .02); };
  addEventListener('pointerdown', () => { if (on) ready(); }, { passive: true });
  return {
    button,
    /** One leaf of the board lands. */
    click() { const t = performance.now(); if (t - last < 26 || !ready()) return; last = t; noise(2600 + Math.random() * 700, 1500, 2.2, .055, .028, .002); },
    /** A ticket slides like paper. */
    swoosh() { if (ready()) noise(700, 2400, .9, .045, .24, .07); },
    toggle() { on = !on; try { localStorage.sound = on ? 'on' : 'off'; } catch (e) {} button(); toast(on ? 'اشتغل الصوت' : 'انسكت الصوت'); if (on) { ready(); setTimeout(() => Sound.swoosh(), 60); } }
  };
})();
// ---------- what stays on screen while a filter changes ----------
const FX = window.Motion, gliders = new Map();
/** The white pill slides from the old choice to the new one on a spring, on every row of filters. */
const glide = still => document.querySelectorAll('.picks,.who,.chips').forEach((box, i) => {
  const on = box.querySelector('[aria-pressed=true]'), key = box.className + i, was = gliders.get(key); let p = box.querySelector(':scope>.pill'); if (!on) { p?.remove(); gliders.delete(key); return; }
  const to = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight }; if (!p) { p = document.createElement('i'); p.className = 'pill'; box.prepend(p); }
  if (was && !still && p.isConnected && was.x === to.x && was.w === to.w && p.style.width) return; gliders.set(key, to); p.style.top = to.y + 'px'; p.style.height = to.h + 'px'; p.style.left = 0;
  const put = (x, w) => { p.style.transform = `translateX(${x}px)`; p.style.width = w + 'px'; };
  if (!was || still || matchMedia('(prefers-reduced-motion: reduce)').matches || !FX) return put(to.x, to.w); put(was.x, was.w); p._run?.stop(); p._run = FX.animate(0, 1, { type: 'spring', stiffness: 380, damping: 34, onUpdate: k => put(was.x + (to.x - was.x) * k, was.w + (to.w - was.w) * k) });
});
/** The heading, the board, the buttons and the filters are never taken down: only what really changed is written again. */
const patchHome = html => {
  const cur = $('#hero .say'); if (!cur) return false; const t = document.createElement('template'); t.innerHTML = html; const next = t.content.querySelector('.say'), a = s => cur.querySelector(s), b = s => next.querySelector(s); if (!a('.count') || !b('.count')) return false;
  for (const s of ['.l1', '.lede']) if (a(s).innerHTML !== b(s).innerHTML) { a(s).innerHTML = b(s).innerHTML; if (!calm) FX?.animate(a(s), { opacity: [.25, 1], y: [5, 0] }, { duration: .28 }); }
  if (a('.title').className !== b('.title').className) a('.title').className = b('.title').className;
  if (a('.flaps').getAttribute('aria-label') !== b('.flaps').getAttribute('aria-label')) { a('.flaps').setAttribute('aria-label', b('.flaps').getAttribute('aria-label')); a('.flaps').innerHTML = b('.flaps').innerHTML; rattle(cur); if (!calm) { const g = a('.pulse') || a('.count').appendChild(Object.assign(document.createElement('i'), { className: 'pulse' })); FX?.animate(g, { opacity: [0, .9, 0], scale: [.92, 1.06, 1.12] }, { duration: .9, ease: 'easeOut' }); } }
  if (a('.cta').innerHTML !== b('.cta').innerHTML) a('.cta').innerHTML = b('.cta').innerHTML;
  const P = [...a('.picks').querySelectorAll('button')], Q = [...b('.picks').querySelectorAll('button')];
  if (P.length === Q.length && P.every((x, i) => x.dataset.only === Q[i].dataset.only)) P.forEach((x, i) => { x.setAttribute('aria-pressed', Q[i].getAttribute('aria-pressed')); const m = x.querySelector('small'), k = Q[i].querySelector('small').textContent; if (m.textContent !== k) m.textContent = k; });
  else { const pill = a('.picks>.pill'); a('.picks').innerHTML = b('.picks').innerHTML; if (pill) a('.picks').prepend(pill); }
  return true;
};
// ---------- the Al-Barseem clover: five leaves, as many filled as the ticket's tier ----------
const LEAF = 'M0-42.400C2.500-45 6-46 9.500-45.800C16-45.400 20-40.500 19.900-34.400C19.800-27.500 14-23 10-18C7-14 4.400-11.500 3.200-7.500H-3.200C-4.400-11.500-7-14-10-18C-14-23-19.800-27.500-19.900-34.400C-20-40.500-16-45.400-9.500-45.800C-6-46-2.500-45 0-42.400Z', VEIN = 'M-1.300-8L0-31L1.300-8Z';
/** The leaves fill from the top one: right, left, lower left, lower right. */
const LEAVES = [0, 72, 288, 216, 144];
/** All five leaves are always drawn on the same circle. Colours come from CSS: --leaf for a filled leaf, --rim for the outline of an empty one. */
const CloverTierIcon = ({ tier = 5, theme = '' } = {}) => {
  const k = Math.max(1, Math.min(5, Math.round(tier)));
  return `<svg class="clover${theme ? ' th-' + theme : ''}" viewBox="-50 -48 100 96" aria-hidden="true" data-tier="${k}">${LEAVES.map((a, i) => `<g transform="rotate(${a})">${i < k ? `<path class="on" fill-rule="evenodd" d="${LEAF}${VEIN}"/><path class="in" transform="translate(0 -5.500) scale(.76 .82)" d="${LEAF}"/>` : `<path class="off" d="${LEAF}"/><path class="vein" d="${VEIN}"/>`}</g>`).join('')}</svg>`;
};
/** The price alone picks the tier. Prices are in dinars, highest first. */
const TIERS = [
  { tier: 5, over: 750000, name: 'رويال', en: 'ROYAL' }, { tier: 4, over: 500000, name: 'بزنس', en: 'BUSINESS' }, { tier: 3, over: 250000, name: 'بريميوم', en: 'PREMIUM' },
  { tier: 2, over: 150000, name: 'ستاندرد', en: 'STANDARD' }, { tier: 1, over: -Infinity, name: 'بيسك', en: 'BASIC' }
].map(t => ({ ...t, css: 't' + t.tier, leaf: `${t.en} ${t.tier}-LEAF` }));
const tierOf = price => TIERS.find(t => price > t.over);
const BRAND = '<b class="br-en">AL-BARSEEM AVIATION</b><b class="br-ar">البرسيم للطيران</b>';
// ---------- client crests: an aircraft tail fin, each client in its own livery ----------
const crest = (() => {
  const PAINT = [['#c8102e', '#fff'], ['#fff', '#c8102e'], ['#0a0a0a', '#c8102e'], ['#fff', '#0a0a0a'], ['#c8102e', '#0a0a0a'], ['#0a0a0a', '#fff'], ['#8c8c8c', '#fff'], ['#5e0817', '#fff']];
  const MARK = [
    a => `<circle cx="60" cy="37" r="13" fill="${a}"/>`,
    a => `<path d="M14 72L92 28M20 92L98 48" stroke="${a}" stroke-width="9"/>`,
    a => `<path d="M26 62L58 36 92 62M26 84L58 58 92 84" stroke="${a}" stroke-width="8" fill="none"/>`,
    a => `<path d="M20 42q10-10 20 0t20 0 20 0 20 0M10 58q10-10 20 0t20 0 20 0 20 0M10 74q10-10 20 0t20 0 20 0 20 0" stroke="${a}" stroke-width="6" fill="none"/>`,
    a => `<path d="M30 22h60v7H30zM20 36h70v7H20zM10 50h80v7H10z" fill="${a}"/>`,
    a => `<path d="M58 18c2 13 6 17 18 20-12 3-16 7-18 20-2-13-6-17-18-20 12-3 16-7 18-20z" fill="${a}"/>`,
    a => `<circle cx="60" cy="38" r="13" fill="none" stroke="${a}" stroke-width="6"/><circle cx="60" cy="38" r="4" fill="${a}"/>`,
    a => `<path d="M96 14L14 78h82z" fill="${a}"/>`
  ];
  const made = new Map();
  const draw = i => {
    const [t, a] = PAINT[i % 8], fin = 'M17 76L49 15C51 11.500 54 10 58 10H71C75 10 77 12 76.200 16L64 76Z';
    return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http:/${'/'}www.w3.org/2000/svg" viewBox="0 0 88 88"><defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="#5a5a5a"/><stop offset="1" stop-color="#2a2a2a"/></linearGradient><linearGradient id="l" x2="1" y2=".4"><stop stop-color="#fff" stop-opacity=".28"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".34"/></linearGradient><clipPath id="f"><path d="${fin}"/></clipPath></defs><path fill="url(#s)" d="M0 0h88v88H0z"/><g clip-path="url(#f)"><path fill="${t}" d="M0 0h88v88H0z"/>${MARK[(i + (i >> 3) * 3) % 8](a)}<path d="M67 8L54.500 78" stroke="#000" stroke-opacity=".32" stroke-width="1.600"/><path fill="url(#l)" d="M0 0h88v88H0z"/></g><path d="M0 79C24 73 60 72 88 76V88H0Z" fill="${t}"/><path d="M0 79C24 73 60 72 88 76" stroke="#fff" stroke-opacity=".3" stroke-width="1.400" fill="none"/></svg>`);
  };
  /** The place of a name in the sheet picks its livery, so it stays the same on every page. */
  return name => {
    const all = [...new Set([...S.clients.map(c => c.tab), ...S.clients.filter(c => !c.loose).map(c => c.name)])], i = Math.max(0, all.indexOf(name));
    if (!made.has(i)) made.set(i, draw(i));
    return `<span class="av fin" style="background-image:url('${made.get(i)}')" aria-hidden="true"></span>`;
  };
})();
// ---------- background: one shot of the Al-Barseem jet, by day and by night ----------
const Film = (() => {
  const box = $('#film'), quiet = matchMedia('(prefers-reduced-motion: reduce)').matches, RAD = Math.PI / 180;
  /** How high the sun stands over Basra now, in degrees. */
  const sun = () => { const d = new Date(), n = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5, b = 2 * Math.PI * (n - 81) / 365, dec = 23.44 * Math.sin(b) * RAD, eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b), h = ((d.getUTCHours() + d.getUTCMinutes() / 60 + eot / 60 - 12) * 15 + 47.8) * RAD; return Math.asin(Math.sin(30.5 * RAD) * Math.sin(dec) + Math.cos(30.5 * RAD) * Math.cos(dec) * Math.cos(h)) / RAD; };
  const MODES = ['auto', 'day', 'night'];
  let mode = 'auto', sky = '', busy = false;
  try { if (MODES.includes(localStorage.sky)) mode = localStorage.sky; } catch (e) {}
  const wanted = () => mode === 'auto' ? sun() > -1 ? 'day' : 'night' : mode;
  const button = () => { const b = $('#skybtn'); b.innerHTML = `${SIGN[sky]}${mode === 'auto' ? '<small>تلقائي</small>' : ''}`; b.setAttribute('aria-label', 'السما: ' + { auto: 'حسب وقت البصرة', day: 'نهار', night: 'ليل' }[mode]); };
  /** Photo, tickets and pages change together in one short fade. */
  const dress = soft => { const k = wanted(); if (k === sky) return button(); const set = () => { sky = k; document.documentElement.dataset.sky = k; button(); }; soft && !quiet && document.startViewTransition && !document.hidden ? document.startViewTransition(set) : set(); };
  dress(); Sound.button();
  // three planes answer the mouse: the sky a little, the aircraft more, the tickets most (those move in their own loop)
  const planes = () => { if (quiet || !FX || !matchMedia('(hover:hover) and (pointer:fine)').matches) return; const sk = box.querySelector('.sk'), jt = box.querySelector('.jt'), mx = FX.motionValue(0), my = FX.motionValue(0), sx = FX.springValue(mx, { stiffness: 45, damping: 16 }), sy = FX.springValue(my, { stiffness: 45, damping: 16 }); const put = () => { const x = sx.get(), y = sy.get(); sk.style.setProperty('--p', `${(x * -14).toFixed(2)}px,${(y * -7).toFixed(2)}px`); jt.style.setProperty('--p', `${(x * -34).toFixed(2)}px,${(y * -16).toFixed(2)}px`); }; sx.on('change', put); sy.on('change', put); addEventListener('pointermove', e => { if (e.pointerType !== 'mouse') return; mx.set(e.clientX / innerWidth - .5); my.set(e.clientY / innerHeight - .5); }, { passive: true }); };
  return {
    /** The body of the aircraft always starts below the filters, on any window: it moves down, and gets smaller when there is no room. */
    fit(under, right) { const e = box.querySelector('.fit'); if (innerWidth < 768) return; const H = innerHeight, h = Math.max(H, innerWidth / 1.53699), top = H - h * .3759, end = H - h * .1683, want = Math.max(top, under + 12), s = Math.max(.42, Math.min(1, (H - 14 - want) / (end - top))); const w = h * 1.53699 * .84317, fin = innerWidth / 2 + h * 1.53699 * (.11025 + .421585 - .5) + w * .235 * s, x = Math.max(0, Math.min(innerWidth * .05, right + 14 - fin)); e.style.transform = want > top + .5 || s < 1 || x ? `translate(${x.toFixed(1)}px,${(want - top).toFixed(1)}px) scale(${s.toFixed(4)})` : ''; },
    /** On a phone the aircraft flies in the space between the deck and the bar at the bottom, when there is any. */
    under(from, to) { const h = Math.max(innerHeight, innerWidth / .46137), size = h * .46137 * .9484 * 550 / 2172, mid = innerHeight - h + h * .76069 + size * .52, room = to - from; box.querySelector('.fit').style.transform = room > 40 ? `translateY(${((from + to) / 2 + Math.min(0, (room - size) / 5) - mid).toFixed(1)}px)` : ''; },
    start() { planes(); setInterval(() => dress(true), 60000); document.addEventListener('visibilitychange', () => document.hidden || dress(true)); },
    mode() { mode = MODES[(MODES.indexOf(mode) + 1) % 3]; try { localStorage.sky = mode; } catch (e) {} dress(true); toast({ auto: 'السما حسب وقت البصرة', day: 'نهار', night: 'ليل' }[mode]); },
    /** Paid or saved: the camera moves in on the jet and back. */
    go() { if (quiet || busy) return; busy = true; const jt = box.querySelector('.jt'); jt.animate([{ translate: '0 0' }, { translate: '-2.6vw -10px', offset: .35 }, { translate: '0 0' }], { duration: 2400, easing: 'cubic-bezier(.4,0,.2,1)' }).onfinish = () => { busy = false; }; }
  };
})();
const topCity = tk => { const m = {}; tk.forEach(r => new Set((r.route || '').toUpperCase().split(/\s+/)).forEach(c => { if (c !== 'BSR' && CITY[c]) m[CITY[c]] = (m[CITY[c]] || 0) + 1; })); return Object.entries(m).sort((a, b) => b[1] - a[1])[0]?.[0] || '—'; };

// ---------- who owes what ----------
const LATE = 14;
const tabs = () => [...new Set(S.clients.map(c => c.tab))];
const owes = rows => rows.filter(r => !r.paid);
const late = r => !r.paid && r.date && age(r.date) >= LATE;
const weeks = d => { const k = Math.floor(d / 7); return count(k, 'أسبوع', 'أسبوعين', 'أسابيع', 'أسبوع'); };
/** Saturday that opens the week of a day. */
const weekStart = d => shift(d, -((new Date(d + 'T12:00').getDay() + 1) % 7));
/** The number on airport flap tiles. */
const flap = v => `<span class="flaps" dir="ltr" role="text" aria-label="${n(v)}">${[...n(v)].map(c => c === ',' ? '<u>,</u>' : `<i data-d="${c}"><s class="up">${c}</s><s class="lo">${c}</s></i>`).join('')}</span>`;
const letters = s => s.replace(/\(.*/, '').split(' ').slice(0, 2).map(w => w.replace(/^ال/, '')[0]).join('\u200c');
const avTab = t => crest(t);

let animate = true, swapping = false;
const spot = r => esc(isTicket(r) ? goesTo(r) : r.route.split(' ')[0]);
/** A tier as a boarding pass. A tap shows only its unpaid tickets above. */
const tierCard = (t, rows) => {
  const R = rows.filter(r => tierOf(r.total) === t), due = owes(R).length;
  return `<button class="tcard ${t.css}" data-only="${t.css}" aria-pressed="${only === t.css}" ${due ? '' : 'disabled'} aria-label="${t.name}، ${tickets(R.length)}، ${n(sum(R, 'total'))}"><span class="tb"><span class="tm">${CloverTierIcon(t)}<span>${BRAND}</span></span><span class="tl"><b>${t.leaf}</b><span dir="rtl">${n(sum(R, 'total'))}</span></span><span class="ts"><b>${R.length}</b><small>تذكرة</small>${stripes(String(t.tier).repeat(9))}</span></span></button>`;
};
/** The two aircraft of the fleet: tiers 1 to 4 fly on the airliner, tier 5 on the private jet. */
const fleet = rows => {
  const top = rows.filter(r => tierOf(r.total).tier === 5), rest = rows.filter(r => tierOf(r.total).tier < 5), line = R => `<span>${R.length ? tickets(R.length) : 'ماكو تذاكر'}</span><b>${n(sum(R, 'total'))}</b>`;
  return `<div class="fleet"><figure class="ac"><div class="pic"><span class="mini-shot"><img class="day" src="sky-day.webp" alt="" loading="lazy" decoding="async"><img class="night" src="sky-night.webp" alt="" loading="lazy" decoding="async"><img class="day j" src="jet-day-m.webp" alt="" loading="lazy" decoding="async"><img class="night j" src="jet-night-m.webp" alt="" loading="lazy" decoding="async"></span></div><figcaption><h3>الرحلات العادية</h3><p>${line(rest)}</p></figcaption></figure><figure class="ac vip"><div class="pic">${CloverTierIcon({ tier: 5, theme: 'night' })}</div><figcaption><h3>الرحلات الخاصة VIP</h3><p>${line(top)}</p></figcaption></figure></div>`;
};
const home = () => {
  const p = pending().length, un = owes(S.rows), F = un.filter(inOnly), old = F.filter(late), debt = sum(F, 'total'), tk = S.rows.filter(isTicket), list = tabs().map(t => { const u = owes(S.rows.filter(r => r.tab === t)); return { t, due: sum(u, 'total'), old: sum(u.filter(late), 'total') }; }).filter(x => x.due).sort((a, b) => b.due - a.due), max = Math.max(1, ...list.map(x => x.due));
  const dbl = doubles(), loose = S.clients.find(c => c.loose), lk = loose ? S.rows.filter(r => r.cid === loose.id).length : 0;
  const bk = S.backup && Math.floor((Date.now() - new Date(S.backup.at)) / 864e5);
  const note = (bk >= 2 ? `<div class="miss"><span>النسخة الاحتياطية واگفة من ${count(bk, 'يوم', 'يومين', 'أيام', 'يوم')}</span><button data-a="backup">خذ نسخة هسه</button></div>` : '') + (lk ? `<div class="miss"><span>${tickets(lk)} بحساب ${esc(loose.tab)} وما محدد تابعة لمن</span><button data-tab="${esc(loose.tab)}" data-sub="${esc(loose.id)}">حددها</button></div>` : '') + dbl.map(a => `<div class="miss"><span><b><bdi>${esc(bare(a[0]))}</bdi></b> مسجلة ${count(a.length, 'مرة', 'مرتين', 'مرات', 'مرة')} عند ${esc([...new Set(a.map(r => r.tab))].join(' و'))}<br><span class="small mute ltr">${esc(a[0].no)}</span></span><button data-tab="${esc(a[0].tab)}" data-q="${esc(a[0].no)}" data-list="${a.every(r => r.paid) ? 'paid' : 'due'}">شوفها</button></div>`).join('');
  const chip = (k, l, m, c = '') => m ? `<button data-only="${esc(k)}" aria-pressed="${k === only}">${c === 'face' ? avTab(k) : c === 'leaf' ? CloverTierIcon(TIERS.find(t => t.css === k)) : c ? `<i style="background:${c}"></i>` : ''}${l} <small>${m}</small></button>` : '', L = ring();
  const words = only === '*' || only === 'late' || TIERS.some(t => t.css === only) ? 'الناس' : esc(only), more = un.length ? `${L.length < F.length && !find ? `<span class="wide">هنا أقدم ${L.length} من ${F.length}. </span>` : ''}${old.length ? (old.length === F.length ? `كلها عبرت الأسبوعين` : `${tickets(old.length)} عبرت الأسبوعين`) : 'ماكو شي عابر أسبوعين'}` : 'كل التذاكر مدفوعة.';
  return [`<div class="say"><h1>${un.length ? `<span class="over"><button class="turn" data-a="mix" aria-label="اخلط التذاكر">${JET}<span>${L[0] ? spot(L[0]) : ''}</span></button><span class="cur" dir="rtl">د.ع</span></span><span class="l1">${only === 'late' ? 'متأخر عند' : 'إلك عند'} ${words}</span><span class="title${debt >= 1e7 ? ' long' : ''} count">${flap(debt)}<span class="cur" dir="rtl">د.ع</span></span>` : '<span class="title">كلهم دافعين</span>'}</h1><p class="lede">${more}</p><div class="cta">${p ? `<button class="go" data-go="inbox">سجّل ${p} جديدة</button>` : ''}${un.length ? `<button data-a="lay">${laid ? 'دوّرها' : 'افرشها'}</button>` : ''}</div><div class="picks">${chip('*', 'الكل', un.length)}${chip('late', 'متأخرة', un.filter(late).length, '#c8102e')}${TIERS.filter(t => t.css === only).map(t => chip(t.css, t.name, F.length, 'leaf')).join('')}${tabs().map((t, i) => [t, un.filter(r => r.tab === t).length, i]).sort((a, b) => b[1] - a[1]).map(([t, m, i]) => chip(t, esc(t), m, 'face')).join('')}</div>${un.length ? '<div class="deck"></div>' : ''}</div>`,
  `<div class="board"><div class="panel wide"><dl class="figs f4">${fig('المبيعات', n(sum(tk, 'total')))}${fig(myShare(), n(sum(tk, 'fare') * S.terms.mine))}${fig('التذاكر', tk.length)}${fig('أكثر وجهة', topCity(tk))}</dl></div>
<div class="panel"><h2>منو عليه فلوس</h2><p class="key small mute"><span><i class="old"></i>عبرت الأسبوعين</span><span><i></i>أقل من أسبوعين</span></p><div class="debt">${list.map(x => `<button data-tab="${esc(x.t)}">${avTab(x.t)}<b>${esc(x.t)}</b><b>${n(x.due)}</b><span class="bar"><i class="old" style="width:${x.old / max * 100}%"></i><i style="width:${(x.due - x.old) / max * 100}%"></i></span></button>`).join('') || '<p class="okbox">كلهم دافعين.</p>'}</div></div>
<div class="panel ${note ? 'first' : ''}"><h2>${note ? 'يحتاج انتباهك' : 'كل شي مرتب'}</h2>${note || '<p class="mute">ماكو تذاكر مكررة أو بدون زبون.</p>'}<div class="acts" style="margin-top:16px"><button data-go="statement">طابق كشف الشركة</button><a class="small" style="color:var(--link);text-underline-offset:4px" href="${esc(S.url)}" target="_blank" rel="noopener">افتح الشيت</a><button class="txt small" data-a="settings">الإعدادات</button></div></div>
<div class="panel full"><h2>درجات التذاكر</h2><p class="small mute">حسب السعر. دوس على درجة وتطلعلك تذاكرها اللي ما مدفوعة.</p><div class="tiers">${TIERS.map(t => tierCard(t, tk)).join('')}</div></div>
<div class="panel full"><h2>الأسطول</h2>${fleet(tk)}</div></div>`, 'home'];
};

// ---------- flight ticket card ----------
/** The booking class alone picks the text under the barcode. It never touches the colour. */
const classLabel = cls => !cls ? '' : cls.length > 1 ? cls.split('/').map(c => (c === 'J' ? 'FIRST • ' : 'STANDARD • ') + c).join(' / ') : (cls === 'J' ? 'FIRST CLASS • ' : 'STANDARD CLASS • ') + cls;
const AIRPORT = { BSR: 'BASRA INTL', BGW: 'BAGHDAD INTL', EBL: 'ERBIL INTL', NJF: 'NAJAF INTL', ISU: 'SULAYMANIYAH', KIK: 'KIRKUK INTL', OSM: 'MOSUL INTL', XNH: 'NASIRIYAH', IST: 'ISTANBUL', SAW: 'SABIHA GOKCEN', ESB: 'ESENBOGA', AYT: 'ANTALYA', DXB: 'DUBAI INTL', SHJ: 'SHARJAH INTL', AUH: 'ZAYED INTL', DOH: 'HAMAD INTL', KWI: 'KUWAIT INTL', BAH: 'BAHRAIN INTL', MCT: 'MUSCAT INTL', JED: 'KING ABDULAZIZ', MED: 'MADINAH', RUH: 'KING KHALID', BEY: 'BEIRUT RHI', DAM: 'DAMASCUS INTL', AMM: 'QUEEN ALIA', CAI: 'CAIRO INTL', IKA: 'IMAM KHOMEINI', THR: 'MEHRABAD', MHD: 'MASHHAD INTL', TBS: 'TBILISI INTL', GYD: 'BAKU', DEL: 'DELHI INTL', BOM: 'MUMBAI INTL', KUL: 'KUALA LUMPUR', CAN: 'GUANGZHOU', FRA: 'FRANKFURT', CPH: 'COPENHAGEN', MSQ: 'MINSK', SVO: 'SHEREMETYEVO', VKO: 'VNUKOVO' };
/** Where the ticket goes: the far end of a return trip, or the last airport. */
const goesTo = r => { const p = (r.route || '').toUpperCase().split(/\s+/).filter(Boolean); return p.length > 2 && p[0] === p.at(-1) ? p[Math.floor(p.length / 2)] : p.at(-1) || '—'; };
const JET = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22 12c0-.9-1-1.500-2.300-1.500h-4.900L9.600 3H7.700l2.500 7.500H5.700L4 8.300H2.500L3.600 12l-1.100 3.700H4l1.700-2.200h4.500L7.700 21h1.900l5.200-7.500h4.900C21 13.500 22 12.900 22 12z"/></svg>';
/** Bars from the ticket number, so each ticket has its own. */
const stripes = no => { let x = 0, s = ''; for (const c of (key(no) || '2073410435') + '0732414') { const a = 1 + c % 3, b = 1 + (+c + 1) % 3; s += `M${x} 0h${a}v10h-${a}z`; x += a + b; } return `<svg class="tc-bars" viewBox="0 0 ${x - 1} 10" preserveAspectRatio="none" fill="currentColor" aria-hidden="true"><path d="${s}"/></svg>`; };
const ageText = r => { const d = r.date ? age(r.date) : -1; return r.paid ? ['دفع', 'ok'] : late(r) ? [weeks(d), 'late'] : d >= 7 ? ['أسبوع', ''] : [d > 0 ? count(d, 'يوم', 'يومين', 'أيام', 'يوم') : d ? 'ما دفع' : 'اليوم', '']; };
const cover = r => {
  const t = tierOf(r.total), fly = isTicket(r), to = goesTo(r), [old, how] = ageText(r), cls = fly ? r.cls || '' : '', [first, ...rest] = bare(r).split(' ');
  return `<span class="cv ${t.css}"><span class="tc-top"><b class="${fly ? '' : 'ar'}">${esc(fly ? to : r.route)}</b>${fly ? JET : ''}${cls ? `<span class="tc-cls"><i>CLASS </i>${esc(cls)}</span>` : ''}</span>${fly ? `<span class="tc-air">${esc(AIRPORT[to] || CITY[to] || 'AIRPORT')}<i> • ${esc(to)}</i></span>` : ''}<span class="tc-leaf">${CloverTierIcon(t)}<span class="tc-tags"><b>${t.en}<i> ${t.tier}-LEAF</i></b><u class="${how}">${old}</u></span></span><span class="tc-who"><bdi>${esc(first || 'بدون اسم')}${rest.length ? `<i> ${esc(rest.join(' '))}</i>` : ''}</bdi><bdi>${esc(who4(r))}</bdi></span><span class="tc-price"><strong>${n(r.total)}</strong><em>د.ع</em></span>${stripes(r.no)}<span class="tc-cap">${esc(classLabel(cls) || r.no || '')}</span></span>`;
};
const mini = r => `<span class="mini ${tierOf(r.total).css}"><b>${esc(isTicket(r) ? goesTo(r) : r.route.split(' ')[0])}</b></span>`;
// ---------- tickets in orbit: every unpaid ticket is a 3D card round the number ----------
const plain = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f\u064b-\u0655]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
const rid = r => r.tab + '|' + r.row;
/** The owner's own tickets have a tab of their own. The person behind each one is its note, and notes sit after the name in the sheet. */
const OWN = 'تذاكري', SEP = ' - ملاحظة: ';
const bare = r => (r.name || '').split(SEP)[0] || 'بدون اسم', memo = r => (r.name || '').split(SEP).slice(1).join(SEP).trim();
const people = () => [...new Set(S.rows.filter(r => r.tab === OWN).map(memo).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
const who4 = r => { if (r.tab === OWN) return memo(r) || OWN; const c = client(r.cid); return c && !c.loose && c.name !== r.tab ? c.name : r.tab; };

let only = '*', find = '', peek = null, laid = false;
const justPaid = [];
const inOnly = r => only === '*' || (only === 'late' ? late(r) : /^t[1-5]$/.test(only) ? tierOf(r.total).css === only : r.tab === only);
const hay = r => plain([r.name, r.no, r.route, ...(r.route || '').toUpperCase().split(' ').map(c => CITY[c] || ''), r.tab, cname(r.cid)].join(' '));
const hits = () => { const Q = plain(find.trim()); return Q ? S.rows.filter(r => hay(r).includes(Q)).sort((a, b) => a.paid - b.paid || a.date.localeCompare(b.date)) : []; };
const ring = () => { const a = find.trim() ? hits() : owes(S.rows).filter(inOnly).sort((a, b) => a.date.localeCompare(b.date)); return a.slice(0, innerWidth < 768 ? 11 : 12); };

const Orbit = (() => {
  const K = { x: [120, 17], y: [120, 17], z: [140, 20], rx: [160, 18], ry: [160, 18], rz: [120, 15], s: [170, 21], o: [90, 19], open: [110, 20] }, KEYS = Object.keys(K), TAU = Math.PI * 2;
  const TILT = [-16, 12, -8, 15, -13, 9, -18, 11, -6, 17, -12, 7], books = new Map();
  let box, W = 0, H = 0, T = 0, B = 0, sayB = 0, BW = 150, BH = 199, path = [], on = false, running = false, last = 0, now = 0, phase = 0, phaseV = 0, mx = .5, my = .5, px = -1e4, py = -1e4, hover = null, held = null, spin = null, focusAt = 0, throws = 0, fx = 0, fy = 0, first = true, tilts = [...TILT], beat = 0, deckAt = 0, deckTo = 0, deckY = 0, swipe = null;
  const lerp = (a, b, k) => a + (b - a) * k, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), step01 = (a, b, v) => { const k = clamp((v - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
  /** Where a thing really sits in the page, even while it is still sliding in. */
  const docY = e => { let y = 0; for (; e; e = e.offsetParent) y += e.offsetTop; return y; };
  /** A rounded rectangle, walked by length so the booklets keep equal gaps. */
  const layout = () => {
    if (!box || !box.clientWidth) return; W = box.clientWidth; H = box.clientHeight; const top = box.getBoundingClientRect().top, nav = $('#nav'), fixed = getComputedStyle(nav).position === 'fixed';
    T = $('#desk .bar1').getBoundingClientRect().bottom - top; B = (W < 768 && !laid ? Math.min(H, innerHeight) : H) - (fixed ? nav.offsetHeight : 0); 
    BW = W < 768 ? laid ? Math.min(W * .305, 134) : Math.min(W * .345, 168) : Math.min(clamp(W * .132, 122, 230), (B - T) * .25); BH = BW * 1.477; 
    // a short phone: the deck gets a little smaller when that makes room for the whole aircraft under it
    if (W < 768 && !laid && $('.deck')) { const free = B - (docY($('.deck')) - docY(box)) - 18, small = W * .3; if (free - BH < 88 && free - small * 1.477 > 58) { BW = Math.max(small, (free - 88) / 1.477); BH = BW * 1.477; } else if (free < BH) { BW = Math.max(W * .265, (free + 6) / 1.477); BH = BW * 1.477; } }
    const sky = $('#sky'); sky.style.setProperty('--w', BW + 'px'); sky.classList.toggle('sm', BW < 150); sky.classList.toggle('xs', BW < 126);
    const say = $('.say'), slot = $('.deck'); sayB = say ? say.getBoundingClientRect().bottom - top : T + 200; if (slot?.offsetHeight) { deckY = docY(slot) - docY(box) + slot.offsetHeight / 2; if (W < 768 && !laid) Film.under(deckY + docY(box) + BH / 2, B + docY(box)); }
    const few = Math.ceil(ring().length / 3), tall = laid && W < 768 ? sayB + few * (BH * .9 + 16) + 96 : 0; sky.style.minHeight = tall > innerHeight ? Math.round(tall) + 'px' : '';
    const rx = W / 2 - BW * .6, hi = T + BH * .6, lo = B + BH * .05, ry = (lo - hi) / 2, cy = (lo + hi) / 2, P = []; let L = 0;
    for (let i = 0; i <= 720; i++) { const a = i / 720 * TAU - Math.PI / 2, c = Math.cos(a), s = Math.sin(a), x = W / 2 + Math.sign(c) * Math.sqrt(Math.abs(c)) * rx, y = cy + Math.sign(s) * Math.sqrt(Math.abs(s)) * ry; if (i) L += Math.hypot(x - P[i - 1][0], y - P[i - 1][1]); P.push([x, y, L]); }
    const row = $('.picks'); if (row && !laid) { const all = row.querySelectorAll('button'); Film.fit(docY(row) + row.offsetHeight, Math.max(...[...all].map(b => b.getBoundingClientRect().right))); };
    path = P; if (calm) still();
  };
  const at = u => { const d = ((u % 1) + 1) % 1 * path[720][2]; let a = 0, b = 720; while (b - a > 1) { const m = (a + b) >> 1; path[m][2] < d ? a = m : b = m; } const k = (d - path[a][2]) / (path[b][2] - path[a][2] || 1); return [lerp(path[a][0], path[b][0], k), lerp(path[a][1], path[b][1], k)]; };
  const inner = r => `<i class="glow"></i><div class="b3d"><i class="f back"></i><i class="f leaf"></i><div class="f page"><small>${esc(who4(r))}</small><b><bdi>${esc(bare(r))}</bdi></b><span>${isTicket(r) ? path2(r) : esc(r.route)}</span><strong>${n(r.total)}</strong><small class="ltr">${esc(r.date)}</small>${r.cls ? `<small class="ltr">${esc(classLabel(r.cls))}</small>` : ''}${r.no ? `<small class="ltr">${esc(r.no)}</small>` : ''}</div><div class="f front">${cover(r)}<span class="inside"><em class="${r.paid ? 'ok' : late(r) ? 'no' : ''}">${r.paid ? 'مدفوعة' : late(r) ? 'متأخرة' : 'ما دفع'}</em></span></div></div>`;
  const path2 = r => `<span class="ltr">${esc((r.route || '').toUpperCase()).trim().split(/\s+/).join(' → ')}</span>`;
  const make = (r, i, delay) => {
    const el = document.createElement('div'), id = rid(r); el.className = 'book'; el.tabIndex = 0; el.setAttribute('role', 'button'); el.dataset.book = id; box.append(el);
    const h = Math.sin((r.row + r.tab.length * 7) * 91.7) * .5 + .5, b = { id, el, r, html: '', k: i, n: 1, on: true, fresh: true, seed: h, tilt: tilts[i % 12], born: now + delay, p: { x: W / 2, y: (T + B) / 2, z: 0, rx: 0, ry: 0, rz: tilts[i % 12] * 2, s: .15, o: 0, open: 0 }, v: Object.fromEntries(KEYS.map(k => [k, 0])) };
    books.set(id, b); return b;
  };
  const dress = b => { const h = inner(b.r); if (h !== b.html) { b.el.innerHTML = b.html = h; b.el.setAttribute('aria-label', `${bare(b.r)}، ${who4(b.r)}، ${n(b.r.total)}، ${tierOf(b.r.total).name}`); } b.el.classList.toggle('late', late(b.r)); };
  const sync = active => {
    on = active; box ||= $('#orbit'); $('#desk').hidden = box.hidden = !on; if (!on) { shut(true); hover = null; tipOff(); return; }
    layout(); const list = ring(), L = list.length, a = peek && S.rows.find(r => rid(r) === peek); if (peek && !a) shut(true);
    const keep = new Set(list.map(rid)); let late0 = 0;
    list.forEach((r, i) => { let b = books.get(rid(r)); if (b?.gone) { b.el.remove(); books.delete(b.id); b = null; }
      // a ticket whose new place is on the other side leaves from its own edge and a new one comes in there, so nothing crosses the number
      if (b && !calm && !laid && !peek && !first && W >= 768 && path.length) { const to = goal({ ...b, k: i, n: L, on: true }); if (b.p.o < .3) { b.fresh = true; b.p.o = 0; } else if (Math.abs(to.x - b.p.x) > W * .4 || Math.abs(to.y - b.p.y) > H * .4) { books.delete(b.id); b.id += '~' + now; b.on = false; b.off = now + i * .04; b.el.removeAttribute('data-book'); b.el.setAttribute('aria-hidden', 'true'); books.set(b.id, b); b = null; } } if (!b) b = make(r, i, calm ? 0 : (first ? .25 : .06) + late0++ * .04); b.r = r; b.k = i; b.n = L; b.on = true; dress(b); });
    if (a) { let b = books.get(peek); if (!b) b = make(a, 0, 0); b.r = a; if (!keep.has(peek)) { b.k = 0; b.n = Math.max(1, L); b.on = false; } dress(b); }
    let gone = 0; books.forEach(b => { if (!keep.has(b.id) && b.id !== peek && b.on) { b.on = false; b.off = now + gone++ * .04; } }); if (L) first = false;
    paper(); if (calm) still(); else if (!running) { running = true; last = 0; requestAnimationFrame(loop); }
  };
  const goal = (b, i, L) => {
    const S0 = b.seed, d = .6 + S0 * .8, dx = mx - .5, dy = my - .5, g = { x: 0, y: 0, z: 0, rx: -dy * 16, ry: dx * 22, rz: b.tilt, s: 1, o: 1, open: 0 }, phone = W < 768;
    if (peek === b.id) {
      const s = phone ? Math.max(.52, Math.min(1.75, (B - T - 376) / BH, (W - 34) / 2 / BW)) : Math.min(1.7, H * .56 / BH);
      g.x = phone ? W / 2 - BW * s * .5 : W - Math.max(BW * s * 1.5 + 30, W * .53 - BW * s / 2 - 24); g.y = phone ? T + 22 + BH * s / 2 : (T + B) / 2 - 8; g.z = 120; g.rz = 0; g.rx = -dy * 8; g.ry = (phone ? 6 : 12) + dx * 12; g.s = s / 1.068; g.open = calm || now - focusAt > .65 ? .96 : 0; return g;
    }
    if (!b.on && now >= (b.off || 0)) { g.x = b.p.x < W / 2 ? -BW * 1.1 : W + BW * 1.1; g.y = b.p.y; g.rz = b.tilt * 1.6; g.s = .78; g.o = 0; return g; }
    if (phone && !laid) {
      // a fanned deck: the next ticket waits on the left, and the last one comes round again
      let k = b.k - deckAt; if (b.n > 4) { k = ((k % b.n) + b.n) % b.n; if (k > b.n / 2) k -= b.n; } const a = Math.abs(k), s = 1 - Math.min(a, 3) * .11;
      g.x = W / 2 - Math.sign(k) * Math.pow(a, .82) * BW * .66; g.y = deckY + Math.pow(a, 1.6) * 7 - (a < .5 && !calm ? Math.sin(now * 1.1) * 2 : 0); g.z = 60 - a * 45; g.s = s; g.rz = -k * 6.5; g.rx = 0; g.ry = clamp(k * 9, -20, 20); g.o = clamp(2.9 - a, 0, 1); b.near = a;
    } else if (laid) {
      const cols = Math.min(b.n, phone ? 3 : 6), rows = Math.ceil(b.n / cols), top = sayB + 14, room = B - top - 14, s = clamp(Math.min((room / rows - 14) / BH, ((W - 24) / cols - 14) / BW, 1.05), .3, 1.05), cw = BW * s + (phone ? 12 : 22), ch = Math.min(BH * s + 22, room / rows), q = b.k % cols, r = Math.floor(b.k / cols), inRow = Math.min(cols, b.n - r * cols);
      g.x = W / 2 - (q - (inRow - 1) / 2) * cw - dx * 12 * d; g.y = top + room / 2 + (r - (rows - 1) / 2) * ch - dy * 8 * d; g.s = s; g.rz = b.tilt * .12;
    } else {
      const [x, y] = at(phase / TAU + b.k / b.n), side = Math.abs(x - W / 2) / (W / 2), mid = 1 - step01(.5, .74, side), low = y > (T + B) / 2, far = b.k % 2;
      // two lanes at each edge, one nearer than the other; on the way across they leave the screen, so the middle stays open
      g.x = x + Math.sign(x - W / 2) * far * BW * .3 - dx * (far ? 16 : 34) * d; g.y = y + (low ? BH * 1.25 : BH * -.2) * mid - dy * 22 * d + (calm ? 0 : Math.sin(now * 6.283 / (4 + S0 * 2) + b.k * 1.7) * 6); g.s = far ? .8 : 1; g.z = far ? -50 : 10; g.o = 1 - step01(0, low ? .8 : .45, mid); g.rz = b.tilt * .75 + (calm ? 0 : Math.sin(now * .5 + b.k) * 2);
    }
    if (peek) { const a = Math.atan2(g.y - (T + B) / 2, g.x - W / 2); g.x += Math.cos(a) * W * .62; g.y += Math.sin(a) * H * .62; g.o = 0; return g; }
    const rx = b.p.x - px, ry = b.p.y - py, r = Math.hypot(rx, ry), R = BW * 1.25; if (!laid && hover !== b && r < R && r > 1) { const f = (1 - r / R) * BW * .35; g.x += rx / r * f; g.y += ry / r * f; }
    if (hover === b) { g.z = 70; g.s *= 1.07; g.rz *= .45; g.open = .06; g.y -= 8; g.rx = clamp((py - b.p.y) / BH, -.6, .6) * -26; g.ry = clamp((px - b.p.x) / BW, -.6, .6) * 26; }
    return g;
  };
  const paint = b => {
    const p = b.p, el = b.el, z = p.z; el.style.transform = `translate3d(${(p.x - BW / 2).toFixed(2)}px,${(p.y - BH / 2).toFixed(2)}px,${z.toFixed(1)}px) rotateZ(${p.rz.toFixed(2)}deg) rotateX(${p.rx.toFixed(2)}deg) rotateY(${p.ry.toFixed(2)}deg) scale(${Math.max(.01, p.s).toFixed(4)})`;
    el.style.opacity = clamp(p.o, 0, 1).toFixed(3); el.style.zIndex = Math.round(z * 10) + (b === held?.b ? 3000 : b.id === peek ? 2500 : b.gone ? 2000 : W < 768 && !laid ? 900 - Math.round((b.near || 0) * 100) : b.k % 2 ? 20 - b.k : 50 - b.k); el.classList.toggle('front1', W < 768 && !laid && !peek && b.near < .5); el.classList.toggle('ajar', p.open > .012); el.style.setProperty('--open', Math.max(0, p.open).toFixed(4));
    el.style.pointerEvents = p.o < .5 || b.gone || (peek && peek !== b.id) ? 'none' : 'auto';
  };
  const still = () => { if (!on || !path.length) return; now = 1e6; books.forEach(b => { if (!b.on && b.id !== peek) { b.el.remove(); books.delete(b.id); return; } Object.assign(b.p, goal(b)); paint(b); }); };
  const loop = ms => {
    if (!on) { running = false; books.forEach(b => b.el.remove()); books.clear(); return; } requestAnimationFrame(loop);
    if (document.hidden || scrollY > H || !path.length) { last = ms; return; } const gap = last ? ms - last : 16; last = ms; const dt = Math.min(.033, gap / 1000); now += dt;
    if (!spin && !held && !peek && !laid) phase += .035 * dt; phase += phaseV; phaseV *= Math.pow(.93, dt * 60); if (!matchMedia('(hover:hover)').matches) { mx = .5 + Math.sin(now * .5) * .24; my = .5 + Math.cos(now * .37) * .16; }
    fx += (mx - .5 - fx) * Math.min(1, dt * 2.5); fy += (my - .5 - fy) * Math.min(1, dt * 2.5);
    if (!swipe) deckAt += (deckTo - deckAt) * Math.min(1, dt * 9);
    if (now - beat > 2.6) { beat = now; flip(); }
    books.forEach(b => {
      if (now < b.born) { paint(b); return; } const p = b.p, v = b.v;
      if (b.gone) { const k = Math.min(1, (now - b.gone.t) / .9), e = k * k * (3 - 2 * k), g = b.gone, q = 1 - e; p.x = q * q * g.x + 2 * q * e * g.cx + e * e * g.tx; p.y = q * q * g.y + 2 * q * e * g.cy + e * e * g.ty; p.s = lerp(g.s, .08, e); p.rz = lerp(0, 330, e); p.open = lerp(g.open, 0, Math.min(1, k * 4)); p.ry = 0; p.o = k > .92 ? (1 - k) / .08 : 1; paint(b); if (k === 1) { b.el.remove(); books.delete(b.id); bump(); } return; }
      const g = goal(b); if (b.fresh) { b.fresh = false; const side = b.k % 2 ? -1 : 1; if (W < 768) { p.x = W / 2 + side * W * .6; p.y = deckY + 20; } else { p.x = g.x + (g.x < W / 2 ? -1 : 1) * BW * 1.3; p.y = g.y + 24; } p.s = .8; }
      if (held?.b === b) { p.x = held.x; p.y = held.y; g.z = 110; g.s = 1.1; g.rz = b.tilt + clamp(held.vx * 2.2, -50, 50); g.ry = clamp(held.vx * 3, -60, 60); g.rx = clamp(-held.vy * 3, -50, 50); g.o = 1; held.vx *= .9; held.vy *= .9; }
      const h = dt / 4; for (let i = 0; i < 4; i++) for (const k of KEYS) { if (held?.b === b && (k === 'x' || k === 'y')) continue; const [st, c] = K[k]; v[k] += (-st * (p[k] - g[k]) - c * v[k]) * h; p[k] += v[k] * h; }
      paint(b); if (!b.on && b.id !== peek && now >= (b.off || 0) && p.o < .03) { b.el.remove(); books.delete(b.id); }
    });
  };
  const kick = () => books.forEach(b => { b.v.rz += (Math.random() - .5) * 500; b.v.z += 260 + Math.random() * 300; });
  let shown = 0;
  /** The small passport in the headline turns to the next ticket. */
  const flip = () => { const e = $('.say .turn'), L = ring(); if (!e || !L.length || calm) return; shown = (shown + 1) % L.length; const s = e.querySelector('span'), t = spot(L[shown]); if (s.innerHTML === t) return; s.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(-60%)', opacity: 0 }], { duration: 160, easing: 'ease-in' }).onfinish = () => { s.innerHTML = t; s.animate([{ transform: 'translateY(60%)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'ease-out' }); }; };
  const bump = () => { if (!calm) $('#paidpill')?.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.16)', offset: .35 }, { transform: 'scale(1)' }], { duration: 480, easing: 'ease-out' }); };
  // ---------- the open passport and its panel ----------
  let wrote = '', shelf0 = '';
  const paper = () => {
    const paid = S.rows.filter(r => r.paid).length, c = $('#paidpill b'); if (c.textContent !== String(paid)) c.textContent = paid; 
    const r = peek && S.rows.find(x => rid(x) === peek), e = $('#peek'); document.body.classList.toggle('focus', !!r); e.hidden = !r; if (!r) { wrote = ''; return; }
    const d = r.date ? age(r.date) : 0, h = `<p class="mute">${r.tab === OWN && memo(r) ? OWN + ' · ' : ''}${esc(who4(r))} · <span class="ltr">${esc(r.date)}</span></p><h2><bdi>${esc(bare(r))}</bdi></h2>${r.tab !== OWN && memo(r) ? `<p><span class="memo">${esc(memo(r))}</span></p>` : ''}<p>${isTicket(r) ? (r.route || '').toUpperCase().split(/\s+/).map(c => esc(CITY[c] || c)).join(' ← ') : esc(r.route)}</p><dl><div><dt>المبلغ</dt><dd>${n(r.total)}</dd></div><div><dt>${r.paid ? 'الحالة' : 'صارلها'}</dt><dd class="${r.paid ? 'good' : late(r) ? 'bad' : ''}">${r.paid ? 'مدفوعة' : count(d, 'يوم', 'يومين', 'أيام', 'يوم').replace(/^0 يوم|^0 أيام/, 'اليوم')}</dd></div>${r.no ? `<div><dt>رقم التذكرة</dt><dd class="ltr no">${esc(r.no)}</dd></div>` : ''}</dl><div class="acts"><button class="${r.paid ? '' : 'go'}" data-a="paybook">${r.paid ? 'رجّعها ما دفع' : 'دفع هاي التذكرة'}</button><button data-a="morebook">انقلها أو اكتب ملاحظة</button></div>`;
    if (h !== wrote) { e.querySelector('.in').innerHTML = wrote = h; e.classList.remove('play'); void e.offsetWidth; e.classList.add('play'); }
  };
  /** The touch that opens a ticket must not also press the button that appears under the same finger. */
  let opened = -1e4; addEventListener('click', e => { if (performance.now() - opened < 450 && e.detail) { e.stopPropagation(); e.preventDefault(); } }, true);
  const openBook = r => { if (scrollY > 40) scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' }); peek = rid(r); focusAt = now; hover = null; tipOff(); $('#hits').hidden = $('#shelf').hidden = true; if (find) { find = $('#find').value = ''; animate = false; draw(); } else sync(true); };
  const shut = quiet => { if (!peek) return; peek = null; document.body.classList.remove('focus'); $('#peek').hidden = true; wrote = ''; if (!quiet) sync(true); };
  const next = k => { const L = ring(), i = L.findIndex(r => rid(r) === peek); if (L.length) openBook(L[(i + k + L.length) % L.length]); };
  /** Paid: the passport closes and flies into the counter. */
  const payBook = () => {
    const r = S.rows.find(x => rid(x) === peek), b = books.get(peek); if (!r) return; const was = r.paid;
    if (!was) { justPaid.unshift(rid(r)); if (b && !calm) { const o = box.getBoundingClientRect(), q = $('#paidpill').getBoundingClientRect(), tx = q.left + q.width / 2 - o.left, ty = q.top + q.height / 2 - o.top; b.gone = { t: now, x: b.p.x, y: b.p.y, s: b.p.s, open: b.p.open, tx, ty, cx: (b.p.x + tx) / 2, cy: Math.min(b.p.y, ty) - 60 }; b.on = false; Film.go(); } }
    peek = null; document.body.classList.remove('focus'); animate = true; pay(r); if (calm) bump();
  };
  const tip = $('#tip'), tipOff = () => { tip.hidden = true; };
  const relist = () => {
    const Q = find.trim(), L = hits().slice(0, 6), e = $('#hits'); e.hidden = !Q; if (!Q) return; const mark = s => { const i = plain(s).indexOf(plain(Q)); return i < 0 || plain(s).length !== s.length ? esc(s) : esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + Q.length)) + '</mark>' + esc(s.slice(i + Q.length)); };
    e.innerHTML = L.map((r, i) => `<button data-hit="${esc(rid(r))}" ${i ? '' : 'class="sel"'}>${mini(r)}<span><b><bdi>${mark(bare(r))}</bdi></b><small>${mark(who4(r))}${r.no ? ` · <span class="ltr">${mark(r.no)}</span>` : ''}</small></span><strong class="${r.paid ? 'good' : 'bad'}">${n(r.total)}</strong></button>`).join('') || `<p>ماكو تذكرة تطابق «${esc(Q)}»</p>`;
  };
  const shelfList = () => { const P = S.rows.filter(r => r.paid).sort((a, b) => (justPaid.includes(rid(b)) - justPaid.includes(rid(a))) || b.date.localeCompare(a.date)).slice(0, 12); $('#shelf').innerHTML = P.length ? `<p>آخر اللي دفعوا</p><div>${P.map(r => `<button data-hit="${esc(rid(r))}" aria-label="${esc(r.name)}">${mini(r)}<small><bdi>${esc((r.name || '').split(' ')[0])}</bdi></small><b>${n(r.total)}</b></button>`).join('')}</div>` : '<p>ماكو أحد دافع بعد.</p>'; };
  const start = () => {
    box = $('#orbit'); const sky = $('#sky');
    new ResizeObserver(() => { if (on) layout(); }).observe(sky);
    sky.addEventListener('pointerdown', e => {
      if (!on || e.button) return; const el = e.target.closest('.book'), o = box.getBoundingClientRect();
      if (el) { const b = books.get(el.dataset.book); if (!b) return; if (peek) return; if (W < 768 && !laid) { swipe = { id: e.pointerId, b, x: e.clientX, y: e.clientY, lx: e.clientX, v: 0, from: deckAt, far: 0 }; el.setPointerCapture(e.pointerId); return; } held = { b, id: e.pointerId, x: b.p.x, y: b.p.y, ox: b.p.x - (e.clientX - o.left), oy: b.p.y - (e.clientY - o.top), sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, vx: 0, vy: 0, far: 0 }; el.setPointerCapture(e.pointerId); tipOff(); e.preventDefault(); el.focus({ preventScroll: true }); return; }
      if (e.target.closest('button,a,input,#peek .in,#hits,#shelf')) return; $('#hits').hidden = $('#shelf').hidden = true;
      if (peek) { shut(); return; } spin = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    addEventListener('pointermove', e => {
      if (!on) return; const o = box.getBoundingClientRect(); if (e.pointerType === 'mouse') { mx = e.clientX / innerWidth; my = clamp((e.clientY - o.top) / H, 0, 1); px = e.clientX - o.left; py = e.clientY - o.top; }
      if (swipe?.id === e.pointerId) { const n = ring().length; swipe.v = lerp(swipe.v, e.clientX - swipe.lx, .5); swipe.lx = e.clientX; swipe.far = Math.max(swipe.far, Math.hypot(e.clientX - swipe.x, e.clientY - swipe.y)); deckAt = swipe.from + (e.clientX - swipe.x) / (BW * .72); if (n < 5) deckAt = clamp(deckAt, -.35, n - .65); if (calm) still(); return; }
      if (held?.id === e.pointerId) { const dx = e.clientX - held.lx, dy = e.clientY - held.ly; held.lx = e.clientX; held.ly = e.clientY; held.vx = lerp(held.vx, dx, .45); held.vy = lerp(held.vy, dy, .45); held.far = Math.max(held.far, Math.hypot(e.clientX - held.sx, e.clientY - held.sy)); held.x = e.clientX - o.left + held.ox; held.y = e.clientY - o.top + held.oy; return; }
      if (spin?.id === e.pointerId) { const dx = e.clientX - spin.x, dy = e.clientY - spin.y; spin.x = e.clientX; spin.y = e.clientY; const s = (px - W / 2 || 1), k = e.pointerType === 'mouse' ? ((spin.y - o.top > (T + B) / 2 ? -dx : dx) + (s > 0 ? dy : -dy)) : -dx; phaseV = lerp(phaseV, k * .0016, .5); return; }
      if (e.pointerType !== 'mouse') return; const el = e.target.closest?.('.book'), b = el && !peek ? books.get(el.dataset.book) : null; hover = b || null; tip.hidden = !b;
      if (b && W >= 768) { tip.innerHTML = `<bdi>${esc(bare(b.r))}</bdi> · ${esc(who4(b.r))}`; tip.style.transform = `translate(${clamp(e.clientX, 110, innerWidth - 110)}px,${e.clientY + 26}px) translateX(-50%)`; }
    }, { passive: true });
    const up = e => {
      if (swipe?.id === e.pointerId) {
        const s = swipe, n = ring().length; swipe = null; if (s.far > 20) Sound.swoosh(); deckTo = Math.round(deckAt + clamp(s.v * .07, -1.4, 1.4)); if (n < 5) deckTo = clamp(deckTo, 0, n - 1);
        if (e.type === 'pointerup' && s.far < 7) { if ((s.b.near || 0) < .5) { opened = performance.now(); return openBook(s.b.r); } let k = s.b.k - deckAt; if (n > 4) { k = ((k % n) + n) % n; if (k > n / 2) k -= n; } deckTo = Math.round(deckAt + k); } if (calm) { deckAt = deckTo; still(); } return;
      }
      if (spin?.id === e.pointerId) spin = null; if (held?.id !== e.pointerId) return; const h = held; held = null;
      if (e.type === 'pointerup' && h.far < 6) { opened = performance.now(); openBook(h.b.r); return; } Sound.swoosh();
      h.b.v.x = clamp(h.vx * 60, -4200, 4200); h.b.v.y = clamp(h.vy * 60, -4200, 4200); if (Math.hypot(h.vx, h.vy) > 9 && throws < 3 && $('#toast').hidden) toast(['رمية حلوة', 'ترجع ترجع', 'رميتها، بس الدين بعده'][throws++]);
    };
    for (const k of ['pointerup', 'pointercancel']) addEventListener(k, up); document.addEventListener('mouseleave', () => { px = py = -1e4; hover = null; tipOff(); });
    addEventListener('wheel', e => { if (on && !peek && scrollY < H) phaseV = clamp(phaseV + e.deltaY * .00009, -.09, .09); }, { passive: true });
    const inp = $('#find'); inp.addEventListener('input', () => { find = inp.value; if (peek) shut(true); relist(); sync(true); }); inp.addEventListener('focus', () => { $('#shelf').hidden = true; relist(); });
    inp.addEventListener('keydown', e => { const L = [...document.querySelectorAll('#hits button')], i = L.findIndex(b => b.classList.contains('sel')); if (/Arrow(Up|Down)/.test(e.key) && L.length) { e.preventDefault(); L[i]?.classList.remove('sel'); L[(i + (e.key === 'ArrowDown' ? 1 : -1) + L.length) % L.length].classList.add('sel'); } if (e.key === 'Enter' && L[i]) { e.preventDefault(); inp.blur(); L[i].click(); } if (e.key === 'Escape') { e.stopPropagation(); inp.value = find = ''; $('#hits').hidden = true; inp.blur(); sync(true); } });
    document.addEventListener('keydown', e => { if (!on || $('#dlg').open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return; const el = e.target.closest?.('.book'); if (el && !peek && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openBook(books.get(el.dataset.book).r); } else if (e.key === '/' || e.code === 'Slash') { e.preventDefault(); inp.focus(); } else if (peek && e.key === 'Escape') shut(); else if (peek && e.key === 'ArrowLeft') next(1); else if (peek && e.key === 'ArrowRight') next(-1); });
  };
  return { start, sync, shut, next, payBook, openBook, layout, lay() { laid = !laid; document.body.classList.toggle('laid', laid); $('#shelf').hidden = $('#hits').hidden = true; animate = true; draw(); kick(); }, mix() { tilts = tilts.map(() => (Math.random() - .5) * 40); books.forEach((b, i) => { b.tilt = (Math.random() - .5) * 40; b.v.x += (Math.random() - .5) * 2600; b.v.y += (Math.random() - .5) * 2200; b.v.rz += (Math.random() - .5) * 900; }); phase += Math.random() * TAU; toast('انخلطت'); if (calm) still(); }, shelf() { const e = $('#shelf'); $('#hits').hidden = true; e.hidden = !e.hidden; if (!e.hidden) shelfList(); }, pick() { deckAt = deckTo = 0; find = ''; $('#find').value = ''; if (peek) shut(true); animate = true; draw(); if (scrollY > H * .5) setTimeout(() => scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' }), 550); } };
})();
const inbox = () => {
  const G = groups(), i = Math.max(0, G.findIndex(g => g.k === cur)), g = G[i]; cur = g?.k;
  const extra = `<label class="drop"><b>أضف تذكرة PDF</b><br><span class="small mute">للتذكرة اللي ما وصلت بالإيميل</span><input type="file" id="tpdf" accept="application/pdf" multiple></label>${msg ? `<p class="warn">${esc(msg)}</p>` : ''}`;
  if (!g) return ['<h1>خلصت كلها</h1>', `<div class="stackv" style="max-width:640px"><p class="okbox">${reading ? esc(reading) : 'أي تذكرة توصل بالإيميل تطلع هنا.'}</p><div class="acts"><button class="go" data-go="review">راجع تذاكر اليوم</button></div>${extra}</div>`, 'low'];
  const t = g.t, one = t[0], fare = sum(t, 'fare'), total = sum(t, 'total'), dup = t.map(p => inSheet(p.no)).filter(Boolean), swap = t.some(p => p.swap), missing = t.some(p => !p.total);
  return [`<div class="top" style="align-items:center"><h1>${t.length > 1 ? 'حجز جديد' : 'تذكرة جديدة'}</h1><div class="pager"><button data-a="prev" aria-label="السابقة" ${i ? '' : 'disabled'}>${PREV}</button><span>${i + 1} من ${G.length}</span><button data-a="next" aria-label="التالية" ${i < G.length - 1 ? '' : 'disabled'}>${NEXT}</button></div></div>`,
  `<div class="two"><div class="stackv"><div class="pass ${tierOf(total / t.length).css}"><div class="l"><div class="strip"><span>حجز <b class="ltr">${esc(one.pnr || '—')}</b></span><span class="ltr">${esc(one.date)}</span></div><div class="brow">${CloverTierIcon(tierOf(total / t.length))}<span>${BRAND}<span class="br-t">${tierOf(total / t.length).leaf}</span></span></div>${flight(one.route)}<div class="ppl">${t.map(p => `<div><span><b><bdi>${esc(p.name || 'بدون اسم')}</bdi></b>${p.kind ? ` <span class="small mute">${esc(p.kind)}</span>` : ''}<br><span class="small mute ltr">${esc(p.no)}</span></span><span style="text-align:end">${p.total ? n(p.total) : '<span class="bad">بدون سعر</span>'}<br><button class="txt small" data-edit="${esc(p.f)}" style="min-height:0;padding:0">عدّل</button></span></div>`).join('')}</div></div>
<div class="r"><div class="p"><span class="lb">السعر على الزبون</span><b>${n(total)}</b></div><div><span class="lb">${myShare()}</span><b>${n(fare * S.terms.mine)}</b></div>${barcode(one.no)}</div></div>
${dup.length ? `<p class="warn">مسجلة أصلاً عند <b>${esc(cname(dup[0].cid))}</b> بتاريخ ${dup[0].date}.</p>` : ''}${swap ? `<p class="warn">هذي تذكرة تبديل. ${missing ? 'ما بيها مبلغ: اكتبه، أو دوس «مو إلنا» إذا ما تنحسب.' : 'المبلغ هو الفرق المكتوب بالتذكرة، تأكد منه قبل ما تحفظ.'}</p>` : missing ? '<p class="warn">السعر ما انقرأ، اكتبه من «عدّل».</p>' : ''}
<div><h2>${t.length > 1 ? `لمن هذا الحجز؟ <span class="mute" style="font-size:18px">${tickets(t.length)}</span>` : 'لمن هاي التذكرة؟'}</h2><div class="big">${savable().map((c, i) => `<button data-save="${esc(c.id)}" style="--k:${tone(c.id)}">${av(c)}<span>${esc(c.name)}</span>${i < 9 ? `<kbd>${i + 1}</kbd>` : ''}</button>`).join('')}</div></div>
<div class="acts"><button data-a="skip">مو إلنا</button>${t.length > 1 ? '<button data-a="split">افصل المسافرين</button>' : ''}</div></div>
<div class="stackv"><div class="queue side"><h3>بالانتظار</h3>${G.map(x => `<button data-in="${esc(x.k)}" ${x.k === g.k ? 'aria-current="true"' : ''}><b><bdi>${esc(x.t[0].name || 'بدون اسم')}</bdi></b>${x.t.length > 1 ? ` <span class="small">+${x.t.length - 1}</span>` : ''}<br><span class="small mute">${path(x.t[0].route)} · <span class="when">${x.t[0].date.slice(5)}</span></span></button>`).join('')}</div>${extra}</div></div>`, 'low pull'];
};

const tkRow = r => `<div class="tk"><button class="nm" data-row="${esc(r.tab)}|${r.row}"><b><bdi>${esc(bare(r))}</bdi></b>${memo(r) ? ` <span class="memo">${esc(memo(r))}</span>` : ''}<br><span class="small mute">${isTicket(r) ? path(r.route) : esc(r.route)} · <span class="when">${esc(r.date.slice(5))}</span>${late(r) ? ` · <span class="bad when">صارلها ${weeks(age(r.date))}</span>` : ''}</span></button><b>${n(r.total)}</b><button class="pay ${r.paid ? 'p' : 'u'}" data-pay="${esc(r.tab)}|${r.row}">${r.paid ? 'دفع' : 'ما دفع'}</button></div>`;

const review = () => {
  const d = day ||= S.today, rows = S.rows.filter(r => r.date === d), done = S.reviewed.includes(d), k = pending().length;
  const G = S.clients.map(c => ({ c, r: rows.filter(r => r.cid === c.id) })).filter(x => x.r.length);
  return [`<div class="top" style="align-items:center"><div><h1>${d === S.today ? 'مراجعة اليوم' : 'مراجعة يوم'}</h1><p>${dayName(d)}</p></div><div class="pager"><button data-day="${shift(d, -1)}" aria-label="اليوم اللي قبله">${PREV}</button><button data-day="${shift(d, 1)}" aria-label="اليوم اللي بعده" ${d >= S.today ? 'disabled' : ''}>${NEXT}</button></div></div>`,
  `<dl class="figs f4">${fig('مسجلة', rows.length)}${fig('المجموع', n(sum(rows, 'total')))}${fig(myShare(), n(sum(rows, 'fare') * S.terms.mine))}${fig('تنتظر تسجيلك', k, k ? 'bad' : '')}</dl>
${k ? `<div class="miss warn"><span>${tickets(k)} بعدها ما مسجلة</span><button data-go="inbox">سجّلها</button></div>` : ''}${G.map(x => `<div class="gh">${av(x.c)}<h3>${esc(x.c.name)}</h3><span>${tickets(x.r.length)} · <b>${n(sum(x.r, 'total'))}</b></span></div>${x.r.map(tkRow).join('')}`).join('') || '<p class="mute" style="padding-block:16px">ماكو شي مسجل بهذا التاريخ.</p>'}
${rows.length ? '<p class="small mute" style="margin-top:12px">إذا وحدة بمكان غلط، دوس على اسمها وانقلها.</p>' : ''}<div class="acts" style="margin-top:22px">${done ? '<span class="stamp">تمت المراجعة</span><button class="txt" data-rev="0">الغيها</button>' : `<button class="go" data-rev="1" ${k && d === S.today ? 'disabled' : ''} style="min-height:54px;padding-inline:32px;font-size:18px">راجعت هذا اليوم</button>`}</div>`, 'low'];
};

// ---------- the client page: every ticket is a tile ----------
let tab = null, sub = '*', list = 'due', week = 'all';
const subName = () => sub === '*' ? tab : tab === OWN ? sub.slice(2) : cname(sub);
const mine = () => S.rows.filter(r => r.tab === tab && (sub === '*' || (tab === OWN ? memo(r) === sub.slice(2) : r.cid === sub)) && (week === 'all' || (r.date && weekStart(r.date) === (week === 'this' ? weekStart(S.today) : shift(weekStart(S.today), -7)))));
const seats = rows => {
  const a = [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.row - b.row);
  return a.map((r, i) => `<button class="seat ${r.paid ? 'p' : late(r) ? 'u late' : 'u'}" style="--i:${Math.min(i, 40)}" data-row="${esc(r.tab)}|${r.row}" aria-label="${esc(bare(r))}، ${n(r.total)}، ${r.paid ? 'دفع' : 'ما دفع'}"><b>${Math.round(r.total / 1000)}</b><small>${r.paid ? 'مدفوعة ✓' : 'ألف د.ع'}</small>${CloverTierIcon(tierOf(r.total))}</button>`).join('');
};
const clients = () => {
  if (!tabs().includes(tab)) { tab = tabs()[0]; sub = '*'; }
  if (tab === OWN && sub !== '*' && !people().includes(sub.slice(2))) sub = '*';
  const subs = tab === OWN ? people().map(p => ({ id: 'm:' + p, name: p })) : S.clients.filter(c => c.tab === tab && (c.sub || c.loose)), M = mine(), un = owes(M), paid = M.filter(r => r.paid), old = un.filter(late), Q = q.trim().toLowerCase(), L = (list === 'due' ? un : paid).filter(r => !Q || (r.name + ' ' + r.no + ' ' + r.route).toLowerCase().includes(Q) || (key(Q) && key(r.no) === key(Q))).sort((a, b) => list === 'due' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date));
  return [`<div class="who">${tabs().map(t => `<button data-tab="${esc(t)}" aria-pressed="${t === tab}">${avTab(t)}${esc(t)}</button>`).join('')}</div><h1>${esc(subName())}</h1>`,
  `${subs.length ? `<div class="chips">${[['*', 'الكل'], ...subs.map(c => [c.id, c.loose ? 'غير محدد' : c.name])].map(([k, l]) => `<button data-sub="${esc(k)}" aria-pressed="${k === sub}">${esc(l)}</button>`).join('')}</div>` : ''}
<div class="chips">${[['all', 'كل الأسابيع'], ['this', 'هذا الأسبوع'], ['last', 'الأسبوع الفات']].map(([k, l]) => `<button data-week="${k}" aria-pressed="${k === week}">${l}</button>`).join('')}</div>
${old.length ? `<div class="alarm"><span class="dot"></span><span><b>${tickets(old.length)} عبرت الأسبوعين</b><br><span class="small">مجموعها ${n(sum(old, 'total'))}</span></span><button data-pdf="late">نزّلها PDF</button></div>` : ''}
<div class="cabin">${seats(M)}</div>
<p class="key small mute mid"><span><i class="red"></i>عبرت أسبوعين</span><span>ورق البرسيم = درجة التذكرة</span></p>
<div class="split"><button data-list="due" aria-pressed="${list === 'due'}" class="d"><span>ما دفعوا</span><b>${n(sum(un, 'total'))}</b><small>${un.length ? tickets(un.length) : 'ماكو'}</small></button><button data-list="paid" aria-pressed="${list === 'paid'}" class="p"><span>دفعوا</span><b>${n(sum(paid, 'total'))}</b><small>${paid.length ? tickets(paid.length) : 'ماكو'}</small></button></div>
<div class="acts" style="margin-block:14px 6px"><button data-pdf="all" ${M.length ? '' : 'disabled'}>كشف حساب PDF</button><button class="go" data-pdf="${list}" ${(list === 'due' ? un : paid).length ? '' : 'disabled'}>${list === 'due' ? 'نزّل PDF ما دفعوا' : 'نزّل PDF دفعوا'}</button>${list === 'due' && un.length ? '<button data-a="allpaid">دفعوا كلهم</button>' : ''}<button data-a="amount">أضف غرامة أو دين</button></div>
<input id="q" type="search" aria-label="بحث" placeholder="${tab === OWN ? 'ابحث باسم المسافر أو الشخص أو رقم التذكرة' : 'ابحث باسم المسافر أو رقم التذكرة'}" value="${esc(q)}" style="margin-block:6px 4px">${L.map(tkRow).join('') || `<p class="mute" style="padding-block:14px">${list === 'due' ? 'ماكو أحد ما دافع.' : 'ماكو أحد دافع بعد.'}</p>`}`, 'low'];
};

// ---------- radar: the older the debt, the closer it gets ----------
const lateBy = () => tabs().map(t => ({ t, rows: S.rows.filter(r => r.tab === t && late(r)).sort((a, b) => a.date.localeCompare(b.date)) })).filter(x => x.rows.length).sort((a, b) => sum(b.rows, 'total') - sum(a.rows, 'total'));
const radar = () => {
  const L = lateBy(), all = L.flatMap(x => x.rows), soon = S.rows.filter(r => !r.paid && r.date && age(r.date) >= 7 && age(r.date) < LATE);
  return [`<div class="top" style="align-items:center"><div><h1>المتأخرين</h1><p>${all.length ? 'عبروا أسبوعين وما دافعين' : 'ماكو أحد عابر أسبوعين'}</p></div>${all.length ? flap(all.length) : ''}</div>`,
  `<div class="cols"><div class="scope"><canvas id="radar" role="img" aria-label="رادار التذاكر المتأخرة"></canvas><p class="key small mute mid"><span><i class="red"></i>عبرت أسبوعين</span><span><i></i>عبرت أسبوع: ${soon.length}</span></p></div>
<div>${L.map(x => `<div class="gh">${avTab(x.t)}<h3>${esc(x.t)}</h3><span>${tickets(x.rows.length)} · <b>${n(sum(x.rows, 'total'))}</b></span></div><div class="acts" style="margin-block:12px 4px"><button class="go" data-pdf="late" data-of="${esc(x.t)}">نزّل PDF</button>${x.t === OWN ? '' : `<button data-copy="${esc(x.t)}">انسخ رسالة</button>`}<button data-tab="${esc(x.t)}">${x.t === OWN ? 'افتحها' : 'افتح تذاكره'}</button></div>${x.rows.slice(0, 5).map(tkRow).join('')}${x.rows.length > 5 ? `<p class="small mute" style="padding-top:8px">و${tickets(x.rows.length - 5)} غيرها، كلها بالـPDF.</p>` : ''}`).join('') || '<p class="okbox">الرادار نظيف، ماكو أحد متأخر.</p>'}</div></div>`, 'low'];
};
let blips = [];
const scope = () => {
  const c = $('#radar'); if (!c || c.clientWidth < 80) return; const w = c.clientWidth, s = Math.min(2, devicePixelRatio || 1), g = c.getContext('2d'); c.width = w * s; c.height = w * s;
  const T = tabs(), R = w / 2 - 16, m = w / 2, TAU = Math.PI * 2, far = a => a < LATE ? 1 - (a - 7) / 7 * .34 : Math.max(.13, .61 - (a - LATE) / 21 * .5);
  blips = S.rows.filter(r => !r.paid && r.date && age(r.date) >= 7).map(r => { const i = T.indexOf(r.tab), h = ((r.row * 61.8) % 100) / 100, a = (i + .1 + h * .8) / T.length * TAU - Math.PI / 2, d = R * far(age(r.date)); return { r, a, x: m + Math.cos(a) * d, y: m + Math.sin(a) * d, hot: late(r) }; });
  const ink = i => { const v = getComputedStyle(document.documentElement).getPropertyValue('--n' + i).trim().split(/\s+/).join(','); return a => `rgba(${v},${a})`; }; let N0, N1, N3, tone = '';
  const paint = t => {
    if (!c.isConnected) return; if (tone !== document.documentElement.dataset.sky) { tone = document.documentElement.dataset.sky; [N0, N1, N3] = [0, 1, 3].map(ink); } const sw = calm ? -1 : t / 1000 * 1.15 % TAU; g.setTransform(s, 0, 0, s, 0, 0); g.clearRect(0, 0, w, w);
    const bg = g.createRadialGradient(m, m, 0, m, m, R); bg.addColorStop(0, '#3d0713'); bg.addColorStop(.6, N1(1)); bg.addColorStop(.62, N3(1)); bg.addColorStop(1, N0(1)); g.fillStyle = bg; g.beginPath(); g.arc(m, m, R, 0, 7); g.fill();
    if (g.createConicGradient && !calm) { const k = g.createConicGradient(sw, m, m); k.addColorStop(0, '#ffffff00'); k.addColorStop(.7, '#ffffff00'); k.addColorStop(.999, '#ffffff4a'); k.addColorStop(1, '#ffffff00'); g.fillStyle = k; g.beginPath(); g.arc(m, m, R, 0, 7); g.fill(); }
    [1, .81, .61, .44, .28].forEach((k, i) => { g.strokeStyle = i === 2 ? '#c8102e' : '#ffffff24'; g.lineWidth = i === 2 ? 1.8 : 1; g.beginPath(); g.arc(m, m, R * k, 0, 7); g.stroke(); });
    g.lineWidth = 1; g.strokeStyle = '#ffffff24'; T.forEach((_, i) => { const a = i / T.length * TAU - Math.PI / 2; g.beginPath(); g.moveTo(m, m); g.lineTo(m + Math.cos(a) * R, m + Math.sin(a) * R); g.stroke(); });
    for (let i = 0; i < 72; i++) { const a = i / 72 * TAU, q = i % 6 ? 5 : 11; g.strokeStyle = '#ffffff40'; g.beginPath(); g.moveTo(m + Math.cos(a) * R, m + Math.sin(a) * R); g.lineTo(m + Math.cos(a) * (R + q), m + Math.sin(a) * (R + q)); g.stroke(); }
    if (!calm) { g.strokeStyle = '#ffffff'; g.lineWidth = 2; g.beginPath(); g.moveTo(m, m); g.lineTo(m + Math.cos(sw) * R, m + Math.sin(sw) * R); g.stroke(); }
    blips.forEach(b => { const since = calm ? 9 : ((sw - b.a) % TAU + TAU * 2) % TAU / 1.15, f = calm ? 1 : .5 + .5 * Math.exp(-since * .8), k = (b.hot ? .9 : .66) * (1 + .5 * Math.exp(-since * 7)); if (b.hot && since < 1) { g.strokeStyle = `rgba(200,16,46,${1 - since})`; g.lineWidth = 1.6; g.beginPath(); g.arc(b.x, b.y, 8 + since * 22, 0, 7); g.stroke(); } g.save(); g.globalAlpha = f; g.fillStyle = b.hot ? '#e8193c' : '#ffffff'; g.beginPath(); g.arc(b.x, b.y, 7.5 * k, 0, 7); g.fill(); g.restore(); });
    g.font = '500 16px UI,Tahoma,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.direction = 'rtl'; T.forEach((l, i) => { const a = (i + .5) / T.length * TAU - Math.PI / 2, x = m + Math.cos(a) * R * .82, y = m + Math.sin(a) * R * .82; g.lineWidth = 6; g.strokeStyle = N0(.88); g.strokeText(l, x, y); g.fillStyle = '#fff'; g.fillText(l, x, y); });
    if (!calm) requestAnimationFrame(paint);
  };
  paint(performance.now());
};

const statement = () => {
  const mail = S.statements?.[0], up = `<div class="stackv">${mail ? `<button class="go" data-stmt="${esc(mail.f)}">طابق الكشف اللي وصل بالإيميل ${esc(mail.at.slice(5))}</button>` : ''}<label class="drop"><b>اختار كشف الشركة PDF</b><br><span class="small mute">ينقرأ داخل جهازك وينقارن ويا الشيت</span><input type="file" id="spdf" accept="application/pdf"></label>${msg ? `<p class="warn">${esc(msg)}</p>` : ''}</div>`;
  if (!stmt) return ['<h1>كشف الشركة</h1><p>يطلعلك الناقص عندك والعمولة اللي ما انخصمت.</p>', `<div style="max-width:640px">${up}</div>`, 'low'];
  const tk = S.rows.filter(r => key(r.no)), from = tk.map(r => r.date).filter(Boolean).sort()[0] || '', items = stmt.items.filter(i => !i.date || i.date >= from), old = stmt.items.length - items.length;
  const by = new Map(tk.map(r => [key(r.no), r])), wait = new Set(pending().map(p => key(p.no))), miss = [], no = [], dif = []; let ok = 0;
  for (const i of items) { const r = by.get(key(i.no)); if (!r) { miss.push(i); continue; } const want = r.fare * S.terms.rate, got = r.total - i.amount, gap = want - got; if (Math.abs(gap) <= 1000) ok++; else if (r.fare && got < want * .25) no.push([r, gap]); else dif.push([r, i, gap]); }
  const h = !items.length ? 'هذا الكشف أقدم من الشيت' : miss.length ? tickets(miss.length) + ' ما مسجلة عندك' : 'كل تذاكر الكشف مسجلة';
  return [`<h1>${h}</h1><p>${stmt.period ? `من <span class="ltr">${esc(stmt.period[0])}</span> إلى <span class="ltr">${esc(stmt.period[1])}</span>` : 'كشف الشركة'}${items.length ? ' · ' + tickets(items.length) : ''}${old ? ` · ${old} أقدم من الشيت وما انحسبت` : ''}</p>`,
  `<dl class="figs f4">${fig('مطابقة', ok, 'good')}${fig('عمولة ما انخصمت', n(no.reduce((a, x) => a + x[1], 0)), no.length ? 'bad' : '')}${fig('رصيد الكشف', `<span class="ltr">${n(stmt.balance)}</span>`)}${fig('المطلوب منك كلياً', n(S.terms.capital + stmt.balance))}</dl>
<div class="cols"><div>${miss.length ? `<h2>بالكشف وما مسجلة</h2>${miss.map(i => `<div class="miss"><span><b><bdi>${esc(i.name)}</bdi></b> <span class="small mute">${esc(i.date.slice(5))}</span><br><span class="small mute ltr">${esc(i.no)}</span></span><span>${n(i.amount)}</span>${wait.has(key(i.no)) ? '<span class="small mute">بانتظار التسجيل</span>' : `<button data-miss="${key(i.no)}">أضفها</button>`}</div>`).join('')}` : items.length ? '<p class="okbox">ماكو تذاكر ناقصة.</p>' : '<p class="mute">أول تاريخ بالشيت بعد نهاية الكشف، فماكو شي ينقارن.</p>'}
${no.length ? `<h2 style="margin-top:28px">الشركة ما خصمت عمولتها</h2>${no.map(([r, g]) => `<div class="miss"><span><b><bdi>${esc(bare(r))}</bdi></b> · ${esc(cname(r.cid))}<br><span class="small mute ltr">${esc(r.no)}</span></span><span class="bad">تطلبهم ${n(g)}</span></div>`).join('')}` : ''}
${dif.length ? `<h2 style="margin-top:28px">فرق بالمبلغ</h2>${dif.map(([r, i, g]) => `<div class="miss"><span><b><bdi>${esc(bare(r))}</bdi></b> · ${esc(cname(r.cid))}<br><span class="small mute">بالشيت ${n(r.total)}، بالكشف ${n(i.amount)}</span></span><span class="ltr">${n(g)}</span></div>`).join('')}` : ''}</div>${up}</div>`, 'low'];
};

const setup = () => ['<h1>اربط الشيت</h1>', `<div class="stackv" style="max-width:560px"><p>شارك الشيت كمحرّر ويا <b class="ltr">${esc(S.email)}</b>، وبعدها الصق رابطه هنا.</p><label class="fl">رابط الشيت<input id="link" dir="ltr" placeholder="docs.google.com/spreadsheets/d/..."></label><button class="go" data-a="link">اربط</button></div>`, 'low'];

const V = { home: ['الرئيسية', home], inbox: ['التذاكر', inbox], clients: ['الزبائن', clients], radar: ['المتأخرين', radar], review: ['المراجعة', review], statement: ['الكشف', statement] };
const TABS = ['home', 'inbox', 'clients', 'radar', 'review'];
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
let shown = '', body0 = '', entering = true, quiet = 0, dealt = null, later;
const seen = new Map();
/** Numbers roll from what they were to what they are now. */
const roll = (box, fresh) => {
  if (calm) return;
  [...box.querySelectorAll('dd,.debt button b+b,.pass .r b,.split b')].forEach((el, i) => {
    const text = el.textContent.trim(); if (!/^[\d,]+$/.test(text)) return;
    const k = view + box.id + i, to = +text.replace(/,/g, ''), from = fresh ? 0 : seen.get(k) ?? to; seen.set(k, to); if (from === to) return;
    const t0 = performance.now(), step = t => { if (!el.isConnected) return; const p = Math.min(1, (t - t0) / 1000); el.textContent = p < 1 ? n(from + (to - from) * (1 - Math.pow(2, -9 * p))) : text; if (p < 1) requestAnimationFrame(step); };
    el.textContent = n(from); requestAnimationFrame(step);
  });
};
const drawNav = k => {
  const nav = $('#nav'); if (S.setup) { nav.innerHTML = ''; return; }
  if (!nav.children.length) nav.innerHTML = TABS.map(v => `<button data-go="${v}">${ICON[v]}${V[v][0]}</button>`).join('') + '<span class="ind"></span>';
  let on; nav.querySelectorAll('button').forEach(b => { if (b.dataset.go === view) { b.setAttribute('aria-current', 'page'); on = b; } else b.removeAttribute('aria-current'); });
  for (const [v, m] of [['inbox', k], ['radar', S.rows.filter(late).length]]) { const b = nav.querySelector(`[data-go=${v}]`); let i = b.querySelector('i'); if (!m) { i?.remove(); continue; } if (!i) b.append(i = document.createElement('i')); if (i.textContent !== String(m)) { i.textContent = m; if (!calm) i.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.5)', offset: .3 }, { transform: 'scale(1)' }], { duration: 420, easing: 'ease-out' }); } }
  const d = nav.querySelector('.ind'); d.hidden = !on; if (!on) return; const low = innerWidth <= 920, w = low ? on.offsetWidth * .5 : on.offsetWidth; d.style.width = w + 'px'; d.style.transform = `translateX(${on.offsetLeft + (on.offsetWidth - w) / 2}px)`;
};
let stamped = false, radarOf = '';
/** Fresh ink spreads for a moment, then dries to a rough edge. */
const bleed = () => { if (calm) return; const b = $('#bleed'), e = $('#edge'), t0 = performance.now() + 260; const step = t => { const k = Math.max(0, Math.min(1, (t - t0) / 900)), w = Math.sin(Math.PI * Math.pow(k, .55)); b.setAttribute('stdDeviation', .5 + 2.6 * w); e.setAttribute('intercept', -1.4 + .9 * w); if (k < 1) requestAnimationFrame(step); }; requestAnimationFrame(step); };
const bars = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); bars.unobserve(e.target); } }));
/** soft = redraw caused by the background: leave the screen alone while the person is typing or a page is arriving. */
const draw = soft => {
  info(); if (!S) return;
  if (soft && /INPUT|SELECT/.test(document.activeElement.tagName) && app.contains(document.activeElement)) return;
  if (soft && performance.now() < quiet) { clearTimeout(later); later = setTimeout(() => draw(true), quiet - performance.now() + 20); return; }
  const k = S.setup ? 0 : pending().length, [top, body, size = ''] = S.setup ? setup() : V[view][1](), at = $('.who')?.scrollLeft, sky = $('#sky'), hero = $('#hero');
  const fresh = entering; entering = false; if (fresh || animate) quiet = performance.now() + (calm ? 0 : 750);
  sky.className = size;
  if (top !== shown) { hero.classList.toggle('play', animate || fresh); if (size === 'home' && !fresh && patchHome(top)) { hero.classList.remove('play', 'swap'); shown = top; } else { hero.classList.toggle('swap', swapping && !fresh); hero.innerHTML = shown = top; if (animate || fresh) rattle(hero); } animate = false; }
  if (body !== body0) { app.classList.toggle('enter', fresh); app.classList.toggle('swap', swapping && !fresh); app.innerHTML = `<div class="w">${body0 = body}</div>`; roll(app, fresh); }
  drawNav(k); swapping = false; glide();
  if (view === 'inbox') { const p = $('.pass'); if (p && dealt !== cur) p.classList.add('deal'); dealt = cur; }
  if (view === 'review' && $('.stamp') && !stamped) { bleed(); if (!fresh) $('.stamp').scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' }); } stamped = view === 'review' && !!$('.stamp');
  if (size === 'home') { const d = $('.debt'); if (d && !d.classList.contains('in')) bars.observe(d); }
  if (view === 'radar' && body !== radarOf) scope(); radarOf = view === 'radar' ? body : '';
  Orbit.sync(view === 'home' && !S.setup); document.body.dataset.view = S.setup ? 'inbox' : view;
  if (at != null && $('.who')) $('.who').scrollLeft = at;
};
const go = v => { if (v !== view) entering = true; animate = v === 'home' && view !== 'home'; view = v; msg = ''; scrollTo(0, 0); draw(); $('.who [aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' }); };
addEventListener('resize', () => { if (S) drawNav(S.setup ? 0 : pending().length); glide(true); const c = $('#radar'); if (c && Math.abs(c.width / Math.min(2, devicePixelRatio || 1) - c.clientWidth) > 2) scope(); });
addEventListener('scroll', () => { const h = $('#hero'); if (calm) return; const y = view === 'home' ? Math.min(scrollY, innerHeight) : 0; h.style.transform = y ? `translateY(${y * .22}px)` : ''; h.style.opacity = y ? Math.max(0, 1 - y / innerHeight * 1.35) : ''; }, { passive: true });

/** The boarding pass shrinks into the client that was tapped. */
const sendPass = (cid, then) => {
  const pass = $('.pass'), tile = document.querySelector(`[data-save="${CSS.escape(cid)}"]`); if (calm || !pass || !tile) return then();
  const a = pass.getBoundingClientRect(), b = tile.querySelector('.av').getBoundingClientRect(), dx = b.left + b.width / 2 - a.left - a.width / 2, dy = b.top + b.height / 2 - a.top - a.height / 2;
  $('.big').inert = true; pass.classList.remove('deal'); pass.style.zIndex = 4; Film.go();
  pass.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${dx * .25}px,${dy * .12 - 24}px) rotate(-4deg) scale(.72)`, opacity: 1, offset: .42 }, { transform: `translate(${dx}px,${dy}px) rotate(5deg) scale(.05)`, opacity: .5 }], { duration: 400, easing: 'cubic-bezier(.5,0,.7,.4)', fill: 'forwards' });
  setTimeout(() => { then(); const t = document.querySelector(`[data-save="${CSS.escape(cid)}"]`); t?.animate([{ transform: 'scale(1)', background: tone(cid) }, { transform: 'scale(1.09)', background: tone(cid), offset: .25 }, { transform: 'scale(1)' }], { duration: 620, easing: 'cubic-bezier(.16,1,.3,1)' }); }, 385);
};

// swipe the pass: right for the next one, left for the one before
let drag = null;
document.addEventListener('pointerdown', e => { const p = e.target.closest('.pass'); if (p && !e.target.closest('button') && e.pointerType !== 'mouse') drag = { p, x: e.clientX, y: e.clientY, id: e.pointerId, dx: 0, on: false }; });
document.addEventListener('pointermove', e => { if (!drag || e.pointerId !== drag.id) return; drag.dx = e.clientX - drag.x; if (!drag.on && Math.abs(drag.dx) > 9 && Math.abs(drag.dx) > Math.abs(e.clientY - drag.y)) { drag.on = true; drag.p.classList.remove('deal'); } if (drag.on) drag.p.style.transform = `translateX(${drag.dx}px) rotate(${drag.dx * .025}deg)`; }, { passive: true });
const drop = e => {
  if (!drag || e.pointerId !== drag.id) return; const { p, dx, on } = drag; drag = null; if (!on) return;
  const b = Math.abs(dx) > 80 && document.querySelector(`[data-a=${dx > 0 ? 'next' : 'prev'}]:not(:disabled)`), from = p.style.transform; p.style.transform = '';
  if (b) p.animate([{ transform: from, opacity: 1 }, { transform: `translateX(${Math.sign(dx) * innerWidth}px) rotate(${Math.sign(dx) * 9}deg)`, opacity: 0 }], { duration: 190, easing: 'ease-in' }).onfinish = () => b.click();
  else p.animate([{ transform: from }, { transform: 'none' }], { duration: 480, easing: 'cubic-bezier(.16,1,.3,1)' });
};
for (const k of ['pointerup', 'pointercancel']) document.addEventListener(k, drop);
// keyboard: 1-9 picks the client, arrows move between passes, Ctrl+Z takes the last action back
document.addEventListener('keydown', e => {
  if ($('#dlg').open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && undo && !$('#toast').hidden) { e.preventDefault(); return act.undo(); }
  if (view !== 'inbox' || e.ctrlKey || e.metaKey || e.altKey || $('.big')?.inert) return;
  if (/^[1-9]$/.test(e.key)) document.querySelectorAll('[data-save]')[e.key - 1]?.click();
  if (e.key === 'ArrowLeft') $('[data-a=next]')?.click(); if (e.key === 'ArrowRight') $('[data-a=prev]')?.click();
});


// ---------- PDF of a list ----------
/** One JPEG for every page. */
const wrapPdf = (pages, W, H) => {
  const parts = [], off = [], enc = new TextEncoder(); let len = 0; const add = v => { const b = typeof v === 'string' ? enc.encode(v) : v; parts.push(b); len += b.length; }, obj = (i, ...v) => { off[i] = len; add(`${i} 0 obj\n`); v.forEach(add); add('\nendobj\n'); };
  add('%PDF-1.4\n'); const ids = pages.map((_, i) => 3 + i * 3); obj(1, '<</Type/Catalog/Pages 2 0 R>>'); obj(2, `<</Type/Pages/Count ${pages.length}/Kids[${ids.map(i => i + ' 0 R').join(' ')}]>>`);
  pages.forEach((b, i) => { const k = ids[i], s = 'q 595 0 0 842 0 0 cm /I Do Q'; obj(k, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents ${k + 1} 0 R/Resources<</XObject<</I ${k + 2} 0 R>>>>>>`); obj(k + 1, `<</Length ${s.length}>>stream\n${s}\nendstream`); obj(k + 2, `<</Type/XObject/Subtype/Image/Width ${W}/Height ${H}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${b.length}>>stream\n`, b, '\nendstream'); });
  const at = len, m = 3 + pages.length * 3; add(`xref\n0 ${m}\n0000000000 65535 f \n` + Array.from({ length: m - 1 }, (_, i) => String(off[i + 1]).padStart(10, '0') + ' 00000 n \n').join('') + `trailer<</Size ${m}/Root 1 0 R>>\nstartxref\n${at}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
};
const way = t => { const c = t.trim().toUpperCase().split(/[\s-]+/), v = c.map(x => CITY[x] || x); return c.length === 3 && c[0] === c[2] ? `${v[0]} ⇄ ${v[1]}` : v.join(' ← '); };
let letter;
/** The office's own letterhead and its typeface, loaded only when a PDF is made. */
const letterhead = () => letter ||= (async () => {
  const img = new Image(); img.src = 'lib/letter.png'; await img.decode();
  const U = { arabic: 'U+0600-06FF,U+0750-077F,U+FB50-FDFF,U+FE70-FEFC', latin: 'U+0000-00FF,U+2000-206F' };
  await Promise.all(Object.keys(U).flatMap(k => [400, 700].map(async w => document.fonts.add(await new FontFace('Cairo', `url(lib/cairo-${k}-${w}.woff2)`, { weight: String(w), unicodeRange: U[k] }).load()))));
  return img;
})().catch(e => { letter = null; throw e; });
/** Every section starts on its own sheet and opens another one when it is full. Drawn on canvas, so the browser shapes the Arabic. */
const paperPdf = async (who, rows, sections, closing) => {
  const paper = await letterhead(), W = 1240, H = 1754, Q = 1.5, X = 96, R = W - X, TOP = 232, END = 1592, ROW = 46, INK = '#111', RED = '#c8102e', SOFT = '#5c5c5c', pages = [];
  const person = r => r.tab === OWN ? memo(r) : r.sub, names = [...new Set(rows.map(person).filter(Boolean))], many = names.length > 1;
  const label = r => r.no ? bare(r) : [bare(r), r.tab === OWN ? '' : memo(r)].filter(Boolean).join('، '), day = d => d ? d.split('-').reverse().map(Number).join('/') : '—', short = d => d ? d.split('-').slice(1).reverse().map(Number).join('/') : '—';
  let c, g, y; const F = (z, w = 400) => { g.font = `${w} ${z}px Cairo,UI,Tahoma,sans-serif`; }, latin = t => /^[\x20-\x7e]+$/.test(String(t));
  const put = (t, x, at = 'right', color = INK) => { g.direction = latin(t) ? 'ltr' : 'rtl'; g.textAlign = at; g.fillStyle = color; g.fillText(String(t), x, y); }, rule = (h, color, at = y) => { g.fillStyle = color; g.fillRect(X, at, R - X, h); };
  const sheet = () => { c = document.createElement('canvas'); c.width = W * Q; c.height = H * Q; g = c.getContext('2d'); g.scale(Q, Q); g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.drawImage(paper, 0, 0, W, H); pages.push(c); y = TOP; };
  const dates = rows.map(r => r.date).filter(Boolean).sort(), span = dates.length ? `من ${day(dates[0])} إلى ${day(dates.at(-1))}` : '';
  for (const { title, list, color, showAge, tick } of sections) {
    const total = n(sum(list, 'total')), heads = ['#', 'التاريخ', 'الاسم', ...(many ? ['لمن'] : []), 'الرحلة', 'رقم التذكرة', ...(showAge ? ['صارلها'] : []), 'المبلغ'], NAME = 2, LAST = heads.length - 1, L = X + (tick ? 104 : 0);
    const body = list.map((r, k) => [k + 1, short(r.date), label(r), ...(many ? [person(r) || '—'] : []), r.no ? way(r.route) : r.route, r.no || '—', ...(showAge ? [(r.date ? age(r.date) : 0) + ' يوم'] : []), n(r.total)]);
    sheet(); let Z = 23, wide;
    do { Z--; const m = (t, w) => { F(Z, w); return g.measureText(String(t)).width; }; wide = heads.map((h, i) => Math.ceil(body.reduce((a, v) => Math.max(a, m(v[i], i === LAST || i === NAME ? 700 : 400)), m(h, 700))) + 22); } while (Z > 17 && wide.reduce((a, b) => a + b, 0) > R - L);
    wide[NAME] += R - L - wide.reduce((a, b) => a + b, 0);
    const cells = (v, paint) => { let x = R; v.forEach((t, i) => { paint(i); let s = String(t); while (i === NAME && s.length > 3 && g.measureText(s).width > wide[i] - 16) s = s.slice(0, -2) + '…'; i === LAST ? put(s, L, 'left', g.ink) : put(s, x, 'right', g.ink); x -= wide[i]; }); };
    const headRow = () => { cells(heads, () => { F(Z - 2, 700); g.ink = SOFT; }); if (tick) { F(Z - 2, 700); g.textAlign = 'center'; g.direction = 'rtl'; g.fillStyle = SOFT; g.fillText('وصلت', X + 36, y); } y += 28; rule(2.5, INK); y += 28; };
    y = 236; F(26); put('كشف حساب ' + who, R, 'right', SOFT); put(span, X, 'left', SOFT); y = 304; F(54, 700); put(title, R, 'right', color); F(46, 700); put(total, X, 'left', color); y = 356; F(22); put(list.length === 1 ? 'سطر واحد' : count(list.length, 'سطر واحد', 'سطرين', 'سطور', 'سطر'), R, 'right', SOFT); put('دينار عراقي', X, 'left', SOFT); y = 424; headRow();
    list.forEach((r, k) => {
      if (y + ROW / 2 + (k === list.length - 1 ? 76 : 0) > END) { sheet(); y = 236; F(26, 700); put(title, R, 'right', color); F(24); put('كشف حساب ' + who, X, 'left', SOFT); y = 300; headRow(); }
      const old = !r.paid && r.date && age(r.date) >= LATE; cells(body[k], i => { F(Z, i === LAST || i === NAME ? 700 : 400); g.ink = i === 0 ? '#8a8a8a' : old && (i === 1 || (showAge && i === LAST - 1)) ? RED : INK; }); if (tick) { g.beginPath(); g.roundRect(X + 21, y - 16, 30, 30, 5); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 2; g.strokeStyle = INK; g.stroke(); } rule(1, 'rgba(0,0,0,.13)', y + ROW / 2 - 1); y += ROW;
    });
    y += 22; rule(2.5, color, y - 34); F(28, 700); put('مجموع ' + title, R, 'right', color); put(total, X, 'left', color); y += 56;
  }
  if (closing) {
    const due = owes(rows), by = many ? [...names, ''].map(p => [p || 'بدون اسم', sum(due.filter(r => (person(r) || '') === p), 'total')]).filter(x => x[1]) : [], sums = [['المجموع الكلي', sum(rows, 'total'), INK], ['الواصل', sum(rows.filter(r => r.paid), 'total'), INK], ['المتبقي', sum(due, 'total'), RED]];
    const rowsOf = Math.ceil(by.length / 4), tall = by.length ? 60 + rowsOf * 76 : 0;
    if (y + 140 + tall > END - 62) { sheet(); y = 250; }
    if (by.length) { F(24, 700); put('المتبقي حسب الشخص', R); y += 44; const w = (R - X) / Math.min(4, Math.max(3, by.length)), at = y; by.forEach(([p, v], i) => { const x = R - (i % 4) * w; y = at + Math.floor(i / 4) * 76; F(21); put(p, x, 'right', SOFT); y += 34; F(25, 700); put(n(v), x); }); y = at + rowsOf * 76 + 16; rule(1, 'rgba(0,0,0,.2)', y - 30); }
    const w = (R - X) / 3; sums.forEach(([t, v, ink], i) => { const x = R - i * w - (i ? 28 : 0), k = y; if (i) { g.fillStyle = '#111'; g.fillRect(R - i * w, y - 16, 1.5, 84); } F(22); put(t, x, 'right', SOFT); y += 46; if (closing === 'hand' && i) { g.fillStyle = '#777'; g.fillRect(x - w + 56, y + 16, w - 56, 1.5); } else { F(36, 700); put(n(v), x, 'right', ink); } y = k; });
    y = END - 62; [['المستلم', R], ['البرسيم للطيران', X + 380]].forEach(([t, x]) => { g.fillStyle = INK; g.fillRect(x - 380, y, 380, 1.5); y += 30; F(22); put(t, x, 'right', SOFT); y -= 30; });
  }
  pages.forEach((p, i) => { g = p.getContext('2d'); y = 1668; F(21); put('تاريخ الكشف ' + day(S.today), R, 'right', SOFT); put(`صفحة ${i + 1} من ${pages.length}`, X, 'left', SOFT); });
  const jpg = []; for (const p of pages) jpg.push(await new Promise(ok => p.toBlob(async b => ok(new Uint8Array(await b.arrayBuffer())), 'image/jpeg', .9)));
  return wrapPdf(jpg, W * Q, H * Q);
};
const byDate = (a, b) => a.date.localeCompare(b.date) || a.row - b.row;
const sheetPdf = (title, who, rows, showAge) => paperPdf(who, rows, [{ title, list: rows, color: showAge ? '#c8102e' : '#111', showAge }]);
/** The statement for a client: a sheet for what was paid, then a sheet for what is left. When nothing is paid yet, every row has a box to tick by hand. */
const statementPdf = (who, rows) => {
  const paid = rows.filter(r => r.paid).sort(byDate), due = owes(rows).sort(byDate), tick = !paid.length;
  return paperPdf(who, rows, [{ title: 'الواصل', list: paid, color: '#111' }, { title: 'المتبقي', list: due, color: '#c8102e', tick }].filter(s => s.list.length), tick ? 'hand' : 'sums');
};
const saveFile = async (name, blob) => {
  const d = window.claude?.use ? await window.claude.use('downloads') : null; if (d) return d.save({ filename: name, data: blob });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
const pdf = async (kind, of) => {
  const who = of || subName(), base = of ? S.rows.filter(r => r.tab === of) : mine();
  if (kind === 'all') { if (!base.length) return; toast('جاري تجهيز الكشف...'); try { await saveFile(`كشف حساب ${who} - ${S.today}.pdf`.replace(/[()]/g, ''), await statementPdf(who, base)); toast('كشف الحساب جاهز'); } catch (e) { console.warn(e); toast('ما انحفظ الملف، جرب مرة ثانية.'); } return; }
  const rows = (kind === 'paid' ? base.filter(r => r.paid) : kind === 'late' ? base.filter(late) : owes(base)).sort((a, b) => a.date.localeCompare(b.date)); if (!rows.length) return;
  const title = { paid: 'التذاكر المدفوعة', due: 'التذاكر غير المدفوعة', late: 'تذاكر عبرت أسبوعين وما مدفوعة' }[kind]; toast('جاري تجهيز الـPDF...');
  try { await saveFile(`${who} - ${title} - ${S.today}.pdf`.replace(/[()]/g, ''), await sheetPdf(title, who, rows, kind !== 'paid')); toast('الـPDF جاهز: ' + tickets(rows.length)); } catch (e) { console.warn(e); toast('ما انحفظ الملف، جرب مرة ثانية.'); }
};
const copyLate = async t => {
  const R = S.rows.filter(r => r.tab === t && late(r)).sort((a, b) => a.date.localeCompare(b.date)), text = `السلام عليكم ${t}\nهاي التذاكر صارلها أكثر من أسبوعين وما مسددة:\n\n` + R.map(r => `- ${bare(r)}، ${r.date}، ${n(r.total)}`).join('\n') + `\n\nالمجموع: ${n(sum(R, 'total'))} دينار`;
  try { await navigator.clipboard.writeText(text); toast('انسخت الرسالة، الصقها ودزها'); } catch (e) { ask('الرسالة', `<textarea readonly rows="9">${esc(text)}</textarea>`, ''); }
};
/** A split-flap board: each tile falls through a few digits from the number it had, and the tiles stop from left to right. */
let board = '';
const rattle = box => {
  const T = [...box.querySelectorAll('.flaps i')]; if (!T.length) return; const now = T.map(e => e.dataset.d).join(''), was = board.padStart(now.length, '0').slice(-now.length); board = now; if (calm) return;
  T.forEach((el, i) => {
    const to = +el.dataset.d; let at = +was[i], left = (to - at + 10) % 10; if (was === now) { at = (to + 7) % 10; left = 3; } if (left > 6) { at = (to + 4) % 10; left = 6; } if (!left) return;
    const [up, lo] = el.children, set = (e, v) => { e.textContent = v; }; set(up, at); set(lo, at);
    const step = () => {
      if (!el.isConnected) return; const next = (at + 1) % 10, d = left > 1 ? 62 : 120, a = up.cloneNode(true), b = lo.cloneNode(true); a.classList.add('mv'); b.classList.add('mv'); set(up, next); set(b, next); b.style.transform = 'rotateX(90deg)'; el.append(a, b);
      a.animate([{ transform: 'none', filter: 'none' }, { transform: 'rotateX(-90deg)', filter: 'brightness(.45)' }], { duration: d, easing: 'ease-in', fill: 'forwards' }).onfinish = () => {
        a.remove(); b.animate([{ transform: 'rotateX(90deg)', filter: 'brightness(1.5)' }, { transform: 'none', filter: 'none' }], { duration: d, easing: left > 1 ? 'linear' : 'cubic-bezier(.3,1.5,.6,1)', fill: 'forwards' }).onfinish = () => { Sound.click(); set(lo, next); b.remove(); at = next; if (--left) step(); };
      };
    };
    setTimeout(step, i * 45);
  });
};
// ---------- reading PDFs ----------
const script = u => new Promise((r, j) => { const s = document.createElement('script'); s.src = u; s.onload = r; s.onerror = () => j(Error('ما گدرت أحمّل قارئ الـ PDF. تأكد من الإنترنت.')); document.head.append(s); });
let libs;
const readPdf = async data => {
  const b = 'lib/';
  await (libs ||= script(b + 'pdf.min.js').then(() => script(b + 'pdf.worker.min.js')).catch(e => { libs = null; throw e; }));
  const doc = await pdfjsLib.getDocument({ data, isEvalSupported: false }).promise, pages = [];
  for (let p = 1; p <= doc.numPages; p++) pages.push((await (await doc.getPage(p)).getTextContent()).items.filter(i => i.str.trim()).map(i => ({ s: i.str, x: i.transform[4], y: i.transform[5] })));
  return pagesToText(pages);
};
const bytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
let pulling = false;
const pull = async quiet => {
  if (pulling || !S || S.setup) return; pulling = true;
  try {
    const ids = await call('newMail');
    for (let i = 0; i < ids.length; i += 4) {
      reading = `جاري قراءة الإيميل: ${Math.min(i + 4, ids.length)} من ${ids.length}`; info();
      const files = await call('mailPdfs', ids.slice(i, i + 4)), out = [];
      for (const x of files) {
        let r = { f: x.f, at: x.at };
        try { const t = await readPdf(bytes(x.b64)); if (isStatement(t)) r.statement = true; else { const p = parseTicket(t); if (p.no || p.pnr) r.ticket = p; } }
        catch (e) { if (/قارئ/.test(e.message)) throw e; }
        out.push(r);
      }
      await new Promise(ok => send('ingest', [out], ok, ok));
    }
    if (!ids.length && quiet !== true) { toast('ماكو تذاكر جديدة بالإيميل.'); }
  } catch (e) { toast(e.message); }
  reading = ''; pulling = false; draw(true);
};

// ---------- actions ----------
const ask = (title, body, ok, fn) => { const d = $('#dlg'); d.innerHTML = `<form method="dialog"><h2>${title}</h2>${body}<div class="acts">${ok ? `<button class="go">${ok}</button>` : ''}<button type="button" data-a="close">${ok ? 'إلغاء' : 'سد'}</button></div></form>`; d.querySelector('form').onsubmit = e => { e.preventDefault(); if (fn?.(Object.fromEntries(new FormData(e.target))) !== false) d.close(); }; d.showModal(); };
const field = (name, label, value = '', more = '') => `<label class="fl">${label}<input name="${name}" id="d-${name}" value="${esc(value)}" ${more}></label>`;
const amt = v => +String(v || '').replace(/[^\d]/g, '');
const row = v => { const i = v.lastIndexOf('|'); return S.rows.find(r => r.tab === v.slice(0, i) && r.row === +v.slice(i + 1)); };
const ref = r => ({ tab: r.tab, row: r.row, no: r.no, name: r.name, total: r.total });

let lastTap = -1e4;
const whoField = (value = '', must = false) => field('note', 'اسم الشخص، أو أي ملاحظة', value, `maxlength="200" list="people" autocomplete="off" ${must ? 'required' : ''}`) + `<datalist id="people">${people().map(p => `<option value="${esc(p)}">`).join('')}</datalist>`;
const saveTo = (cid, force, person) => {
  // a double tap must not send the next ticket too
  if (performance.now() - lastTap < 700) return;
  const G = groups(), i = G.findIndex(g => g.k === cur), t = G[i]?.t; if (!t) return;
  if (t.some(p => !p.total)) return editTicket(t.find(p => !p.total).f, () => saveTo(cid, force, person));
  const own = client(cid)?.tab === OWN;
  if (own && person == null && t.some(p => !p.note)) return ask('لمن هاي التذكرة؟', whoField(), 'سجّلها', v => { setTimeout(() => saveTo(cid, force, v.note.trim())); });
  if (person) t.forEach(p => { p.note ||= person; });
  const dup = t.map(p => inSheet(p.no)).find(Boolean);
  if (dup && !force) return ask('مسجلة أصلاً', `<p>هذي التذكرة موجودة عند ${esc(cname(dup.cid))} بتاريخ ${dup.date}. تسجلها مرة ثانية؟</p>`, 'سجّلها', () => { setTimeout(() => saveTo(cid, true, person)); });
  lastTap = performance.now(); t.forEach(p => hidden.add(p.f)); cur = (G[i + 1] || G[i - 1])?.k; msg = ''; sendPass(cid, () => { draw(); if (scrollY > 90) scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' }); });
  toast(`${t.length > 1 ? tickets(t.length) + ' راحت' : 'راحت'} إلى ${cname(cid)}`);
  send('save', [t.map(p => ({ f: p.f, p })), cid, !!force], r => {
    t.forEach(p => hidden.delete(p.f));
    if (r.dup) return toast(`${r.dup[0].name} مسجلة أصلاً عند ${cname(r.dup[0].cid)}، رجعتها للقائمة.`);
    lastRefs = r.refs; toast(own ? `انحفظت بتذاكري${person ? ` لـ ${person}` : ""}` : `انحفظت عند ${cname(cid)}`, () => { send('takeBack', [r.refs]); }, '<button data-a="note">ملاحظة</button>');
  }, () => t.forEach(p => hidden.delete(p.f)));
};
let lastRefs = null;
const editTicket = (f, after) => {
  const p = pending().find(x => x.f === f);
  ask('بيانات التذكرة', field('name', 'اسم المسافر', p.name, 'dir="ltr" required') + `<div class="f">${field('total', 'السعر النهائي', p.total || '', 'inputmode="numeric" dir="ltr" required')}${field('fare', 'الفير', p.fare || '', 'inputmode="numeric" dir="ltr"')}${field('route', 'المسار', (p.route || '').toUpperCase(), 'dir="ltr"')}${field('date', 'التاريخ', p.date, 'type="date" required')}</div>` + field('no', 'رقم التذكرة', p.no, 'dir="ltr"') + field('note', 'ملاحظة', p.note || '', 'maxlength="200"'), after ? 'احفظ وسجّل' : 'احفظ',
    v => { if (!amt(v.total)) return false; edits[f] = { ...v, total: Math.ceil(amt(v.total) / 1000) * 1000, fare: amt(v.fare) }; draw(); if (after) setTimeout(after); });
};
const act = {
  close() { $('#dlg').close(); }, down() { app.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, refresh() { send('boot', []); pull(); },
  undo() { const f = undo; $('#toast').hidden = true; f?.(); draw(); },
  prev() { const G = groups(); cur = G[G.findIndex(g => g.k === cur) - 1]?.k; draw(); }, next() { const G = groups(); cur = G[G.findIndex(g => g.k === cur) + 1]?.k; draw(); },
  split() { const g = groups().find(g => g.k === cur); split.add(g.k); cur = g.t[0].f; draw(); },
  skip() { const G = groups(), i = G.findIndex(g => g.k === cur), fs = G[i].t.map(p => p.f); fs.forEach(f => hidden.add(f)); cur = (G[i + 1] || G[i - 1])?.k; draw(); const free = () => fs.forEach(f => hidden.delete(f)); send('skip', [fs], free, free); toast('انشالت من القائمة', () => send('unskip', [fs])); },
  note(keep) {
    const refs = lastRefs, own = refs[0].tab === OWN, r = refs.length === 1 && S.rows.find(x => x.tab === refs[0].tab && x.row === refs[0].row), was = r ? memo(r) : ''; if (!keep) $('#toast').hidden = true;
    ask(own ? 'لمن هاي التذكرة؟' : 'ملاحظة', own ? whoField(was) : field('note', 'تنكتب بجانب اسم المسافر', was, `maxlength="200" ${was ? '' : 'required'} placeholder="مثلاً: يدفع يوم الخميس"`), 'احفظ', v => { send('setNote', [refs, v.note], () => toast(v.note.trim() ? 'انحفظت الملاحظة' : 'انشالت الملاحظة')); });
  },
  allpaid() { const R = owes(mine()); ask('دفعوا كلهم؟', `<p>${tickets(R.length)} مجموعها ${n(sum(R, 'total'))} راح تصير مدفوعة.</p>`, 'إي، دفعوا', () => { const refs = R.map(ref); R.forEach(r => r.paid = true); draw(); send('setPaidMany', [refs, true], () => toast('انسجلت كلها مدفوعة', () => send('setPaidMany', [refs, false]))); }); },
  mix() { Orbit.mix(); }, sky() { Film.mode(); }, sound() { Sound.toggle(); }, lay() { Orbit.lay(); }, shelf() { Orbit.shelf(); }, paybook() { Orbit.payBook(); }, morebook() { open = row(peek); openRow(open); }, shutbook() { Orbit.shut(); }, nextbook() { Orbit.next(1); }, prevbook() { Orbit.next(-1); },
  rowpay() { const r = open; $('#dlg').close(); pay(r); },
  amount() { const C = savable().filter(c => c.tab === tab), pre = C.find(c => c.id === sub) || C[0]; ask('إضافة على ' + esc(tab), (C.length > 1 ? `<label class="fl">لمن<select name="cid" id="d-cid">${C.map(c => `<option value="${esc(c.id)}" ${c === pre ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : '') + `<label class="fl">النوع<select name="kind" id="d-kind">${KINDS.map(k => `<option>${k}</option>`).join('')}</select></label>` + field('name', 'الاسم أو السبب', '', 'required') + field('amt', 'المبلغ بالدينار', '', 'inputmode="numeric" required') + '<p class="small mute">بدون عمولة إلك أو للشريك.</p>', 'أضف', v => { const a = amt(v.amt); if (!a) return false; const c = v.cid || pre.id; send('addAmount', [c, v.kind, v.name, a], () => toast('انضافت على ' + cname(c))); }); },
  settings() {
    const b = S.backup, at = b && new Date(b.at).toLocaleString('ar-IQ-u-nu-latn', { weekday: 'long', hour: 'numeric', minute: '2-digit' });
    ask('الإعدادات', field('link', 'رابط شيت جديد (من تبدأ شهر جديد)', '', 'dir="ltr" placeholder="docs.google.com/spreadsheets/d/..."') + field('since', 'اسحب الإيميلات من تاريخ', S.since, 'type="date"')
      + `<h3>النسخ الاحتياطية</h3><p class="mute">${b ? `آخر نسخة ${esc(at)}، بيها ${b.rows} سطر.<br><a href="${esc(b.url)}" target="_blank" rel="noopener">النسخ اليومية</a> · <a href="${esc(b.weekUrl)}" target="_blank" rel="noopener">النسخ الأسبوعية</a>` : 'بعد ماكو نسخة. تنحفظ الليلة الساعة 9.'}</p><div class="acts"><button type="button" data-a="backup">خذ نسخة هسه</button></div>`
      + (window.__api ? '' : '<h3>القفل</h3><div class="acts"><button type="button" data-a="leave">اقفل هذا الجهاز</button><button type="button" data-a="leaveall">اقفل كل الأجهزة</button></div>'), 'احفظ', v => { if (v.since && v.since !== S.since) send('setSince', [v.since], () => pull(true)); if (v.link) { toast('جاري أخذ نسخة احتياطية وربط الشيت...'); send('setSheet', [v.link], () => { tab = null; toast('انربط الشيت: ' + S.title); }); } }); },
  backup() { $('#dlg').close(); toast('جاري أخذ النسخة...'); send('backupNow', [], () => toast('انحفظت النسخة الاحتياطية.')); },
  leave() { $('#dlg').close(); Door.leave(); }, leaveall() { $('#dlg').close(); Door.leave(true); },
  link() { const v = $('#link').value; if (v) send('setSheet', [v], () => { document.activeElement.blur(); draw(); pull(true); }); }
};
const openRow = r => ask(`<bdi>${esc(bare(r))}</bdi>`, `${memo(r) ? `<p><span class="memo">${esc(memo(r))}</span></p>` : ''}<p class="mute">${isTicket(r) ? path(r.route) : esc(r.route)} · ${esc(r.date)}${r.no ? `<br><span class="ltr">${esc(r.no)}</span>` : ''}<br>السعر ${n(r.total)}${r.fare ? `، الفير ${n(r.fare)}` : ''}</p><button type="button" class="${r.paid ? '' : 'go'}" data-a="rowpay" style="min-height:54px;font-size:18px">${r.paid ? 'رجّعها ما دفع' : 'دفع هاي التذكرة'}</button><h3>انقلها إلى</h3><div class="who">${savable().map(c => `<button type="button" data-move="${esc(c.id)}" ${c.id === r.cid ? 'disabled' : ''}>${esc(c.name)}</button>`).join('')}</div><div class="acts"><button type="button" data-a="rownote">ملاحظة</button>${isTicket(r) ? '<button type="button" data-a="rowback">شيلها ورجّعها للتذاكر الجديدة</button>' : ''}</div>`, '');
let open = null;
act.rownote = () => { lastRefs = [ref(open)]; $('#dlg').close(); act.note(); };
act.rowback = () => { const r = open; $('#dlg').close(); send('takeBack', [[ref(r)]], () => toast('رجعت للتذاكر الجديدة')); };

const pay = r => {
  const p = !r.paid, id = r.tab + '|' + r.row; r.paid = p; draw();
  if (!calm) document.querySelectorAll(`[data-pay="${CSS.escape(id)}"],.seat[data-row="${CSS.escape(id)}"]`).forEach(el => el.animate([{ transform: 'perspective(300px) rotateY(-180deg) scale(1.25)' }, { transform: 'none' }], { duration: 620, easing: 'cubic-bezier(.16,1,.3,1)' }));
  send('setPaid', [ref(r), p], () => toast(p ? 'دفع، انسجلت' : 'رجعت ما دفع', () => send('setPaid', [ref(r), !p])));
};
document.addEventListener('click', e => {
  if (e.target.id === 'radar') { const o = e.target.getBoundingClientRect(), x = e.clientX - o.left, y = e.clientY - o.top, hit = blips.map(b => [Math.hypot(b.x - x, b.y - y), b]).sort((a, b) => a[0] - b[0])[0]; if (hit && hit[0] < 26) { open = hit[1].r; openRow(open); } return; }
  const b = e.target.closest('button'); if (!b || b.disabled) return; const d = b.dataset;
  if (d.a) act[d.a]?.(); else if (d.go) go(d.go); else if (d.only) { only = d.only; Orbit.pick(); } else if (d.hit) { Orbit.openBook(row(d.hit)); } else if (d.pdf) pdf(d.pdf, d.of); else if (d.copy) copyLate(d.copy); else if (d.week) { week = d.week; swapping = true; draw(); }
  else if (d.tab) { if (d.tab !== tab) swapping = true; tab = d.tab; sub = d.sub || '*'; q = d.q || ''; week = 'all'; list = d.list || 'due'; view === 'clients' ? draw() : go('clients'); }
  else if (d.sub) { sub = d.sub; swapping = true; draw(); } else if (d.list) { list = d.list; draw(); } else if (d.save) saveTo(d.save); else if (d.edit) editTicket(d.edit);
  else if (d.in) { cur = d.in; draw(); } else if (d.day) { day = d.day; draw(); }
  else if (d.row) { open = row(d.row); openRow(open); }
  else if (d.move) { const r = open, was = r.cid, c = d.move; $('#dlg').close(); send('move', [ref(r), c], () => { const now = S.rows.find(x => x.cid === c && (key(r.no) ? key(x.no) === key(r.no) : x.name === r.name && x.total === r.total)); toast('انتقلت إلى ' + cname(c), now && !client(was)?.loose ? () => send('move', [ref(now), was]) : null); if (now?.tab === OWN && !memo(now)) { lastRefs = [ref(now)]; act.note(true); } }); }
  else if (d.pay) pay(row(d.pay));
  else if (d.rev) { const v = day; send('setReviewed', [v, d.rev === '1'], () => toast(d.rev === '1' ? 'عاشت ايدك، انحفظت المراجعة' : 'رجعت ما مراجعة')); }
  else if (d.miss) { const i = stmt.items.find(i => key(i.no) === d.miss); send('addPending', [{ no: i.no.replace(/^(\d{3})(\d{10})$/, '$1 $2'), name: i.name, pnr: i.pnr, date: i.date }], () => toast('راحت للتذاكر الجديدة، كمّل سعرها وزبونها')); }
  else if (d.stmt) { msg = 'جاري قراءة الكشف...'; draw(); call('mailPdfs', [d.stmt.split(':')[0]].map(x => x)).then(async fs => { const x = fs.find(x => x.f === d.stmt); stmt = parseStatement(await readPdf(bytes(x.b64))); msg = ''; draw(); }).catch(er => { msg = er.message; draw(); }); }
});
document.addEventListener('input', e => { if (e.target.id === 'q') { q = e.target.value; const at = e.target.selectionStart; draw(); const i = $('#q'); i.focus(); i.setSelectionRange(at, at); } });
document.addEventListener('change', async e => {
  const t = e.target, files = [...(t.files || [])]; if (!files.length) return; const kind = t.id; msg = 'جاري القراءة...'; t.blur(); draw(); let bad = '';
  for (const file of files) try {
    const x = await readPdf(new Uint8Array(await file.arrayBuffer()));
    if (kind === 'spdf') { const s = parseStatement(x); if (s.items.length) stmt = s; else bad = 'ما لگيت تذاكر بهذا الكشف.'; }
    else { const p = parseTicket(x); if (p.no || p.pnr) await new Promise(ok => send('addPending', [p], () => { cur = p.pnr || S.pending.at(-1)?.f; ok(); }, ok)); else bad = 'ما گدرت أقرأ بيانات تذكرة من ' + file.name; }
  } catch (er) { bad = /قارئ/.test(er.message) ? er.message : 'ما گدرت أفتح ' + file.name; }
  msg = bad; draw();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(true); });
setInterval(() => { if (!document.hidden) pull(true); }, 120000);

Orbit.start(); Film.start();
const sink = () => document.body.classList.toggle('down-page', scrollY > (view === 'home' ? innerHeight * .45 : 120)); addEventListener('scroll', sink, { passive: true });
const enter = async () => { try { settle(await call('boot')); draw(); pull(true); } catch (e) { $('#info').textContent = e.message; } };
window.__api ? enter() : Door.start(enter);
}
