// Karşılama — FlightAware AeroAPI vekili (Cloudflare Worker)
//
// Neden gerekli: AeroAPI anahtarı tarayıcıya konamaz (herkes görür) ve AeroAPI
// tarayıcıdan doğrudan çağrılamaz (CORS). Bu Worker anahtarı gizli tutar, sonuçları
// KV'de önbelleğe alır (6 kişi aynı uçuşu sorsa da tek sorgu gider) ve günlük
// sorgu sınırını uygular (kredi bitmesin).
//
// Ayarlar (Cloudflare panelinde):
//   Secret   AEROAPI_KEY   : FlightAware AeroAPI anahtarı   (zorunlu)
//   Secret   APP_TOKEN     : uygulamadaki config.js appToken ile aynı (önerilir)
//   Variable DAILY_LIMIT   : günlük en fazla AeroAPI sorgusu (vars. 200)
//   Variable CACHE_MIN     : uçuş durumu önbellek süresi, dk (vars. 8)
//   Variable ALLOWED_ORIGIN: uygulama adresi, ör. https://karsilama.pages.dev (vars. *)
//   KV binding KV          : önbellek + sayaç için KV namespace (zorunlu)
//
// Uç noktalar:
//   GET /flight?ident=TK57&date=2026-09-04&dest=IST[&fresh=1]  -> uçuş durumu
//   GET /find?origin=ESB&dest=IST&date=2026-09-02&arr=21:15&dep=19:55 -> uçuş no bul
//   GET /usage                                                  -> bugünkü sorgu sayısı

const AERO = 'https://aeroapi.flightaware.com/aeroapi';

const AIRLINE_ICAO = { TK: 'THY', VF: 'TKJ', PC: 'PGT', XQ: 'SXS', AJ: 'AJA' };
const TR_ICAO = {
  IST: 'LTFM', SAW: 'LTFJ', ESB: 'LTAC', ADB: 'LTBJ', AYT: 'LTAI', DLM: 'LTBS', BJV: 'LTFE', ADA: 'LTAF', COV: 'LTDB',
  GZT: 'LTAJ', TZX: 'LTCG', KYA: 'LTAN', ASR: 'LTAU', VAN: 'LTCI', DIY: 'LTCC', ERZ: 'LTCE', SZF: 'LTFH', MLX: 'LTAT',
  EZS: 'LTCA', EDO: 'LTFD', BAL: 'LTCJ', BGG: 'LTCU', CKZ: 'LTBH', DNZ: 'LTAY', ERC: 'LTCD', HTY: 'LTDA', IGD: 'LTCT',
  ISE: 'LTFC', KCM: 'LTCN', KSY: 'LTCF', KFS: 'LTAL', MQM: 'LTCR', MSR: 'LTCK', NAV: 'LTAZ', NOP: 'LTCM', OGU: 'LTCB',
  RZV: 'LTFO', GNY: 'LTCS', TEQ: 'LTBU', USQ: 'LTBO', VAS: 'LTAR', YEI: 'LTBR', AJI: 'LTCO', ADF: 'LTCP', KZR: 'LTBZ',
  AOE: 'LTBY', GZP: 'LTFG', NKT: 'LTCV', SXZ: 'LTCL', MZH: 'LTAP', TJK: 'LTAW', ONQ: 'LTAS', YKO: 'LTCW', BZI: 'LTBF',
};

export default {
  async fetch(req, env, ctx) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'X-App-Token',
      'Access-Control-Expose-Headers': 'X-Cache',
      'Vary': 'Origin',
    };
    const json = (body, status = 200, extra = {}) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors, ...extra } });

    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'GET') return json({ error: 'method' }, 405);

    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path === '/') return json({ ok: true, service: 'karsilama-flight-proxy' });

    if (env.APP_TOKEN && req.headers.get('X-App-Token') !== env.APP_TOKEN) return json({ error: 'unauthorized', message: 'Uygulama anahtarı (appToken) hatalı.' }, 401);
    if (!env.AEROAPI_KEY) return json({ error: 'no_key', message: 'Worker ayarlarında AEROAPI_KEY eksik.' }, 500);
    if (!env.KV) return json({ error: 'no_kv', message: 'Worker ayarlarında KV bağlantısı eksik.' }, 500);

    const limit = +(env.DAILY_LIMIT || 200);
    const usageKey = 'usage:' + dayIst(new Date());
    const readUsage = async () => ({ count: +((await env.KV.get(usageKey)) || 0), limit });

    try {
      if (path === '/usage') return json({ usage: await readUsage() });

      if (path === '/flight') {
        const ident = String(url.searchParams.get('ident') || '').toUpperCase().replace(/[\s-]/g, '');
        if (!/^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$/.test(ident)) return json({ error: 'bad_ident', message: 'Geçersiz uçuş no.' }, 400);
        const date = validDay(url.searchParams.get('date')) || dayIst(new Date());
        const dest = String(url.searchParams.get('dest') || '').toUpperCase();
        const fresh = url.searchParams.get('fresh') === '1';
        const cacheKey = `f:${ident}:${date}:${dest}`;

        const cached = await env.KV.get(cacheKey, 'json');
        if (cached && (!fresh || Date.now() - Date.parse(cached.fetched_at) < 60 * 1000)) {
          return json({ ...cached, usage: await readUsage() }, 200, { 'X-Cache': 'HIT' });
        }

        const usage = await readUsage();
        if (usage.count >= limit) return json({ error: 'limit', message: `Günlük sorgu sınırı (${limit}) doldu.`, usage }, 429);

        const now = Date.now();
        let start = Date.parse(shiftDay(date, -1) + 'T12:00:00Z');
        let end = Date.parse(shiftDay(date, 1) + 'T12:00:00Z');
        start = Math.max(start, now - 9 * 86400000);
        end = Math.min(end, now + 47 * 3600000);
        let body;
        if (end <= start) {
          body = { found: false, reason: 'range', message: 'Uçuş tarihi sorgulanabilir aralıkta değil (en fazla 2 gün ileri).' };
        } else {
          const aIdent = toIcaoIdent(ident);
          const q = `${AERO}/flights/${encodeURIComponent(aIdent)}?ident_type=designator&start=${iso(start)}&end=${iso(end)}`;
          const data = await aero(env, q);
          await bump(env, usageKey);
          const f = pickFlight(data.flights || [], date, dest);
          body = f ? simplify(f) : { found: false, reason: 'not_found', message: `${ident} için ${date} tarihinde uçuş bulunamadı.` };
        }
        body.fetched_at = new Date().toISOString();
        const done = body.found && (body.act_land || body.act_gate || body.cancelled);
        const ttl = Math.max(60, (done ? 360 : body.found ? +(env.CACHE_MIN || 8) : 30) * 60);
        ctx.waitUntil(env.KV.put(cacheKey, JSON.stringify(body), { expirationTtl: ttl }));
        return json({ ...body, usage: await readUsage() }, 200, { 'X-Cache': 'MISS' });
      }

      if (path === '/find') {
        const origin = String(url.searchParams.get('origin') || '').toUpperCase();
        const dest = String(url.searchParams.get('dest') || 'IST').toUpperCase();
        const date = validDay(url.searchParams.get('date'));
        const arr = url.searchParams.get('arr') || '';
        const dep = url.searchParams.get('dep') || '';
        if (!/^[A-Z]{3,4}$/.test(origin) || !date) return json({ error: 'bad_params', message: 'Kalkış havalimanı ve tarih gerekli.' }, 400);
        const cacheKey = `s:${origin}:${dest}:${date}`;

        let list = await env.KV.get(cacheKey, 'json');
        let hit = true;
        if (!list) {
          hit = false;
          const usage = await readUsage();
          if (usage.count >= limit) return json({ error: 'limit', message: `Günlük sorgu sınırı (${limit}) doldu.`, usage }, 429);
          const q = `${AERO}/schedules/${shiftDay(date, -1)}/${shiftDay(date, 1)}?origin=${TR_ICAO[origin] || origin}&destination=${TR_ICAO[dest] || dest}&include_codeshares=false&max_pages=2`;
          const data = await aero(env, q);
          await bump(env, usageKey);
          list = (data.scheduled || [])
            .filter(s => !s.actual_ident)
            .map(s => ({ ident: s.ident_iata || s.ident, ident_icao: s.ident_icao || s.ident, sched_dep: s.scheduled_out, sched_arr: s.scheduled_in }));
          ctx.waitUntil(env.KV.put(cacheKey, JSON.stringify(list), { expirationTtl: 12 * 3600 }));
        }

        // Liste saatine en yakın uçuşları sırala
        const arrT = arr ? Date.parse(`${date}T${arr}:00+03:00`) : null;
        let depT = dep ? Date.parse(`${date}T${dep}:00+03:00`) : null;
        if (depT && arrT && depT > arrT) depT -= 86400000;       // gece yarısını geçen uçuş
        const scored = list.map(s => {
          const da = arrT && s.sched_arr ? Math.abs(Date.parse(s.sched_arr) - arrT) / 60000 : Infinity;
          const dd = depT && s.sched_dep ? Math.abs(Date.parse(s.sched_dep) - depT) / 60000 : Infinity;
          return { ...s, diff_min: Math.round(Math.min(da, dd)) };
        }).sort((a, b) => a.diff_min - b.diff_min).slice(0, 6);
        const best = scored[0] && scored[0].diff_min <= 20 ? scored[0] : null;
        return json({ match: best, candidates: scored, usage: await readUsage() }, 200, { 'X-Cache': hit ? 'HIT' : 'MISS' });
      }

      return json({ error: 'not_found' }, 404);
    } catch (e) {
      return json({ error: e.code || 'upstream', message: e.message }, e.status || 502);
    }
  },
};

async function aero(env, url) {
  const r = await fetch(url, { headers: { 'x-apikey': env.AEROAPI_KEY, Accept: 'application/json' } });
  if (r.ok) return r.json();
  const text = await r.text();
  const err = new Error(
    r.status === 401 ? 'AeroAPI anahtarı geçersiz.' :
    r.status === 429 ? 'AeroAPI hız sınırı — biraz sonra tekrar dene.' :
    r.status === 404 ? 'Uçuş bulunamadı.' : `AeroAPI hatası ${r.status}: ${text.slice(0, 200)}`);
  err.code = r.status === 401 ? 'bad_key' : r.status === 429 ? 'rate' : r.status === 404 ? 'not_found' : 'upstream';
  err.status = r.status === 404 ? 404 : 502;
  throw err;
}

async function bump(env, key) {
  const n = +((await env.KV.get(key)) || 0) + 1;
  await env.KV.put(key, String(n), { expirationTtl: 3 * 86400 });
}

function pickFlight(flights, date, dest) {
  if (!flights.length) return null;
  const arrOf = f => f.scheduled_in || f.scheduled_on || f.estimated_in || f.estimated_on;
  const destOk = f => !dest || [f.destination?.code_iata, f.destination?.code, f.destination?.code_icao].includes(dest)
    || f.destination?.code_icao === TR_ICAO[dest];
  const target = Date.parse(date + 'T12:00:00+03:00');
  const ranked = flights
    .filter(f => arrOf(f))
    .map(f => ({ f, sameDay: dayIst(new Date(arrOf(f))) === date, destOk: destOk(f), dist: Math.abs(Date.parse(arrOf(f)) - target) }))
    .sort((a, b) => (b.sameDay - a.sameDay) || (b.destOk - a.destOk) || (a.dist - b.dist));
  const top = ranked[0];
  return top && (top.sameDay || top.dist < 36 * 3600000) ? top.f : null;
}

function simplify(f) {
  const ap = a => a ? { iata: a.code_iata || '', icao: a.code_icao || a.code || '', name: a.name || '', city: a.city || '' } : null;
  const min = s => (s == null ? null : Math.round(s / 60));
  return {
    found: true,
    ident: f.ident_iata || f.ident,
    ident_icao: f.ident_icao || f.ident,
    origin: ap(f.origin),
    destination: ap(f.destination),
    status: f.status || '',
    cancelled: !!f.cancelled,
    diverted: !!f.diverted,
    progress: f.progress_percent ?? null,
    sched_dep: f.scheduled_out || f.scheduled_off || null,
    est_dep: f.estimated_out || f.estimated_off || null,
    act_dep: f.actual_off || f.actual_out || null,
    sched_arr: f.scheduled_in || f.scheduled_on || null,
    est_arr: f.estimated_in || f.estimated_on || null,
    est_land: f.estimated_on || null,
    act_land: f.actual_on || null,
    act_gate: f.actual_in || null,
    arr_delay_min: min(f.arrival_delay),
    dep_delay_min: min(f.departure_delay),
    terminal: f.terminal_destination || '',
    gate: f.gate_destination || '',
    baggage: f.baggage_claim || '',
    aircraft: f.aircraft_type || '',
  };
}

function toIcaoIdent(ident) {
  const m = ident.match(/^([A-Z]{2}|[A-Z]\d|\d[A-Z])(\d{1,4}[A-Z]?)$/);
  return m && AIRLINE_ICAO[m[1]] ? AIRLINE_ICAO[m[1]] + m[2] : ident;
}
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayIst = d => dayFmt.format(d);
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const validDay = s => (/^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s : null);
function shiftDay(day, n) {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
