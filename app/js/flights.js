// Uçuş takibi: FlightAware / THY bağlantıları, durum & rötar hesabı, otomatik yoklama.
import { atDay, fmtTime } from './util.js';
import { isDomesticOrigin, isDomesticFlight, toIcao } from './airports.js';

// IATA havayolu kodu -> ICAO (FlightAware adresleri ICAO ile çalışır: THY57)
const AIRLINE_ICAO = {
  TK: 'THY', VF: 'TKJ', PC: 'PGT', XQ: 'SXS', AJ: 'AJA', LH: 'DLH', LX: 'SWR', OS: 'AUA', AF: 'AFR', KL: 'KLM',
  BA: 'BAW', EK: 'UAE', QR: 'QTR', EY: 'ETD', SV: 'SVA', MS: 'MSR', RJ: 'RJA', ME: 'MEA', A3: 'AEE', LO: 'LOT',
  AZ: 'ITY', IB: 'IBE', UX: 'AEA', SU: 'AFL', J2: 'AHY', HY: 'UZB', KC: 'KZR', FZ: 'FDB', G9: 'ABY', W6: 'WZZ',
  FR: 'RYR', U2: 'EZY', LY: 'ELY', UA: 'UAL', AA: 'AAL', DL: 'DAL', AC: 'ACA', CA: 'CCA', MU: 'CES', CZ: 'CSN',
  SQ: 'SIA', MH: 'MAS', KE: 'KAL', OZ: 'AAR', JL: 'JAL', NH: 'ANA', PK: 'PIA', AI: 'AIC', '6E': 'IGO', ET: 'ETH',
};

export const icaoIdent = f => {
  const m = String(f || '').match(/^([A-Z]{2}|[A-Z]\d|\d[A-Z])(\d{1,4}[A-Z]?)$/);
  return m && AIRLINE_ICAO[m[1]] ? AIRLINE_ICAO[m[1]] + m[2] : f;
};

export const DEFAULT_THY_URL = 'https://www.turkishairlines.com/tr-ir/ucak-bileti/ucus-durumu/';

export const flightDocId = (day, unit) => `${day}_${unit.key}`;

export function faUrl(ident, unit) {
  if (ident) return `https://www.flightaware.com/live/flight/${encodeURIComponent(icaoIdent(ident))}`;
  if (unit?.origin) return `https://www.flightaware.com/live/findflight?origin=${toIcao(unit.origin)}&destination=${toIcao(unit.dest || 'IST')}`;
  return 'https://www.flightaware.com/live/findflight/';
}

/* ------------------------------------------------------------------ */
/*  Durum hesaplama                                                    */
/* ------------------------------------------------------------------ */
// Renk sınıfları: gec (≥60 dk) > rotar (≥15 dk) > iptal > havada > planli > bilinmiyor ; indi
const RANK = { iptal: 6, gec: 5, rotar: 4, havada: 3, planli: 2, bilinmiyor: 1, indi: 0 };
export const STATE_LABEL = {
  iptal: 'İptal', gec: 'Büyük rötar', rotar: 'Rötarlı', havada: 'Havada', planli: 'Planlandı', bilinmiyor: 'Takip bekliyor', indi: 'İndi',
};

export function unitView(job, unit, rec, jobsUnits = 1) {
  const d = rec?.data?.found ? rec.data : null;
  const ident = rec?.ident || unit.flight || d?.ident || '';
  const sched = d?.sched_arr ? new Date(d.sched_arr)
    : atDay(job.day, unit.arr) || (jobsUnits === 1 ? atDay(job.day, job.time) : null);
  // Elle girilen yeni iniş saati (erken/rötar) canlı veri yoksa tahmini iniş sayılır
  const est = d?.est_arr ? new Date(d.est_arr) : rec?.manualEta || null;
  const act = d?.act_land ? new Date(d.act_land) : d?.act_gate ? new Date(d.act_gate) : null;
  let delay = d?.arr_delay_min ?? (est && sched ? Math.round((est - sched) / 60000) : null);
  if (delay != null && Math.abs(delay) > 24 * 60) delay = null;

  let state;
  if (d?.cancelled) state = 'iptal';
  else if (d?.diverted) state = 'iptal';
  else if (act) state = 'indi';
  else if (delay != null && delay >= 60) state = 'gec';
  else if ((delay != null && delay >= 15) || rec?.manualDelay) state = 'rotar';
  else if (d?.act_dep) state = 'havada';
  else if (d || rec?.manualEta) state = 'planli';
  else state = 'bilinmiyor';

  let label = STATE_LABEL[state];
  if (d?.diverted) label = 'Yön değiştirdi';
  if (state === 'indi') label = `İndi ${fmtTime(act)}`;
  else if ((state === 'gec' || state === 'rotar') && delay != null && delay > 0) label = `Rötar +${delay} dk`;
  else if (state === 'rotar' && rec?.manualDelay) label = 'Rötarlı (elle)';
  else if (state === 'havada' && delay != null && delay <= -5) label = `Havada · ${-delay} dk erken`;
  else if (state === 'planli' && !d && rec?.manualEta) label = delay != null && delay <= -1 ? `Erken ${-delay} dk` : 'Saat güncellendi';

  const originCode = d?.origin?.iata || unit.origin || '';
  const domestic = isDomesticOrigin(d?.origin?.icao || originCode) ?? isDomesticFlight(ident);

  return {
    key: unit.key, ident, unit, rec, data: d, state, label, delay,
    sched, est, act, eta: act || est || sched,
    origin: originCode, originName: d?.origin?.city || d?.origin?.name || '',
    domestic, progress: d?.progress ?? null,
    needsIdent: !ident, fetchedAt: rec?.fetchedAt || null, error: rec?.error || null,
  };
}

export function jobFlightState(views) {
  if (!views.length) return 'bilinmiyor';
  if (views.every(v => v.state === 'indi')) return 'indi';
  return views.filter(v => v.state !== 'indi').sort((a, b) => RANK[b.state] - RANK[a.state])[0].state;
}

// Çıkış kapısı: elle seçilmişse o; değilse Ayarlar'daki sabit kapı.
export function gateFor(views, job, settings) {
  const override = views.map(v => v.rec?.gate).find(Boolean);
  if (override) return { gate: override, manual: true };
  if (!job.airport) return { gate: '', manual: false };
  // Misafirlerin hepsi yabancı: kapı her iş için sabit (Ayarlar'dan değişir)
  return { gate: settings.gateIntl || '13', manual: false };
}

/* ------------------------------------------------------------------ */
/*  Worker (FlightAware AeroAPI vekili) çağrıları                     */
/* ------------------------------------------------------------------ */
async function call(cfg, path, params) {
  if (!cfg.workerUrl) throw Object.assign(new Error('Uçuş API adresi ayarlanmamış'), { code: 'no_worker' });
  const url = new URL(path, cfg.workerUrl.endsWith('/') ? cfg.workerUrl : cfg.workerUrl + '/');
  Object.entries(params).forEach(([k, v]) => v != null && v !== '' && url.searchParams.set(k, v));
  const r = await fetch(url, { headers: cfg.appToken ? { 'X-App-Token': cfg.appToken } : {} });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.message || body.error || 'HTTP ' + r.status), { code: body.error, usage: body.usage });
  return body;
}

export const fetchStatus = (cfg, ident, day, dest, fresh) =>
  call(cfg, 'flight', { ident, date: day, dest, fresh: fresh ? 1 : '' });
export const findFlight = (cfg, unit, day) =>
  call(cfg, 'find', { origin: unit.origin, dest: unit.dest || 'IST', date: day, arr: unit.arr, dep: unit.dep });
export const getUsage = cfg => call(cfg, 'usage', {});

/* ------------------------------------------------------------------ */
/*  Otomatik yoklama — API kredisini korumak için yalnızca "aktif"     */
/*  uçuşlar belirli aralıkla yenilenir. Sonuç ortak veritabanına       */
/*  yazılır; böylece 6 kişi aynı veriyi görür, tek sorgu yeter.        */
/* ------------------------------------------------------------------ */
export function pollDecision(view, jobDone, now, pollMin) {
  if (jobDone) return null;
  const rec = view.rec || {};
  const eta = view.eta?.getTime?.();
  const mins = eta ? (eta - now) / 60000 : null;
  if (rec.fetchingAt && now - rec.fetchingAt < 90 * 1000) return null;          // başka biri şu an sorguluyor

  if (view.needsIdent) {
    // Uçuş no yok: rota + saatten bir kez bulmayı dene
    if (rec.findAt || !view.unit.origin || !view.unit.arr) return null;
    if (mins != null && (mins > 36 * 60 || mins < -6 * 60)) return null;
    return 'find';
  }
  const d = view.data;
  if (d && (d.act_land || d.act_gate || d.cancelled)) return null;             // indi / iptal: bitti
  if (view.error === 'not_found' && rec.fetchedAt && now - rec.fetchedAt < 60 * 60000) return null;
  const inAir = d?.act_dep && !d?.act_land;
  const soon = mins != null && mins <= 180 && mins >= -120;
  const firstLook = !rec.fetchedAt && (mins == null || (mins <= 8 * 60 && mins >= -180));
  if (!(inAir || soon || firstLook)) return null;
  const every = (inAir && mins != null && mins < 45 ? Math.min(pollMin, 5) : pollMin) * 60000;
  if (rec.fetchedAt && now - rec.fetchedAt < every) return null;
  return 'status';
}
