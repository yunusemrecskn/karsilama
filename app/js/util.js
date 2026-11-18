// Ortak yardımcılar: metin, tarih/saat (İstanbul saati), telefon, ikonlar.
export const TZ = 'Europe/Istanbul';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Türkçe karakterleri sadeleştirip küçük harfe çevirir (karşılaştırma için).
export function norm(s) {
  return String(s ?? '')
    .replace(/İ/g, 'i').replace(/I/g, 'ı')
    .toLowerCase()
    .replace(/ı/g, 'i').replace(/ğ/g, 'g').replace(/ü/g, 'u')
    .replace(/ş/g, 's').replace(/ö/g, 'o').replace(/ç/g, 'c')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ').trim();
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

/* ---------- Tarih / saat ---------- */

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('tr-TR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });

export const dayOf = (d = new Date()) => dayFmt.format(d);
export const todayStr = () => dayOf(new Date());
export const fmtTime = d => (d ? timeFmt.format(d instanceof Date ? d : new Date(d)) : '');

export function shiftDay(day, n) {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function fmtDayLabel(day) {
  const d = new Date(day + 'T12:00:00Z');
  const t = todayStr();
  const rel = day === t ? 'Bugün' : day === shiftDay(t, 1) ? 'Yarın' : day === shiftDay(t, -1) ? 'Dün' : null;
  const main = d.toLocaleDateString('tr-TR', { timeZone: 'UTC', day: 'numeric', month: 'short' });
  const wd = d.toLocaleDateString('tr-TR', { timeZone: 'UTC', weekday: 'short' });
  return { main, sub: rel || wd };
}

// "day" + "HH:MM" -> Date (Türkiye UTC+3, yaz saati yok)
export function atDay(day, hhmm) {
  if (!day || !hhmm) return null;
  const d = new Date(`${day}T${hhmm}:00+03:00`);
  return isNaN(d) ? null : d;
}

export function relMinutes(d) {
  if (!d) return '';
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 1) return 'az önce';
  if (m < 60) return `${m} dk önce`;
  return `${Math.floor(m / 60)} sa ${m % 60} dk önce`;
}

export function untilText(d) {
  const m = Math.round((new Date(d).getTime() - Date.now()) / 60000);
  if (Math.abs(m) < 1) return 'şimdi';
  const abs = Math.abs(m);
  if (abs >= 24 * 60) return `${Math.round(abs / 1440)} gün ${m > 0 ? 'sonra' : 'önce'}`;
  const t = abs < 60 ? `${abs} dk` : `${Math.floor(abs / 60)} sa ${abs % 60 ? (abs % 60) + ' dk' : ''}`.trim();
  return m > 0 ? `${t} sonra` : `${t} önce`;
}

const MONTHS = {
  ocak: 1, subat: 2, mart: 3, nisan: 4, mayis: 5, haziran: 6, temmuz: 7, agustos: 8, eylul: 9, ekim: 10, kasim: 11, aralik: 12,
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  oca: 1, sub: 2, nis: 4, haz: 6, tem: 7, agu: 8, eyl: 9, eki: 10, kas: 11, ara: 12,
};
const pad = n => String(n).padStart(2, '0');
const ymd = (y, m, d) => (y > 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${pad(m)}-${pad(d)}` : null);

// Excel seri tarihi (1900 sistemi)
function excelSerialDay(n) {
  const d = new Date(Math.round((Math.floor(n) - 25569) * 86400000));
  return d.toISOString().slice(0, 10);
}

// Her türlü tarih yazımını "YYYY-MM-DD"ye çevirir; bulamazsa null.
export function parseDay(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v) ? null : dayOf(v);
  if (typeof v === 'number') return v > 20000 && v < 80000 ? excelSerialDay(v) : null;
  const s = String(v).trim();
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = s.match(/(\d{1,2})[./](\d{1,2})[./](\d{2,4})/);
  if (m) {
    let y = +m[3]; if (y < 100) y += 2000;
    return ymd(y, +m[2], +m[1]);
  }
  m = norm(s).match(/(\d{1,2})\s+([a-z]+)\.?,?\s+(\d{4})/);
  if (m && MONTHS[m[2]]) return ymd(+m[3], MONTHS[m[2]], +m[1]);
  m = norm(s).match(/([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && MONTHS[m[1]]) return ymd(+m[3], MONTHS[m[1]], +m[2]);
  return null;
}

// Saat: "14:30", "14.30", "4 Eylül 2026 - 04:50", Excel kesri -> "HH:MM"
export function parseTime(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v) ? null : fmtTime(v);
  if (typeof v === 'number') {
    const frac = v % 1;
    if (v > 0 && (v < 1 || frac > 0)) {
      const mins = Math.round(frac * 1440) % 1440;
      return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
    }
    return null;
  }
  const s = String(v);
  const all = [...s.matchAll(/(?:^|[^\d])(\d{1,2})[:.](\d{2})(?![\d.])/g)];
  const m = all[all.length - 1];
  if (m) {
    const h = +m[1], mi = +m[2];
    if (h < 24 && mi < 60) return `${pad(h)}:${pad(mi)}`;
  }
  const m4 = s.trim().match(/^(\d{2})(\d{2})$/);
  if (m4 && +m4[1] < 24 && +m4[2] < 60) return `${m4[1]}:${m4[2]}`;
  return null;
}

/* ---------- Uçuş no / telefon ---------- */

// "TK 1972\n" -> "TK1972"; birden çok uçuşu ayırır.
export function parseFlights(v) {
  const s = String(v ?? '').toUpperCase();
  const out = [];
  for (const m of s.matchAll(/\b([A-Z]{2}|[A-Z]\d|\d[A-Z]|[A-Z]{3})\s?-?\s?(\d{1,4}[A-Z]?)\b/g)) {
    const code = m[1] + m[2].replace(/^0+(?=\d)/, '');
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

// WhatsApp için uluslararası rakam dizisi (wa.me/<bu>)
export function waNumber(phone) {
  let d = String(phone ?? '').replace(/[^\d+]/g, '');
  if (!d) return '';
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('05')) d = '90' + d.slice(1);
  else if (d.length === 10 && d.startsWith('5')) d = '90' + d;
  d = d.replace(/\D/g, '');
  return d.length >= 8 ? d : '';
}

export function telHref(phone) {
  const s = String(phone ?? '').trim();
  if (!s) return '';
  const w = waNumber(s);
  if (/^0\s*\(?5/.test(s) || /^05/.test(s.replace(/\D/g, ''))) return 'tel:' + s.replace(/[^\d]/g, '');
  return w ? 'tel:+' + w : 'tel:' + s.replace(/[^\d+]/g, '');
}

export function fillTemplate(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
}

/* ---------- İkonlar (inline SVG) ---------- */
const P = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  chev: '<path d="m6 9 6 6 6-6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
  wa: '<path d="M3 21l1.6-4.7A8.5 8.5 0 1 1 8 19.6z"/><path d="M9 9.5c0 3 2.5 5.5 5.5 5.5l1.2-1.3-1.9-1-.9.8a4 4 0 0 1-2.4-2.4l.8-.9-1-1.9z"/>',
  car: '<path d="M5 17h14M5 17a2 2 0 1 0 4 0M15 17a2 2 0 1 0 4 0M3 17v-5l2-5h14l2 5v5"/><path d="M3 12h18"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  plane: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
  land: '<path d="M2 22h20"/><path d="M3.8 5.8 6 10l-2.5 1.2L2 9l1.2-.6M9 7l4 9 8.5 2.3c.8.2 1.6-.3 1.8-1.1.2-.8-.3-1.6-1.1-1.8L14 13 10 4 7.7 3.4z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  ext: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4z"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  hotel: '<path d="M3 21V7l9-4 9 4v14"/><path d="M9 21v-5h6v5M8 9h.01M12 9h.01M16 9h.01M8 13h.01M12 13h.01M16 13h.01"/>',
  cloud: '<path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.8A6 6 0 1 0 6 16.9"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
};
export const icon = (name, cls = '') =>
  `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
