// Liste içe aktarma: Excel/CSV/yapıştırma -> "iş" (araç/karşılama) kayıtları.
// Desteklenen örnek formatlar:
//  1) Transfer firması listesi: satır = araç; "Yolcular" hücresinde "Ad [tel] - Ad [tel]"
//  2) Organizasyon listesi: satır = yolcu; gün başlık satırları; "CGK-IST", "4 Eylül 2026 - 04:50"
//  3) Transfer Listesi: satır = yolcu; uçuş no yok, "ESB > İST" + kalkış/varış saati, "İST > Otel"
//  5) Transfer firması dışa aktarımı (ExportList): Depar, Uç. Kodu, Başlama/Bitiş Nok., "Ad,tel,Ad2,tel2"
//  4) Uçuş Bilgileri: "30.09.26 11:55 (QR239) Geliş - 02.10.26 20:05 (QR246) Gidiş" (yalnızca geliş alınır)
import { norm, parseDay, parseTime, parseFlights, uid } from './util.js';
import { airportCode, isHomeAirport } from './airports.js';

export const FIELDS = [
  ['ignore', '— Kullanma —'],
  ['name', 'Yolcu adı'],
  ['passengers', 'Yolcular (çoklu: Ad [tel] - …)'],
  ['phone', 'Yolcu telefonu'],
  ['flight', 'Uçuş no'],
  ['route', 'Uçuş rotası (ESB > İST)'],
  ['origin', 'Nereden / İl'],
  ['depTime', 'Uçuş kalkış saati'],
  ['arrTime', 'Uçuş iniş saati'],
  ['date', 'Tarih'],
  ['time', 'Transfer / alış saati'],
  ['transfer', 'Transfer rotası (İST > Otel)'],
  ['pickup', 'Alış yeri (Kalkış)'],
  ['pickupDetail', 'Alış detayı'],
  ['dest', 'Gidilecek yer / Otel'],
  ['destDetail', 'Gidilecek yer detayı'],
  ['vehicle', 'Araç tipi'],
  ['plate', 'Plaka'],
  ['driver', 'Şoför'],
  ['driverPhone', 'Şoför telefonu'],
  ['category', 'Kategori (Heyet vb.)'],
  ['service', 'Hizmet'],
  ['paxCount', 'Yolcu adedi'],
  ['note', 'Not'],
];
const FIELD_LABEL = Object.fromEntries(FIELDS);
export const fieldLabel = k => FIELD_LABEL[k] || k;

/* ------------------------------------------------------------------ */
/*  Okuma                                                              */
/* ------------------------------------------------------------------ */
let xlsxLoading;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  xlsxLoading ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    s.onload = () => res(window.XLSX);
    s.onerror = () => { xlsxLoading = null; rej(new Error('Excel okuyucu yüklenemedi (internet bağlantısını kontrol et).')); };
    document.head.appendChild(s);
  });
  return xlsxLoading;
}

// Dosya -> { sheets: [{name, rows}] }
export async function readFile(file) {
  const XLSX = await loadXLSX();
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', cellDates: false, cellText: false });
  return wb.SheetNames.map(name => {
    const ws = wb.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: true });
    // Birleştirilmiş hücreleri doldur (değer yalnızca sol üst hücrede durur)
    const ref = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : { s: { r: 0, c: 0 } };
    for (const m of ws['!merges'] || []) {
      const r0 = m.s.r - ref.s.r, c0 = m.s.c - ref.s.c;
      const v = rows[r0]?.[c0];
      if (v === '' || v == null) continue;
      for (let r = m.s.r; r <= m.e.r; r++) for (let c = m.s.c; c <= m.e.c; c++) {
        const rr = r - ref.s.r, cc = c - ref.s.c;
        rows[rr] ||= [];
        if (rows[rr][cc] === '' || rows[rr][cc] == null) rows[rr][cc] = v;
      }
    }
    return { name, rows };
  });
}

// Yapıştırılan metin (Excel'den kopyala = sekmeyle ayrılmış) -> rows
export function parsePaste(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n');
  const firstLine = t.split('\n')[0];
  const delim = t.includes('\t') ? '\t' : (firstLine.split(';').length > firstLine.split(',').length ? ';' : ',');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/* ------------------------------------------------------------------ */
/*  Sütun eşleme                                                       */
/* ------------------------------------------------------------------ */
const str = v => (v == null ? '' : String(v)).trim();
const isTimeVal = v => typeof v === 'number' ? (v > 0 && v < 1) : /^\s*\d{1,2}[:.]\d{2}\s*$/.test(str(v));

function mostly(values, test, ratio = 0.6) {
  const vs = values.filter(v => str(v) !== '');
  if (!vs.length) return false;
  return vs.filter(test).length / vs.length >= ratio;
}

// Başlık metnine (ve gerekirse sütun içeriğine) göre alan tahmini
export function guessField(header, values = []) {
  const n = norm(header);
  if (!n) return 'ignore';
  const has = re => re.test(n);
  const timeCol = values.length ? mostly(values, isTimeVal) : false;

  // Transfer firması dışa aktarımı (ExportList) başlıkları
  if (has(/^depar|hareket saati|alis saati|pickup time/)) return 'time';
  if (has(/^uc\.? ?kod|ucus kod|flight code|flight no/)) return 'flight';
  if (has(/baslama|baslangic|alis nok|kalkis nok|pickup point/)) return 'pickup';
  if (has(/bitis|varis nok|birakis|drop ?off/)) return 'dest';
  if (has(/is turu|hizmet turu|transfer tipi|service type/)) return 'service';
  if (has(/sofor|surucu|driver|personel|kaptan/)) return has(/tel|gsm|cep|phone|numara|\bno\b|iletisim/) ? 'driverPhone' : 'driver';
  if (has(/plaka|plate/)) return 'plate';
  if (has(/arac|vehicle|vasita/)) return 'vehicle';
  if (has(/yolcular|passengers|misafirler|katilimcilar|yolcu listesi/)) return 'passengers';
  if (has(/adet|sayisi|\bpax\b|kisi sayi/)) return 'paxCount';
  if (has(/whats|^wp\b|^wa\b/)) return 'phone';
  if (has(/tel|gsm|cep|phone|mobile|numara|iletisim/)) return 'phone';
  if (has(/detay|detail/)) return has(/kalkis|alis|pickup|from/) ? 'pickupDetail' : 'destDetail';
  if (has(/parkur|ucus rota|route|sektor|nereden nereye/)) return 'route';
  if (has(/saat|time|zaman|\beta\b|\bsta\b|\betd\b|\bstd\b/)) {
    if (has(/transfer|alis|pickup|bulusma/)) return 'time';
    if (has(/kalkis|departure|\betd\b|\bstd\b/)) return 'depTime';
    if (has(/varis|inis|arrival|\beta\b|\bsta\b|ucus/)) return 'arrTime';
    return 'time';
  }
  if (has(/^kalkis$|kalkis yeri|alis yeri|pickup|^from$/)) return timeCol ? 'depTime' : 'pickup';
  if (has(/^varis$|^inis$|varis yeri|^to$/)) return timeCol ? 'arrTime' : 'dest';
  if (has(/tarih|date|^gun$/)) return 'date';
  if (has(/rota|guzergah|transfer/)) return 'transfer';
  if (has(/ucus|flight|sefer|\bflt\b/)) return 'flight';
  if (has(/^il$|sehir|nereden|origin|kalkis havalimani/)) return 'origin';
  if (has(/otel|hotel|nereye|destination|konaklama|adres/)) return 'dest';
  if (has(/hizmet|service/)) return 'service';
  if (has(/kategori|unvan|statu|category|grup|^tip$|^tur$/)) return 'category';
  if (has(/^not$|notlar|aciklama|note|remark|ek bilgi/)) return 'note';
  if (has(/isim|ad soyad|adi soyadi|ad-soyad|adsoyad|yolcu|misafir|name|passenger|guest|katilimci|^ad$|^soyad$|^adi$|^soyadi$/)) return 'name';
  return 'ignore';
}

// Başlıksız sütunlar için içerik tahmini
function guessByContent(values) {
  const vs = values.filter(v => str(v) !== '');
  if (!vs.length) return 'ignore';
  const up = v => norm(v).toUpperCase();
  if (mostly(vs, v => /\[[^\]]*\]/.test(str(v)))) return 'passengers';
  if (mostly(vs, v => /^\s*([A-Z]{2}|[A-Z]\d|\d[A-Z])\s?\d{1,4}\s*$/m.test(str(v).toUpperCase()))) return 'flight';
  if (mostly(vs, v => /^[A-Z]{3}\s*(-|–|>|→)\s*[A-Z]{3}$/.test(up(v)))) return 'route';
  if (mostly(vs, v => /HAVALIMANI|HAVAALANI|AIRPORT|\bIST\b|\bSAW\b/.test(up(v)) && /-|>|→/.test(str(v)))) return 'transfer';
  if (mostly(vs, v => parseDay(v) && parseTime(v))) return 'arrTime';
  if (mostly(vs, v => typeof v === 'number' ? v > 20000 && v < 80000 : !!parseDay(v))) return 'date';
  if (mostly(vs, isTimeVal)) return 'time';
  if (mostly(vs, v => /^\d{2}\s?[A-Z]{1,3}\s?\d{2,4}$/.test(str(v).toUpperCase()))) return 'plate';
  if (mostly(vs, v => /^[+(]?\d[\d\s()\-]{6,}$/.test(str(v)))) return 'phone';
  if (mostly(vs, v => /otel|hotel|bosphorus|fairmont|radisson|hilton|marriott/.test(norm(v)))) return 'dest';
  // HEYET / KONUŞMACI / VIP gibi az sayıda tekrar eden büyük harfli etiketler
  const distinct = new Set(vs.map(v => str(v)));
  if (vs.length >= 2 && distinct.size <= Math.max(2, vs.length / 2) && [...distinct].every(v => /^[\p{Lu}\d .&/-]{2,24}$/u.test(v))) return 'category';
  return 'ignore';
}

// Başlık satırını bulur ve her sütuna alan atar.
export function analyze(rows) {
  const width = Math.max(0, ...rows.slice(0, 200).map(r => r.length));
  let headerIndex = -1, best = 1;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const cells = rows[i] || [];
    const hits = cells.filter(c => typeof c === 'string' && c.length < 40 && guessField(c) !== 'ignore').length;
    if (hits > best) { best = hits; headerIndex = i; }
  }
  const body = rows.slice(headerIndex + 1);
  const columns = [];
  for (let c = 0; c < width; c++) {
    const values = body.map(r => r?.[c]).filter(v => str(v) !== '').slice(0, 40);
    const header = headerIndex >= 0 ? str(rows[headerIndex][c]) : '';
    let field = header ? guessField(header, values) : 'ignore';
    if (field === 'ignore' && values.length) field = guessByContent(values);
    columns.push({ index: c, header: header || `Sütun ${colName(c)}`, field, samples: values.slice(0, 3).map(sample) });
  }
  // Başlıksız listede ilk "yazı" sütunu genelde isimdir
  if (headerIndex < 0 && !columns.some(c => c.field === 'name' || c.field === 'passengers')) {
    const cand = columns.find(c => c.field === 'ignore' && c.samples.length && c.samples.every(s => /^[\p{L} .'-]{4,}$/u.test(s) && s.trim().includes(' ')));
    if (cand) cand.field = 'name';
  }
  return { headerIndex, columns };
}

const colName = c => (c >= 26 ? String.fromCharCode(64 + Math.floor(c / 26)) : '') + String.fromCharCode(65 + (c % 26));
function sample(v) {
  if (typeof v === 'number') {
    if (v > 0 && v < 1) return parseTime(v);
    if (v > 20000 && v < 80000) return parseDay(v) + (v % 1 ? ' ' + parseTime(v) : '');
  }
  const s = str(v).replace(/\s*\n\s*/g, ' ⏎ ');
  return s.length > 60 ? s.slice(0, 57) + '…' : s;
}

/* ------------------------------------------------------------------ */
/*  Satırlar -> işler                                                  */
/* ------------------------------------------------------------------ */

// "A > B > C" veya "IST Havalimanı - CVK" -> [ilk, son]
function splitRoute(s) {
  const t = str(s);
  if (!t) return ['', ''];
  let parts = t.split(/\s*(?:>|→|⇒)\s*/).map(x => x.trim()).filter(Boolean);
  if (parts.length < 2) {
    const alt = t.split(/\s*\n\s*[-–]\s*\n?\s*|\s+[-–]\s+/).map(x => x.trim()).filter(Boolean);
    if (alt.length >= 2 && airportCode(alt[0])) parts = alt;
  }
  if (parts.length < 2) {
    const m = norm(t).toUpperCase().match(/^([A-Z]{3})\s*[-–]\s*([A-Z]{3})$/);
    if (m) parts = [m[1], m[2]];
  }
  return parts.length >= 2 ? [parts[0], parts[parts.length - 1]] : ['', t];
}

const clean = s => str(s).replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
const cleanName = s => clean(s).replace(/^[-–,;\s]+|[-–,;.\s]+$/g, '').trim();

// Kişisel verileri (TC kimlik no, doğum tarihi) notlardan temizler
export function scrubNote(s) {
  return str(s)
    .replace(/kar[sşŞ][ıiIİ]lama\s*g[öoÖ]revl[ıiIİ]s[ıiIİ]\s*:?\s*[\p{L} ]+?\s*[\d ]{10,16}\d/giu, '\n')
    .replace(/(\p{Ll}|\d)(?=\p{Lu}\p{L})/gu, '$1\n')
    .replace(/\b[1-9]\d{10}\b/g, '')
    .replace(/\b\d{1,2}[./]\d{1,2}[./](19|20)\d{2}\b/g, '')
    .replace(/^[\s\-–,;]+|[\s\-–,;]+$/gm, '')
    .split('\n').map(x => x.trim()).filter(Boolean).join(' · ');
}

// "Ad [tel] - Ad2 [] - Ad3" -> [{name, phone}]
export function parsePassengerList(s) {
  const t = str(s);
  const out = [];
  if (t.includes('[')) {
    for (const m of t.matchAll(/([^\[\]]+?)\s*\[([^\]]*)\]/g)) {
      const name = cleanName(m[1]);
      if (name) out.push({ name, phone: clean(m[2]) });
    }
    const tail = cleanName(t.slice(t.lastIndexOf(']') + 1));
    if (tail) out.push({ name: tail, phone: '' });
  } else if (t.includes(',') && !/\s+-\s+|\n|;/.test(t)) {
    // "Ad,tel,Ad2,,Ad3" (transfer firması): telefon, önündeki ismin
    for (const part of t.split(',').map(x => x.trim()).filter(Boolean)) {
      if (/^[+(]?\d[\d\s()-]{5,}$/.test(part) && out.length && !out[out.length - 1].phone) out[out.length - 1].phone = part;
      else { const name = cleanName(part); if (name) out.push({ name, phone: '' }); }
    }
  } else {
    t.split(/\s+-\s+|\n|;/).map(cleanName).filter(Boolean).forEach(name => out.push({ name, phone: '' }));
  }
  return out;
}

// "30.09.26 11:55 (QR239) Geliş - 02.10.26 20:05 (QR246) Gidiş Sabiha Gökçen Hv."
// Geliş/gidiş yazan hücreden geliş kısmını ayırır. Böyle bir hücre değilse null.
export function splitArrival(text) {
  const t = str(text);
  if (!/gelis|gidis|arrival|departure/.test(norm(t))) return null;
  const segs = t.split(/\s+[-–]\s+(?=\d{1,2}[./]\d{1,2}[./]\d{2,4})|\n/).map(x => x.trim()).filter(Boolean);
  const arr = segs.find(x => /gelis|varis|arrival/.test(norm(x)));
  if (!arr) return { arrival: false };
  const noDate = arr.replace(/\d{1,2}[./]\d{1,2}[./]\d{2,4}/, ' ');
  return {
    arrival: true,
    day: parseDay(arr),
    time: parseTime(noDate.replace(/\([^)]*\)/g, ' ')),
    flights: parseFlights((noDate.match(/\(([^)]+)\)/) || [])[1] || noDate.replace(/geli[sş]|arrival/gi, ' ')),
    airport: airportCode(arr) || '',
  };
}

const isDayHeaderRow = (cells) => {
  const vals = [...new Set(cells.map(str).filter(Boolean))];
  return vals.length === 1 && !!parseDay(cells.find(c => str(c)));
};

/**
 * @param rows  2B dizi
 * @param analysis {headerIndex, columns:[{index, field}]}
 * @param opts {defaultDay, onlyAirport, homeAirport}
 */
export function buildJobs(rows, analysis, opts = {}) {
  const { headerIndex, columns } = analysis;
  const byField = {};
  columns.forEach(c => { if (c.field !== 'ignore') (byField[c.field] ||= []).push(c.index); });
  const raw = (r, f) => (byField[f] || []).map(i => r[i]).filter(v => str(v) !== '');
  const get = (r, f, sep = ' · ') => [...new Set(raw(r, f).map(str))].join(sep);

  let contextDay = null;
  const merged = new Map();
  const stats = { rows: 0, jobs: 0, pax: 0, skippedNotAirport: 0, skippedNoName: 0, skippedIncomplete: 0, noDay: 0 };

  rows.slice(headerIndex + 1).forEach(r => {
    if (!r || !r.some(c => str(c) !== '')) return;
    if (isDayHeaderRow(r)) { contextDay = parseDay(r.find(c => str(c))); return; }

    // Yolcular
    let pax = [];
    const multi = get(r, 'passengers', '\n');
    if (multi) pax = parsePassengerList(multi);
    const nameRaw = raw(r, 'name').map(str).join(' ');
    if (!pax.length && nameRaw) {
      const names = nameRaw.split(/\n+/).map(cleanName).filter(Boolean);
      const phones = get(r, 'phone', '\n').split(/\n|\s+\/\s+/).map(clean).filter(Boolean);
      pax = names.map((name, i) => ({ name, phone: phones[i] || '' }));
    } else if (pax.length === 1 && !pax[0].phone) {
      pax[0].phone = clean(get(r, 'phone'));
    }
    if (!pax.length) { if (r.filter(c => str(c)).length > 2) stats.skippedNoName++; return; }
    // Saati, uçuşu ve yeri olmayan yarım satırlar (liste altındaki notlar vb.)
    if (!raw(r, 'time').length && !raw(r, 'arrTime').length && !raw(r, 'flight').length
      && !raw(r, 'transfer').length && !raw(r, 'pickup').length && !raw(r, 'route').length) { stats.skippedIncomplete++; return; }
    stats.rows++;

    // Geliş ve gidiş aynı hücrede yazılıysa sadece geliş; sadece gidiş varsa karşılama yok
    const seg = splitArrival(get(r, 'flight', '\n'));
    if (seg && !seg.arrival) { stats.skippedNotAirport++; return; }

    // Tarih / saat
    const arrRaw = raw(r, 'arrTime')[0];
    const day = parseDay(raw(r, 'date')[0]) || (arrRaw != null && typeof arrRaw !== 'number' ? parseDay(arrRaw) : (arrRaw > 20000 ? parseDay(arrRaw) : null))
      || seg?.day || contextDay || opts.defaultDay;
    if (!parseDay(raw(r, 'date')[0]) && !contextDay && !seg?.day) stats.noDay++;
    const arrTime = parseTime(arrRaw) || seg?.time || null;
    const depTime = parseTime(raw(r, 'depTime')[0]);
    const time = parseTime(raw(r, 'time')[0]) || arrTime || '';

    // Yerler
    const [tFrom, tTo] = splitRoute(get(r, 'transfer', '\n'));
    const pickup = clean(get(r, 'pickup')) || clean(tFrom);
    let dest = clean(get(r, 'dest')) || clean(tTo);
    let destDetail = clean(get(r, 'destDetail'));
    if (dest.length > 40 && dest.includes(',')) {
      const i = dest.indexOf(',');
      destDetail ||= dest.slice(i + 1).trim();
      dest = dest.slice(0, i).trim();
    }
    const [rFrom, rTo] = splitRoute(get(r, 'route'));
    const routeOrigin = airportCode(rFrom) || (/^[A-Z]{3}$/.test(norm(rFrom).toUpperCase()) ? norm(rFrom).toUpperCase() : '');
    const routeDest = airportCode(rTo);
    const pickupCode = airportCode(pickup);

    let airport = '';
    let greeting;
    if (pickup) { greeting = isHomeAirport(pickupCode); airport = greeting ? pickupCode : ''; }
    else if (routeDest) { greeting = isHomeAirport(routeDest); airport = greeting ? routeDest : ''; }
    else if (seg?.airport) { greeting = isHomeAirport(seg.airport); airport = greeting ? seg.airport : ''; }
    else { greeting = true; airport = opts.homeAirport || 'IST'; }
    if (!greeting && opts.onlyAirport !== false) { stats.skippedNotAirport++; return; }

    // Uçuşlar
    const flights = seg ? seg.flights : parseFlights(get(r, 'flight', '\n'));
    let origin = routeOrigin || airportCode(get(r, 'origin')) || '';
    if (origin && isHomeAirport(origin) && !routeOrigin) origin = '';   // "İl: İST" yerel yolcu demek
    const units = flights.length
      ? flights.map(f => ({ key: f, flight: f, origin: flights.length === 1 ? origin : '', dest: airport || routeDest || '', dep: flights.length === 1 ? depTime || '' : '', arr: flights.length === 1 ? arrTime || '' : '' }))
      : (origin && arrTime ? [{ key: `${origin}-${airport || routeDest || 'IST'}-${arrTime.replace(':', '')}`, flight: '', origin, dest: airport || routeDest || 'IST', dep: depTime || '', arr: arrTime }] : []);

    const job = {
      day, time, airport: airport || '',
      pickup, pickupDetail: clean(get(r, 'pickupDetail')),
      dest, destDetail,
      vehicle: clean(get(r, 'vehicle')), plate: clean(get(r, 'plate')),
      driverName: clean(get(r, 'driver')), driverPhone: clean(get(r, 'driverPhone')),
      category: clean(get(r, 'category')), service: clean(get(r, 'service')),
      note: scrubNote(get(r, 'note', '\n')),
      units,
      pax: pax.map(p => ({ ...p, units: units.length === 1 || pax.length === 1 ? units.map(u => u.key) : [] })),
    };

    // Aynı araç/saat/yerdeki satırları tek işte birleştir
    const mkey = [day, time, job.airport, norm(dest).slice(0, 30), norm(job.vehicle).slice(0, 20), norm(job.plate), norm(job.driverName)].join('|');
    const prev = merged.get(mkey);
    if (!prev) { merged.set(mkey, job); return; }
    job.units.forEach(u => { if (!prev.units.some(x => x.key === u.key)) prev.units.push(u); });
    job.pax.forEach(p => { if (!prev.pax.some(x => norm(x.name) === norm(p.name))) prev.pax.push(p); });
    for (const k of ['note', 'category', 'service', 'vehicle', 'pickupDetail', 'destDetail']) {
      if (job[k] && !prev[k].includes(job[k])) prev[k] = [prev[k], job[k]].filter(Boolean).join(' · ');
    }
  });

  const jobs = [...merged.values()].map(j => {
    const pax = {};
    j.pax.forEach((p, i) => { pax['p' + i] = { name: p.name, phone: p.phone || '', units: p.units, order: i, status: 'bekliyor' }; });
    return { ...j, id: uid(), pax, assignee: '', createdAt: Date.now(), sig: signature(j.day, j.time, j.pax.map(p => p.name)) };
  }).sort((a, b) => (a.day + a.time).localeCompare(b.day + b.time));

  stats.jobs = jobs.length;
  stats.pax = jobs.reduce((s, j) => s + Object.keys(j.pax).length, 0);
  return { jobs, stats };
}

export function signature(day, time, names) {
  return [day, time, ...names.map(norm).sort()].join('|');
}
export function jobSignature(job) {
  return signature(job.day, job.time, Object.values(job.pax || {}).map(p => p.name));
}

/* ------------------------------------------------------------------ */
/*  Gruplu transfer listesi (Gelişler / Dönüşler)                      */
/*  Tarih satırı → (gün notu) → başlık (isim/NAME … Araç saati …)      */
/*  → araç grupları: alt alta yolcular, boş satırla ayrılır; araç      */
/*  saati/tipi grubun ilk satırında (birleştirilmiş hücre).            */
/* ------------------------------------------------------------------ */
const AIRPORT_NAME = { IST: 'İstanbul Havalimanı', SAW: 'Sabiha Gökçen Havalimanı' };
const hasHeader = (r, re) => (r || []).some(c => re.test(norm(c)));
const isGroupedHeader = r => hasHeader(r, /^(isim|name|ad)$/) && hasHeader(r, /^arac saati$/);

export function detectGrouped(rows) {
  return rows.slice(0, 40).some(isGroupedHeader);
}

export function buildGroupedJobs(rows, opts = {}) {
  const stats = { rows: 0, jobs: 0, pax: 0, skippedNotAirport: 0, skippedNoName: 0, skippedIncomplete: 0, noDay: 0, duplicates: [] };
  const jobs = [];
  let day = null, dayNote = '', col = null, group = [];

  const cell = (r, k) => (col[k] == null ? '' : str(r[col[k]]));
  // Saat hücresi: Excel sayı (0 = 00:00) ya da "16:40" metni
  const tm = (r, k) => { const v = col[k] == null ? '' : r[col[k]]; return v === 0 ? '00:00' : parseTime(v) || ''; };
  const distinct = r => [...new Set(r.map(str).filter(Boolean))];
  const dayOf = r => { const d = distinct(r); return d.length === 1 ? parseDay(d[0]) ?? parseDay(r.find(c => str(c))) : null; };

  const flush = () => {
    if (!group.length) return;
    const rs = group; group = [];
    const first = k => rs.map(r => cell(r, k)).find(Boolean) || '';
    const carTime = rs.map(r => tm(r, 'car')).find(Boolean) || '';
    const units = [], pax = [];
    let kind = '', airport = '', notes = [];
    for (const r of rs) {
      const name = clean(`${cell(r, 'first')} ${cell(r, 'last')}`);
      if (!name) continue;
      const rt = cell(r, 'route').toUpperCase().replace(/\s/g, '');
      const route = /^[A-Z]{3}-[A-Z]{3}$/.test(rt) ? rt : '';
      const [from, to] = route.split('-');
      const flightTxt = cell(r, 'flight');
      const code = parseFlights(flightTxt)[0] || '';
      if (flightTxt && !code && !notes.includes(flightTxt)) notes.push(flightTxt);   // uçuş sütununa yazılmış açıklama
      const dep = !!from && isHomeAirport(airportCode(from) || from) && !isHomeAirport(airportCode(to) || to);
      kind ||= dep ? 'donus' : route ? 'gelis' : 'transfer';
      if (!dep && to && isHomeAirport(to)) airport ||= to;
      let key = '';
      if (code) {
        const u = dep
          ? { key: code, flight: code, origin: from || '', dest: to || '', dep: tm(r, 'dep'), arr: '' }
          : { key: code, flight: code, origin: from || '', dest: to || '', dep: '', arr: tm(r, 'arr') };
        // Aynı uçuş koduna farklı parkur/saat yazılmışsa ayrı tut (Excel'deki gibi): TK1554-HAJ-1445
        const same = x => x.flight === code && x.origin === u.origin && x.dest === u.dest && x.dep === u.dep && x.arr === u.arr;
        const hit = units.find(same);
        if (hit) key = hit.key;
        else {
          if (units.some(x => x.key === code)) u.key = [code, dep ? u.dest : u.origin, (u.arr || u.dep).replace(':', '')].filter(Boolean).join('-');
          key = u.key;
          units.push(u);
        }
      }
      const prev = pax.find(p => norm(p.name) === norm(name));
      if (prev) { prev.phone ||= clean(cell(r, 'phone')); stats.duplicates.push(`${day} ${name}`); continue; }
      pax.push({ name, phone: clean(cell(r, 'phone')), units: key ? [key] : [], country: cell(r, 'country') });
      const n = cell(r, 'note');
      if (n && !notes.includes(n)) notes.push(n);
      stats.rows++;
    }
    if (!pax.length) return;

    // Gece yarısını geçen araç saati (iniş 23:30, araç 00:00): kart iniş saatinde kalsın
    let time = carTime;
    const arrs = units.map(u => u.arr).filter(Boolean).sort();
    if (kind === 'gelis' && carTime && arrs.length && carTime < arrs[0] && arrs[0] >= '20:00' && carTime <= '04:00') {
      notes.unshift(`Araç saati ${carTime} (ertesi gün)`);
      time = arrs[0];
    }
    if (!time) time = arrs[0] || units.map(u => u.dep).filter(Boolean).sort()[0] || '';
    if (dayNote) notes.push(dayNote);

    const pickupPoint = first('pickup');
    const countries = [...new Set(pax.map(p => p.country).filter(Boolean))];
    const job = {
      day: day || opts.defaultDay, time, kind,
      airport: kind === 'gelis' ? (airport || 'IST') : '',
      pickup: kind === 'donus' ? pickupPoint : kind === 'gelis' ? (airport || 'IST') : pickupPoint,
      pickupDetail: '',
      dest: kind === 'donus' ? ([...new Set(units.map(u => AIRPORT_NAME[u.origin] || u.origin))].join(' / ') || 'Havalimanı') : '',
      destDetail: '',
      vehicle: first('vehicle'), plate: '', driverName: '', driverPhone: '',
      category: countries.join(', '), service: kind === 'donus' ? 'Dönüş' : kind === 'gelis' ? 'Geliş' : 'Transfer',
      note: scrubNote(notes.join('\n')),
      units,
    };
    const multi = units.length > 1;
    const px = {};
    pax.forEach((p, i) => { px['p' + i] = { name: p.name, phone: p.phone, units: multi ? p.units : units.map(u => u.key), order: i, status: 'bekliyor' }; });
    jobs.push({ ...job, id: uid(), pax: px, assignee: '', createdAt: Date.now(), sig: signature(job.day, job.time, pax.map(p => p.name)) });
  };

  for (const r of rows) {
    const cells = (r || []).map(str);
    if (!cells.some(Boolean)) { flush(); continue; }
    const d = dayOf(r);
    if (d) { flush(); day = d; dayNote = ''; continue; }
    if (isGroupedHeader(r)) {
      flush();
      col = {};
      r.forEach((c, i) => {
        const n = norm(c);
        if (/^(isim|name|ad)$/.test(n)) col.first = i;
        else if (/^(soyisim|surname|soyad)$/.test(n)) col.last = i;
        else if (/telefon|phone/.test(n)) col.phone = i;
        else if (/ucus kodu|flight/.test(n)) col.flight = i;
        else if (/^parkur|route/.test(n)) col.route = i;
        else if (/inis saati|varis/.test(n)) col.arr = i;
        else if (/kalkis saati/.test(n)) col.dep = i;
        else if (/^arac saati/.test(n)) col.car = i;
        else if (/^arac tipi/.test(n)) col.vehicle = i;
        else if (/kalkis noktasi|alis noktasi/.test(n)) col.pickup = i;
      });
      col.country = 0;                                   // A: ülke (başlıksız)
      col.note = Math.max(...Object.values(col)) + 1;    // başlıklı son sütundan sonraki: not
      continue;
    }
    // Gün notu ("12.00-00.00 ... TAHSİS SPRINTER ... OLACAK") veya tırnak/ayırıcı satır.
    // Not başlık satırından önce de gelebilir (Dönüşler listesinin ilk günü).
    const filled = distinct(r);
    if (!col) {
      if (filled.length === 1 && filled[0].length > 12) dayNote = filled[0];
      continue;
    }
    if (!cell(r, 'first') || filled.length === 1) {
      flush();
      if (filled.length === 1 && filled[0].length > 12) dayNote = filled[0];
      continue;
    }
    group.push(r);
  }
  flush();

  jobs.sort((a, b) => (a.day + a.time).localeCompare(b.day + b.time));
  stats.jobs = jobs.length;
  stats.pax = jobs.reduce((s, j) => s + Object.keys(j.pax).length, 0);
  return { jobs, stats };
}

// Dosya adından kısa liste adı: "Transfer Listesi -Gelişler 2809.xlsx" -> "Transfer Listesi -Gelişler"
export function sourceLabel(fileName) {
  const s = String(fileName || '').normalize('NFC')
    .replace(/\.(xlsx?|csv|ods|png|jpe?g|webp|heic)$/i, '')
    .replace(/\(\d+\)/g, '').replace(/[\s_-]*\d{3,8}\s*$/, '').replace(/\s{2,}/g, ' ').trim();
  return /^yapıştırılan liste$|^liste$/i.test(s) ? '' : s.slice(0, 40);
}
