import cfg from '../config.js';
import { createStore, loginAt } from './store.js';
import {
  $, $$, esc, norm, icon, uid, debounce, todayStr, fmtTime, fmtDayLabel, atDay, relMinutes, untilText,
  parseFlights, waNumber,
} from './util.js';
import {
  unitView, jobFlightState, faUrl, flightDocId, fetchStatus, findFlight, getUsage, pollDecision,
  DEFAULT_THY_URL, STATE_LABEL,
} from './flights.js';
import { FIELDS, readFile, parsePaste, analyze, buildJobs, jobSignature, detectGrouped, buildGroupedJobs, sourceLabel } from './importer.js';

/* ================================================================== */
/*  Durum                                                              */
/* ================================================================== */
const DEFAULT_SETTINGS = {
  pollMin: 10,
  thyUrl: DEFAULT_THY_URL,
};
const GATE = '13';   // varsayılan çıkış kapısı (Ayarlar'dan ve her işte ayrı değiştirilebilir)
const gateOf = job => String(job.gate || S.settings.defaultGate || GATE);

// İşin adımları: sağ alttaki buton sıradakini gösterir, son adımda iş tamamlanır
const STAGES = [
  { key: 'aldim', btn: 'Yolcuyu aldım', label: 'Yolcu alındı', icon: 'user' },
  { key: 'otopark', btn: 'Otoparka indirdim', label: 'Otoparkta', icon: 'pin' },
  { key: 'arac', btn: 'Araca bindirdim', label: 'Araçta', icon: 'car' },
  { key: 'yolda', btn: 'Yola çıktılar', label: 'Yola çıktı', icon: 'check' },
];
const stageOf = job => Math.max(0, Math.min(STAGES.length, +job.stage || 0));

const S = {
  store: null,
  me: null,
  jobs: [],
  flights: {},
  settings: { ...DEFAULT_SETTINGS },
  day: null,
  filter: 'all',
  q: '',
  showDone: false,
  openJob: null,               // aynı anda tek kart açık
  sync: { fromCache: false, pending: false },
  usage: null,
  lookup: null,
  loaded: false,
};

/* ================================================================== */
/*  Başlat                                                             */
/* ================================================================== */
fillIcons(document);
boot();

async function boot() {
  try {
    S.store = await createStore(cfg);
  } catch (e) {
    $('#boot').innerHTML = `<p class="error">Bağlantı kurulamadı: ${esc(e.message)}</p><button class="btn" onclick="location.reload()">Tekrar dene</button>`;
    return;
  }
  S.me = S.store.me();
  $('#boot').classList.add('hidden');
  if (S.me) start(); else showLogin();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

function showLogin() {
  $('#login').classList.remove('hidden');
  const local = S.store.mode === 'local';
  $('#pin-row').classList.toggle('hidden', local || !S.store.needsTeam?.());
  $('#local-note').classList.toggle('hidden', !local);
  const f = $('#login-form');
  f.name.value = localStorage.getItem('karsilama.name') || '';
  f.onsubmit = async e => {
    e.preventDefault();
    const btn = f.querySelector('button');
    btn.disabled = true;
    $('#login-error').classList.add('hidden');
    try {
      S.me = await S.store.login(f.name.value.trim(), f.pin.value.trim());
      S.store.presence?.(S.me.name, { lastLogin: Date.now(), online: true });
      $('#login').classList.add('hidden');
      start();
    } catch (err) {
      $('#login-error').textContent = err.message;
      $('#login-error').classList.remove('hidden');
    } finally { btn.disabled = false; }
  };
}

let started = false;
function start() {
  $('#app').classList.remove('hidden');
  if (started) return;
  started = true;

  // Kim açık: sayfa görünürken 20 sn'de bir "buradayım" yaz; sekme gizlenince/kapanınca hemen "çıktım" yaz.
  // Ayarlarda loginResetAt varsa ondan önce isim girmiş cihazlar yeniden isim yazar (test girişlerini temizlemek için).
  let pinging = false;
  const resetAt = () => S.settings.loginResetAt || 0;
  const ping = () => { if (pinging && document.visibilityState === 'visible') S.store.presence?.(S.me?.name, { online: true }); };
  const away = () => { if (pinging) S.store.presence?.(S.me?.name, { online: false }); };
  S.store.onSettings(async s => {
    S.settings = { ...DEFAULT_SETTINGS, ...s };
    if (S.store.mode === 'firebase' && loginAt() < resetAt()) {
      await S.store.logout();
      localStorage.removeItem('karsilama.name');
      location.reload();
      return;
    }
    if (!pinging) { pinging = true; ping(); }
    renderUsers();
    renderSoon();
  });
  setInterval(ping, 20000);
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? ping() : away()));
  window.addEventListener('pagehide', away);
  setInterval(() => { if (document.visibilityState === 'visible') renderUsers(); }, 10000);
  S.store.onUsers?.(u => { S.allUsers = u; renderUsers(); });
  S.store.onJobs((jobs, meta) => {
    S.jobs = jobs;
    S.sync = meta || S.sync;
    if (!S.loaded) { S.loaded = true; S.day = pickDefaultDay(); }
    // Seçili günün işleri silindiyse o gün sekmesi kapansın, en yakın güne geç
    else if (S.day !== todayStr() && !jobs.some(j => j.day === S.day)) S.day = pickDefaultDay();
    renderSoon();
    schedulePoll();
  }, err => toast('Veri okunamadı: ' + err.message, 'error'));
  S.store.onFlights(f => {
    const prev = S.flights;
    S.flights = f;
    notifyChanges(prev, f);
    renderSoon();
  });

  bindUI();
  tickClock();
  setInterval(tickClock, 20000);
  setInterval(renderSoon, 60000);                 // "x dk önce" yazıları güncel kalsın
  setInterval(pollTick, 30000);
  window.addEventListener('online', renderSoon);
  window.addEventListener('offline', renderSoon);
  // Geri tuşuyla (bfcache) dönülünce ekranı tazele
  window.addEventListener('pageshow', e => { if (e.persisted) { ping(); renderSoon(); } });
  if (cfg.workerUrl) getUsage(cfg).then(r => { S.usage = r.usage; }).catch(() => {});
}

function pickDefaultDay() {
  const t = todayStr();
  const days = [...new Set(S.jobs.map(j => j.day))].sort();
  if (!days.length || days.includes(t)) return t;
  return days.find(d => d > t) || days[days.length - 1];
}

const ONLINE_MS = 60000;   // son 1 dk içinde "buradayım" yazan ve sayfayı kapatmayan = şu an açık
const isOnline = (u, now = Date.now()) => u.online !== false && now - (u.lastSeen || 0) < ONLINE_MS;
const initials = name => String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toLocaleUpperCase('tr');
const avatar = (name, cls = '') => `<span class="av ${cls}" style="--av:${sourceColor(name)}" aria-hidden="true">${esc(initials(name))}</span>`;

function renderUsers() {
  // Sıfırlamadan önceki (eski/test) girişleri gösterme
  S.users = (S.allUsers || []).filter(u => (u.lastLogin || u.lastSeen || 0) >= (S.settings.loginResetAt || 0));
  const el = $('#online');
  if (!el) return;
  const now = Date.now();
  const on = S.users.filter(u => isOnline(u, now))
    .sort((a, b) => (b.name === S.me?.name) - (a.name === S.me?.name) || a.name.localeCompare(b.name, 'tr'));
  el.innerHTML = `<span class="online-lbl"><i class="live"></i>Şu an açık <b>${on.length}</b></span>
    <span class="online-list">${on.map(u => `<span class="av-chip">${avatar(u.name)}<span>${esc(u.name)}${u.name === S.me?.name ? ' <small>(sen)</small>' : ''}</span></span>`).join('')
      || '<span class="muted small">Kimse yok</span>'}</span>
    <span class="online-all">Tümü ${icon('chev')}</span>`;
}

function openUsers() {
  const fmt = t => {
    if (!t) return '—';
    const d = new Date(t);
    return (todayStr() === d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }) ? '' : fmtDayLabel(d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' })).main + ' ') + fmtTime(d);
  };
  const now = Date.now();
  const list = [...(S.users || [])].sort((a, b) => isOnline(b, now) - isOnline(a, now) || b.lastSeen - a.lastSeen);
  openSheet({
    title: `Giriş yapanlar (${list.length})`,
    body: `<ul class="user-list">${list.map(u => {
      const on = isOnline(u, now);
      return `<li class="${on ? 'on' : ''}">${avatar(u.name)}<div><span><b>${esc(u.name)}</b>${u.name === S.me?.name ? ' <span class="muted small">(sen)</span>' : ''}</span>
        <small>${on ? 'Şu an açık' : 'Son görülme ' + esc(fmt(u.lastSeen))}${u.lastLogin ? ' · giriş ' + esc(fmt(u.lastLogin)) : ''}${u.device ? ' · ' + esc(u.device) : ''}</small></div></li>`;
    }).join('') || '<p class="muted">Henüz kimse yok.</p>'}</ul>
      <p class="muted small">Yeşil: şu an siteyi açık tutanlar. Sekmeyi kapatan hemen listeden düşer. Liste canlı güncellenir.</p>`,
  });
}

function tickClock() {
  $('#clock').textContent = fmtTime(new Date());
}

/* ================================================================== */
/*  Hesaplanan görünüm                                                 */
/* ================================================================== */
const paxList = job => Object.entries(job.pax || {})
  .filter(([, p]) => p && !p.removed)
  .map(([id, p]) => ({ id, ...p }))
  .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

function viewJob(job) {
  const units = job.units || [];
  const views = units.map(u => {
    const rec = S.flights[flightDocId(job.day, u)];
    const manual = { ...(job.manualDelay && { manualDelay: true }), ...(job.etaManual && { manualEta: new Date(job.etaManual) }) };
    return unitView(job, u, Object.keys(manual).length ? { ...(rec || {}), ...manual } : rec, units.length);
  });
  const pax = paxList(job);
  const done = stageOf(job) >= STAGES.length;
  let state = jobFlightState(views);
  if (!views.length && job.manualDelay) state = 'rotar';
  const etas = views.map(v => v.eta).filter(Boolean);
  const planned = atDay(job.day, job.time);
  const eta = etas.length ? new Date(Math.max(...etas.map(d => d.getTime()))) : job.etaManual ? new Date(job.etaManual) : planned;
  return { job, views, pax, done, state, eta, planned, gate: gateOf(job) };
}

function matchesQuery(v, q) {
  if (!q) return true;
  const hay = norm([
    ...v.pax.map(p => p.name + ' ' + p.phone), ...v.views.map(x => x.ident + ' ' + x.origin),
    v.job.plate, v.job.driverName, v.job.dest, v.job.category, v.job.assignee,
  ].join(' '));
  const qq = norm(q);
  return hay.includes(qq) || hay.replace(/\s/g, '').includes(qq.replace(/\s/g, ''));
}

function passesFilter(v, key = S.filter) {
  const now = Date.now();
  switch (key) {
    case 'mine': return v.job.assignee === S.me?.name;
    case 'free': return !v.job.assignee;
    case 'soon': return v.eta && (v.eta - now) / 60000 <= 120 && (v.eta - now) / 60000 >= -180;
    case 'delayed': return v.state === 'rotar' || v.state === 'gec' || v.state === 'iptal';
    case 'nocar': return !hasCar(v.job);
    default: return true;
  }
}

/* ================================================================== */
/*  Çizim                                                              */
/* ================================================================== */
function render() {
  if (!started || !S.day) return;
  renderSync();
  renderDays();

  const all = S.jobs.filter(j => j.day === S.day).map(viewJob);

  const visible = all.filter(v => matchesQuery(v, S.q) && passesFilter(v));
  const byEta = (a, b) => (a.eta?.getTime() ?? Infinity) - (b.eta?.getTime() ?? Infinity) || (a.job.time || '').localeCompare(b.job.time || '');
  const active = visible.filter(v => !v.done).sort(byEta);
  const done = visible.filter(v => v.done).sort(byEta);

  renderFilters(all);
  renderLookup();
  renderBanner();

  const list = $('#list');
  if (!S.jobs.length) {
    list.innerHTML = emptyState('Henüz liste yok', 'Sana gelen Excel listesini yükle veya kopyalayıp yapıştır. Havalimanından alınacak yolcular otomatik ayrılır.', true);
    return;
  }
  if (!all.length) {
    list.innerHTML = emptyState('Bu günde iş yok', 'Başka bir gün seç ya da yeni liste ekle.', true);
    return;
  }
  let html = renderSummary(all);
  if (!active.length && !done.length) html += emptyState('Eşleşen iş yok', 'Arama veya filtreyi değiştir.');
  else if (!active.length) html += emptyState('Bu günün bütün işleri bitti 🎉', 'Tamamlananlar aşağıda.');
  html += `<div class="grid">${active.map(renderJob).join('')}</div>`;
  if (done.length) {
    html += `<details class="done-sec" ${S.showDone ? 'open' : ''}><summary data-action="toggle-done">${icon('check')} Tamamlananlar <span class="count">${done.length}</span></summary>
      <div class="grid">${done.map(renderJob).join('')}</div></details>`;
  }
  list.innerHTML = html;
}

// Canlı güncellemeler art arda gelir: hepsini tek çizimde topla, sayfa görünmüyorken hiç çizme
let renderQueued = false;
function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  const run = () => { renderQueued = false; render(); };
  if (document.visibilityState === 'hidden') { renderPending = true; renderQueued = false; return; }
  requestAnimationFrame(run);
}
let renderPending = false;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && renderPending) { renderPending = false; renderSoon(); }
});



const hasCar = job => !!(job.plate || job.driverName);

// Günün özeti: kaç iş/yolcu kaldı, kaç iş bitti, kaç işe araç atanmadı
function renderSummary(all) {
  const active = all.filter(v => !v.done);
  const noCar = active.filter(v => !hasCar(v.job)).length;
  const paxLeft = active.reduce((s, v) => s + v.pax.length, 0);
  const tile = (n, label, cls = '', filter = '') => filter
    ? `<button class="sum-tile ${cls} ${filter !== 'all' && S.filter === filter ? 'on' : ''}" data-action="filter" data-filter="${filter}"><b>${n}</b><span>${label}</span></button>`
    : `<div class="sum-tile ${cls}"><b>${n}</b><span>${label}</span></div>`;
  return `<div class="summary">
    ${tile(active.length, 'Bekleyen iş', '', 'all')}
    ${tile(paxLeft, 'Yolcu')}
    ${tile(all.length - active.length, 'Tamamlanan', 'ok')}
    ${tile(noCar || (active.length ? '✓' : '–'), noCar ? 'Araç atanmadı' : 'Araçlar tamam', noCar ? 'warn' : 'ok', noCar ? 'nocar' : '')}
  </div>`;
}

function emptyState(title, text, withButton) {
  return `<div class="empty">
    <div class="empty-ic">${icon('plane')}</div>
    <h2>${esc(title)}</h2><p>${esc(text)}</p>
    ${withButton ? `<div class="row-btns center"><button class="btn primary" data-action="new-job">${icon('plus')} Yeni iş</button><button class="btn" data-action="open-import">${icon('upload')} Liste ekle</button></div>` : ''}
  </div>`;
}

function renderSync() {
  const el = $('#sync');
  let cls = 'ok', txt = 'Canlı';
  if (S.store.mode === 'local') { cls = 'local'; txt = 'Yerel mod'; }
  else if (!navigator.onLine || S.sync.fromCache) { cls = 'off'; txt = 'Çevrimdışı'; }
  else if (S.sync.pending) { cls = 'pending'; txt = 'Kaydediliyor…'; }
  el.className = 'sync ' + cls;
  el.textContent = txt;
}

function renderDays() {
  const t = todayStr();
  const days = [...new Set([...S.jobs.map(j => j.day), t])].filter(Boolean).sort();
  const counts = {};
  S.jobs.forEach(j => {
    if (stageOf(j) < STAGES.length) counts[j.day] = (counts[j.day] || 0) + paxList(j).length;
  });
  $('#days').innerHTML = days.map(d => {
    const { main, sub } = fmtDayLabel(d);
    return `<button class="day ${d === S.day ? 'on' : ''} ${d === t ? 'today' : ''}" data-action="day" data-day="${d}">
      <span class="d-sub">${esc(sub)}</span><span class="d-main">${esc(main)}</span>
      ${counts[d] ? `<span class="d-count">${counts[d]}</span>` : ''}
    </button>`;
  }).join('');
  const on = $('#days .day.on');
  if (on && !renderDays.scrolled) { on.scrollIntoView({ inline: 'center', block: 'nearest' }); renderDays.scrolled = true; }
}

function renderFilters(all) {
  const count = k => all.filter(v => !v.done && passesFilter(v, k)).length;
  const f = [['all', 'Tümü'], ['soon', 'Yaklaşan'], ['delayed', 'Rötarlı'], ['nocar', 'Araçsız'], ['mine', 'Benimkiler'], ['free', 'Sahipsiz']];
  $('#filters').innerHTML = f.map(([k, l]) => {
    const n = count(k);
    const warnable = k === 'delayed' || k === 'nocar';
    if (warnable && !n && S.filter !== k) return '';
    return `<button class="chip ${S.filter === k ? 'on' : ''} ${warnable && n ? 'warn' : ''}" data-action="filter" data-filter="${k}">${l}<span class="n">${n}</span></button>`;
  }).join('');
}

function renderBanner() {
  const b = $('#banner');
  const msgs = [];
  if (S.usage && S.usage.count >= S.usage.limit) msgs.push({ text: `Bugünkü uçuş sorgu sınırı doldu (${S.usage.count}/${S.usage.limit}). Otomatik yenileme yarın sabaha kadar durdu, butonlarla takip et.` });
  b.innerHTML = msgs.map(m => `<div class="banner ${m.info ? 'info' : ''}">${icon(m.info ? 'plane' : 'alert')}<span>${m.text}</span>
    ${m.info ? `<button class="icon-btn sm ghost" data-action="hide-info" aria-label="Kapat">${icon('x')}</button>` : ''}</div>`).join('');
}

function renderLookup() {
  const el = $('#lookup');
  const code = parseFlights(S.q)[0];
  const looksFlight = code && /^\s*[A-Za-z0-9]{2}\s?\d{1,4}\s*$/.test(S.q);
  if (!looksFlight && !S.lookup) { el.innerHTML = ''; return; }
  const L = S.lookup && S.lookup.ident === code ? S.lookup : null;
  let body = '';
  if (L?.loading) body = `<div class="lk-row muted"><div class="spinner sm"></div> Sorgulanıyor…</div>`;
  else if (L?.error) body = `<div class="lk-row error">${esc(L.error)}</div>`;
  else if (L?.data) {
    const d = L.data;
    if (!d.found) body = `<div class="lk-row muted">${esc(d.message || 'Uçuş bulunamadı.')}</div>`;
    else {
      const v = unitView({ day: S.day, time: '' }, { key: code, flight: code }, { data: d, ident: code });
      body = `<div class="lk-grid">
        <div><small>Rota</small><b>${esc(d.origin?.iata || '')} → ${esc(d.destination?.iata || '')}</b><span class="muted">${esc(d.origin?.city || '')}</span></div>
        <div><small>Kalkış</small><b>${fmtTime(d.act_dep || d.est_dep || d.sched_dep)}</b><span class="muted">${d.act_dep ? 'kalktı' : 'planlanan ' + fmtTime(d.sched_dep)}</span></div>
        <div><small>İniş</small><b>${fmtTime(v.eta)}</b><span class="muted">planlanan ${fmtTime(d.sched_arr)}</span></div>
        <div><small>Durum</small><span class="badge st-${v.state}">${esc(v.label)}</span></div>
      </div>`;
    }
  }
  el.innerHTML = `<div class="lookup card">
    <div class="lk-head">
      <div><b>${icon('plane')} ${esc(code)}</b> <span class="muted">uçuş sorgusu</span></div>
      <div class="lk-actions">
        ${cfg.workerUrl ? `<button class="btn sm" data-action="lookup" data-ident="${esc(code)}">${icon('refresh')} Canlı sorgula</button>` : ''}
        <a class="btn sm fa" href="${faUrl(code)}" data-action="ext" target="${EXT_TAB}">FlightAware ${icon('ext')}</a>
        <button class="btn sm thy" data-action="thy" data-ident="${esc(code)}">THY ${icon('ext')}</button>
      </div>
    </div>${body}</div>`;
}

// Aynı uçuş kodu işte birden çok parkurla geçiyorsa (Excel'de öyle yazılmış) yanına parkuru ekle
const unitTitle = (job, u, short) => {
  if (!u.ident) return `${u.origin || '?'} → ${u.unit.dest || job.airport || 'IST'}`;
  const twin = !short && (job.units || []).filter(x => x.flight && x.flight === u.unit.flight).length > 1;
  return twin ? `${u.ident} · ${u.unit.dep && !u.unit.arr ? u.unit.dest : u.unit.origin}` : u.ident;
};

function renderJob(v) {
  const { job, views, pax, done, state, eta, planned, gate } = v;
  const open = S.openJob === job.id;
  const mine = job.assignee && job.assignee === S.me?.name;
  const quiet = state === 'bilinmiyor' || (!cfg.workerUrl && state === 'planli' && !job.etaManual);
  const stateLabel = done ? 'Tamamlandı' : views.length === 1 ? views[0].label : STATE_LABEL[state];
  const place = s => String(s || '').split(',')[0].trim();
  const src = job.source ? `<span class="tag src" style="--src:${sourceColor(job.source)}">${esc(job.source)}</span>` : '';
  const kindTag = job.kind === 'donus' ? '<span class="tag kind-donus">Dönüş</span>' : '';
  const title = views.length ? [...new Set(views.map(u => unitTitle(job, u, true)))].join(' + ')
    : [place(job.pickup), place(job.dest)].filter(Boolean).join(' → ') || job.service || 'Transfer';
  const from = job.kind === 'donus' ? [...new Set((job.units || []).map(u => u.dest).filter(Boolean))].map(d => '→ ' + d).join(' ')
    : views.length === 1 && views[0].ident ? (views[0].originName || views[0].origin) : '';
  // Uçuşun iniş saati biliniyorsa kart iniş saatini gösterir; job.time araç saatidir
  const hasArr = (job.units || []).some(u => u.arr);
  const sub = job.kind === 'donus' ? 'araç'
    : planned && eta && Math.abs(eta - planned) > 60000 ? `${hasArr ? 'araç' : 'plan'} ${fmtTime(planned)}` : '';
  const here = pax.filter(p => p.here).length;
  const atts = attList(job);
  const cls = `job st-${done ? 'tamam' : state} ${open ? 'open' : 'closed'} ${done ? 'is-done' : ''} ${mine ? 'is-mine' : ''} ${job.source ? 'has-src' : ''}`;

  const head = `<div class="job-head" data-action="toggle-job" data-job="${job.id}" role="button" aria-expanded="${open}">
      <div class="job-time" data-action="eta" data-job="${job.id}" role="button" title="İniş saatini güncelle"><b>${eta ? fmtTime(eta) : esc(job.time || '—')}</b>${sub ? `<small>${sub}</small>` : ''}</div>
      <div class="job-title">
        <div class="jt-1">${kindTag}<b>${esc(title)}</b>${!views.length && job.service ? `<span class="tag">${esc(job.service)}</span>` : ''}${from ? `<span>${esc(from)}</span>` : ''}${job.airport && job.airport !== 'IST' ? `<span class="tag strong">${esc(job.airport)}</span>` : ''}</div>
        <div class="jt-2">
          ${done || !quiet ? `<span class="badge st-${done ? 'tamam' : state}">${esc(stateLabel)}</span>` : ''}
          <span>${pax.length} yolcu</span>${here && !done ? `<span class="here-count ${here === pax.length ? 'all' : ''}">${icon('check')}${here}/${pax.length} alındı</span>` : ''}
          ${!done && eta ? `<span class="rel">${untilText(eta)}</span>` : ''}
          ${src}
        </div>
      </div>
      <button class="gate ${job.gate ? 'set' : ''}" data-action="gate" data-job="${job.id}" title="Kapıyı değiştir" aria-label="Çıkış kapısı ${esc(gate)}, değiştir"><small>Kapı</small><b>${esc(gate)}</b></button>
    </div>`;

  const foot = `<div class="job-foot">
      <button class="btn owner ${mine ? 'mine' : ''} ${job.assignee ? '' : 'free'}" data-action="claim" data-job="${job.id}" title="İşi alan kişi">
        ${job.assignee ? `${avatar(job.assignee, 'sm')}<span>${esc(job.assignee)}</span>` : `${icon('user')}<span>İşi al</span>`}</button>
      ${done ? `<span class="done-pill">${icon('check')} Tamamlandı</span>`
        : `<button class="btn step-btn ${stageOf(job) === STAGES.length - 1 ? 'last' : ''}" data-action="stage-next" data-job="${job.id}">${icon(STAGES[stageOf(job)].icon)} ${STAGES[stageOf(job)].btn}</button>`}
      <button class="icon-btn" data-action="job-menu" data-job="${job.id}" aria-label="Diğer işlemler">${icon('more')}</button>
    </div>`;

  if (!open) {
    return `<article class="${cls}" ${job.source ? `style="--src:${sourceColor(job.source)}"` : ''} data-job="${job.id}">
      ${head}
      <div class="peek" data-action="toggle-job" data-job="${job.id}">
        <div class="peek-pax">${pax.map(p => `<button class="pp ${p.here ? 'on' : ''}" data-action="pax-here" data-job="${job.id}" data-pax="${p.id}" aria-pressed="${!!p.here}" title="${p.here ? 'Alındı, geri almak için dokun' : 'Yanımda: işaretle'}">${p.here ? icon('check') : ''}${esc(p.name)}</button>`).join('')}</div>
        ${job.dest || job.pickupDetail ? `<div class="peek-dest">${icon('hotel')}<span>${job.pickupDetail ? `<em>${esc(job.pickupDetail)}</em> → ` : ''}${esc(job.dest || '—')}</span></div>` : ''}
        ${hasCar(job) ? `<div class="peek-car">${icon('car')}${job.plate ? `<span class="plate">${esc(job.plate)}</span>` : ''}<span>${esc(job.driverName || '')}</span>${atts.length ? `<span class="att-n">${icon('image')}${atts.length}</span>` : ''}</div>`
          : done ? '' : `<div class="peek-car none">${icon('car')}<span>Araç atanmadı</span><button class="link" data-action="assign-car" data-job="${job.id}">Araç ata</button></div>`}
      </div>
      ${stageOf(job) ? renderStages(job) : ''}
      ${foot}
      <button class="peek-more" data-action="toggle-job" data-job="${job.id}">${icon('chev')} Detaylar</button>
    </article>`;
  }

  const flights = views.length ? views.map(u => renderUnit(job, u)).join('')
    : `<div class="fl-row"><div class="fl-info muted">Uçuş no yok</div><div class="fl-btns"><button class="btn sm" data-action="add-unit" data-job="${job.id}">${icon('plus')} Uçuş ekle</button></div></div>`;

  const driver = [job.plate && `<span class="plate">${esc(job.plate)}</span>`, job.driverName && `<span>${esc(job.driverName)}</span>`, job.vehicle && `<span class="muted">${esc(job.vehicle)}</span>`].filter(Boolean).join('');
  const info = [
    driver ? `<div class="info-row">${icon('car')}<div class="info-main">${driver}</div><button class="icon-btn sm ghost" data-action="assign-car" data-job="${job.id}" aria-label="Aracı değiştir">${icon('edit')}</button>${job.driverPhone ? waCall(job.driverPhone, 'Şoför') : ''}</div>`
      : `<div class="info-row warn">${icon('car')}<div class="info-main"><span>Araç atanmadı</span></div><button class="btn sm" data-action="assign-car" data-job="${job.id}">${icon('plus')} Araç ata</button></div>`,
    `<button class="info-row edit" data-action="edit-job" data-job="${job.id}" data-focus="dest">${icon('hotel')}<div class="info-main">${job.dest ? `<span>${esc(job.dest)}${job.destDetail ? ` · ${esc(job.destDetail)}` : ''}</span>` : '<span class="muted">Otel / adres ekle</span>'}</div>${icon('edit', 'pen')}</button>`,
    !job.airport && job.pickup && `<button class="info-row edit" data-action="edit-job" data-job="${job.id}" data-focus="when">${icon('pin')}<div class="info-main"><span>Alış: ${esc(job.pickup)}</span></div>${icon('edit', 'pen')}</button>`,
    `<button class="info-row edit" data-action="edit-job" data-job="${job.id}" data-focus="when">${icon('pin')}<div class="info-main"><span>Karşılama: ${esc(job.airport ? job.airport + ' ' : '')}${esc(job.pickupDetail || '')} · Kapı ${esc(gateOf(job))}</span></div>${icon('edit', 'pen')}</button>`,
    `<button class="info-row edit note" data-action="edit-job" data-job="${job.id}" data-focus="note">${icon('edit')}<div class="info-main">${job.note ? `<span>${esc(job.note)}</span>` : '<span class="muted">Not ekle</span>'}</div>${icon('edit', 'pen')}</button>`,
  ].filter(Boolean).join('');

  return `<article class="${cls}" ${job.source ? `style="--src:${sourceColor(job.source)}"` : ''} data-job="${job.id}">
    ${head}
    <div class="flights">${flights}</div>
    <ul class="pax-list">${pax.map(p => renderPax(job, v, p)).join('')}</ul>
    <div class="pax-add"><button class="link small" data-action="edit-job" data-job="${job.id}" data-focus="pax">${icon('plus')} Yolcu ekle / düzenle</button></div>
    ${info ? `<div class="job-info">${info}</div>` : ''}
    <div class="att-row">${atts.map(a => `<button class="att" data-action="view-img" data-job="${job.id}" data-img="${a.id}" aria-label="Görseli aç"><img src="${a.thumb}" alt="" loading="lazy"></button>`).join('')}
      <button class="att add" data-action="add-img" data-job="${job.id}">${icon('camera')}<span>${atts.length ? 'Görsel ekle' : 'Ekran görüntüsü / görsel ekle'}</span></button></div>
    ${renderStages(job)}
    <div class="edit-all"><button class="btn sm" data-action="edit-job" data-job="${job.id}">${icon('edit')} Bu işin bütün bilgilerini düzenle</button></div>
    ${foot}
    <button class="peek-more up" data-action="toggle-job" data-job="${job.id}">${icon('chev')} Kapat</button>
  </article>`;
}

// 4 adım: yapılanlar dolu, sıradaki vurgulu; her adımda saat ve kim bastı
function renderStages(job) {
  const n = stageOf(job);
  return `<ol class="steps" aria-label="İş adımları">${STAGES.map((s, i) => {
    const log = job.stageLog?.[s.key];
    const st = i < n ? 'done' : i === n ? 'cur' : '';
    return `<li class="${st}"><span class="dot">${i < n ? icon('check') : i + 1}</span><b>${esc(s.label)}</b>
      <small>${i < n && log ? `${fmtTime(new Date(log.at))} · ${esc(String(log.by || '').split(' ')[0])}` : '&nbsp;'}</small></li>`;
  }).join('')}</ol>${n ? `<button class="undo-link steps-undo" data-action="stage-back" data-job="${job.id}">${icon('undo')} Son adımı geri al</button>` : ''}`;
}

// WhatsApp'tan ara: sohbet açılır, üstteki telefon simgesiyle aranır (WhatsApp doğrudan arama linki vermiyor)
function waCall(phone, who) {
  const n = waNumber(phone);
  if (!n) return `<span class="btn sm wa-call off" title="Telefon yok">${icon('wa')} Ara</span>`;
  return `<a class="btn sm wa-call" href="${waHref(n)}" ${isPhone ? '' : `target="${EXT_TAB}"`} data-wa="${esc(who)}" title="${esc(who)}: WhatsApp'tan ara (+${n})">${icon('wa')} Ara</a>`;
}

// Liste kaynağına sabit renk (aynı ad hep aynı renk)
const SRC_COLORS = ['#ec4899', '#eab308', '#14b8a6', '#a855f7', '#6366f1', '#0ea5e9', '#84cc16'];
function sourceColor(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return SRC_COLORS[h % SRC_COLORS.length];
}

function renderUnit(job, u) {
  const t = [];
  if (u.unit.dep && !u.unit.arr) t.push(`Kalkış <b>${esc(u.unit.dep)}</b>${u.unit.dest ? ` → ${esc(u.unit.dest)}` : ''}`);
  else if (u.sched) t.push(`Plan ${fmtTime(u.sched)}`);
  if (u.est && !u.act && Math.abs(u.est - (u.sched || 0)) > 60000) t.push(`<b>Tahmini ${fmtTime(u.est)}</b>`);
  if (u.act) t.push(`<b>İndi ${fmtTime(u.act)}</b>`);
  else if (u.data?.act_dep) t.push(`Kalktı ${fmtTime(u.data.act_dep)}`);
  if (u.data?.baggage) t.push(`Bagaj ${esc(u.data.baggage)}`);
  let hint = '';
  if (u.needsIdent) {
    const cands = (u.rec?.candidates || []).slice(0, 3);
    hint = `<div class="fl-hint">Uçuş no yok ·
      ${cands.map(c => `<button class="link" data-action="set-ident" data-job="${job.id}" data-key="${esc(u.key)}" data-ident="${esc(c.ident)}">${esc(c.ident)} ${fmtTime(c.sched_arr)}?</button>`).join(' ')}
      <button class="link" data-action="edit-ident" data-job="${job.id}" data-key="${esc(u.key)}">elle gir</button></div>`;
  }
  const err = u.error && u.error !== 'no_match' ? `<div class="fl-hint error">${esc(u.rec?.errorMsg || u.error)}</div>` : '';
  const progress = u.data?.act_dep && !u.act ? `<div class="progress"><i style="width:${Math.max(4, Math.min(100, u.progress ?? 0))}%"></i></div>` : '';
  return `<div class="fl-row st-${u.state}">
    <div class="fl-info">
      <div class="fl-1">${job.units.length > 1 ? `<b>${esc(unitTitle(job, u))}</b>` : ''}<span>${t.join(' · ') || '&nbsp;'}</span></div>
      ${progress}${hint}${err}
    </div>
    <div class="fl-btns">
      <a class="btn sm fa" href="${faUrl(u.ident, u.unit)}" data-action="ext" target="${EXT_TAB}">FlightAware ${icon('ext')}</a>
      <button class="btn sm thy" data-action="thy" data-ident="${esc(u.ident)}">THY ${icon('ext')}</button>
      <button class="icon-btn sm" data-action="edit-unit" data-job="${job.id}" data-key="${esc(u.key)}" aria-label="Uçuş no değiştir" title="Uçuş no değiştir">${icon('edit')}</button>
      ${cfg.workerUrl && u.ident ? `<button class="icon-btn sm" data-action="refresh-unit" data-job="${job.id}" data-key="${esc(u.key)}" aria-label="Yenile">${icon('refresh')}</button>` : ''}
    </div>
  </div>`;
}

function renderPax(job, v, p) {
  const unitTag = v.views.length > 1 && p.units?.length === 1 ? v.views.find(x => x.key === p.units[0]) : null;
  return `<li class="pax ${p.here ? 'is-here' : ''}">
    ${avatar(p.name, 'pax-av')}
    <div class="pax-info" data-action="pax-menu" data-job="${job.id}" data-pax="${p.id}" role="button">
      <div class="pax-name">${esc(p.name)}</div>
      <div class="pax-sub">${unitTag ? `<span class="tag xs">${esc(unitTitle(job, unitTag))}</span>` : ''}${p.phone ? `<span>${esc(p.phone)}</span>` : '<span>Telefon yok</span>'}</div>
    </div>
    <button class="btn sm here-btn ${p.here ? 'on' : ''}" data-action="pax-here" data-job="${job.id}" data-pax="${p.id}" aria-pressed="${!!p.here}"
      title="${p.here ? `${esc(p.here.by || '')} ${p.here.at ? fmtTime(new Date(p.here.at)) : ''} · geri almak için bas` : 'Yolcu yanımda'}">${p.here ? `${icon('check')} Alındı` : 'Aldım'}</button>
    ${waCall(p.phone, p.name)}
  </li>`;
}

/* ================================================================== */
/*  Olaylar                                                            */
/* ================================================================== */
function bindUI() {
  const onQ = debounce(v => { S.q = v; if (S.lookup && S.lookup.ident !== parseFlights(v)[0]) S.lookup = null; render(); }, 150);
  $('#q').addEventListener('input', e => onQ(e.target.value));
  $('#q').addEventListener('keydown', e => {
    const code = parseFlights(e.target.value)[0];
    if (e.key === 'Enter' && code && cfg.workerUrl) doLookup(code);
  });

  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const a = el.dataset.action;
    const job = el.dataset.job ? S.jobs.find(j => j.id === el.dataset.job) : null;
    if (a === 'toggle-done') { e.preventDefault(); S.showDone = !S.showDone; render(); return; }
    if (actions[a]) {
      e.preventDefault();
      try { await actions[a](el, job); } catch (err) { console.error(err); toast(err.message || String(err), 'error'); }
    }
  });
}

const actions = {
  'open-import': () => openImport(),
  'new-job': () => openJobEditor(null),
  'assign-car': (el, job) => openCarSheet(job),
  'cars-image': () => openCarsFromImage(),
  'open-settings': () => openSettings(),
  users: () => openUsers(),
  theme: () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark'),
  day: el => { S.day = el.dataset.day; S.filter = 'all'; render(); window.scrollTo({ top: 0 }); },
  filter: el => { S.filter = el.dataset.filter; render(); },
  // Tıklanan kart açılır, açık olan diğer kart kapanır; açık karta tekrar tıklayınca kapanır
  'toggle-job': (el, job) => {
    S.openJob = S.openJob === job.id ? null : job.id;
    render();
    const card = S.openJob && document.querySelector(`.job[data-job="${S.openJob}"]`);
    if (card && card.getBoundingClientRect().top < 120) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
  },
  lookup: el => doLookup(el.dataset.ident),
  'hide-info': () => { try { localStorage.setItem('karsilama.hideApiInfo', '1'); } catch { /* yok */ } render(); },
  thy: el => openThy(el.dataset.ident),
  ext: el => openExt(el.href),
  'view-img': (el, job) => openImageViewer(job, el.dataset.img),
  'add-img': (el, job) => pickImageFor(job),

  claim: async (el, job) => {
    if (job.assignee && job.assignee !== S.me.name) {
      if (!await confirmSheet(`Bu iş ${job.assignee} üzerinde. Sen mi almak istiyorsun?`, 'Ben alıyorum')) return;
    }
    const next = job.assignee === S.me.name ? '' : S.me.name;
    await S.store.updateJob(job.id, { assignee: next });
    toast(next ? 'İş sana atandı' : 'İşi bıraktın');
  },

  // Sağ alttaki buton: sıradaki adımı işaretle (son adımda iş tamamlanır)
  'stage-next': async (el, job) => {
    const n = stageOf(job);
    if (n >= STAGES.length) return;
    const s = STAGES[n];
    const patch = { stage: n + 1, [`stageLog.${s.key}`]: { by: S.me.name, at: Date.now() } };
    if (!job.assignee) patch.assignee = S.me.name;
    await S.store.updateJob(job.id, patch);
    const last = n + 1 === STAGES.length;
    if (last && S.openJob === job.id) S.openJob = null;
    toast(last ? 'Yola çıktılar, iş tamamlandı ✓' : `${s.label} ✓`, 'ok', { label: 'Geri al', fn: () => setStage(job, n) });
  },
  // Kalabalık işlerde sayım için: yolcu yanımıza geldi (tekrar basınca geri alınır)
  'pax-here': async (el, job) => {
    const pid = el.dataset.pax;
    const on = !!job.pax[pid]?.here;
    await S.store.updateJob(job.id, { [`pax.${pid}.here`]: on ? null : { by: S.me.name, at: Date.now() } });
  },
  'stage-back': async (el, job) => {
    const n = stageOf(job);
    if (!n) return;
    await setStage(job, n - 1);
    toast(`Geri alındı: ${STAGES[n - 1].label}`, 'ok', { label: 'İleri', fn: () => actions['stage-next'](null, S.jobs.find(j => j.id === job.id) || job) });
  },
  'pax-menu': (el, job) => openPaxMenu(job, el.dataset.pax),
  'job-menu': (el, job) => openJobMenu(job),
  eta: (el, job) => openEtaEditor(job),
  gate: (el, job) => openGateEditor(job),
  'edit-job': (el, job) => openJobEditor(job, el.dataset.focus || null),
  'edit-unit': (el, job) => openIdentEditor(job, job.units.find(u => u.key === el.dataset.key)),
  'refresh-unit': async (el, job) => {
    const unit = job.units.find(u => u.key === el.dataset.key);
    el.classList.add('spin');
    await refreshUnit(job, unit, true);
  },
  'edit-ident': (el, job) => openIdentEditor(job, job.units.find(u => u.key === el.dataset.key)),
  'set-ident': async (el, job) => {
    const unit = job.units.find(u => u.key === el.dataset.key);
    await setUnitIdent(job, unit, el.dataset.ident);
  },
  'find-ident': async (el, job) => {
    const unit = job.units.find(u => u.key === el.dataset.key);
    await findUnit(job, unit, true);
  },
  'add-unit': (el, job) => openIdentEditor(job, null),
};

async function setStage(job, n) {
  const patch = { stage: n };
  STAGES.forEach((s, i) => { if (i >= n) patch[`stageLog.${s.key}`] = null; });
  await S.store.updateJob(job.id, patch);
}

function openThy(ident) {
  const url = S.settings.thyUrl || DEFAULT_THY_URL;
  if (ident && navigator.clipboard) {
    navigator.clipboard.writeText(ident).then(() => toast(`${ident} kopyalandı. THY sayfasında uçuş no kutusuna yapıştır.`)).catch(() => {});
  }
  openExt(url);
}

// Telefonda çökme sebebi: her FlightAware / WhatsApp dokunuşu YENİ sekme açıyordu; ağır sekmeler birikince
// Chrome hafızası doluyor, yeniden açınca hepsini geri yükleyip yine donuyordu. Artık hepsi tek sekmede açılır.
const EXT_TAB = 'karsilama_dis';
function openExt(url) {
  let w = null;
  try { w = window.open(url, EXT_TAB); } catch { /* yok */ }
  if (w) { try { w.opener = null; } catch { /* yok */ } }
  else location.href = url;
}
const isPhone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
// WhatsApp: telefonda doğrudan uygulama açılır (boş sekme kalmaz), bilgisayarda wa.me
const waHref = n => (isPhone ? `whatsapp://send?phone=${n}` : `https://wa.me/${n}`);

async function doLookup(code) {
  S.lookup = { ident: code, loading: true };
  render();
  try {
    const d = await fetchStatus(cfg, code, S.day || todayStr(), '', true);
    if (d.usage) S.usage = d.usage;
    S.lookup = { ident: code, data: d };
  } catch (e) {
    S.lookup = { ident: code, error: e.message };
  }
  render();
}

/* ================================================================== */
/*  Uçuş yoklama                                                       */
/* ================================================================== */
let polling = false;
const schedulePoll = debounce(() => pollTick(), 1500);

async function pollTick() {
  if (polling || !cfg.workerUrl || !S.loaded || !navigator.onLine) return;
  if (S.usage && S.usage.count >= S.usage.limit) return;
  polling = true;
  try {
    const now = Date.now();
    const seen = new Set();
    const tasks = [];
    for (const job of S.jobs) {
      const v = viewJob(job);
      if (v.done) continue;
      for (const u of v.views) {
        const id = flightDocId(job.day, u.unit);
        if (seen.has(id)) continue;
        seen.add(id);
        const kind = pollDecision(u, false, now, Math.max(3, +S.settings.pollMin || 10));
        if (kind) tasks.push({ job, unit: u.unit, kind, eta: u.eta?.getTime() ?? now });
      }
    }
    tasks.sort((a, b) => Math.abs(a.eta - now) - Math.abs(b.eta - now));
    for (const t of tasks.slice(0, 6)) {
      if (t.kind === 'find') await findUnit(t.job, t.unit, false);
      else await refreshUnit(t.job, t.unit, false);
      if (S.usage && S.usage.count >= S.usage.limit) break;
    }
  } finally { polling = false; }
}

const clean = o => JSON.parse(JSON.stringify(o));

async function refreshUnit(job, unit, manual) {
  const id = flightDocId(job.day, unit);
  const rec = S.flights[id] || {};
  const ident = rec.ident || unit.flight;
  if (!ident) { if (manual) toast('Önce uçuş no gir.'); return; }
  await S.store.updateFlight(id, { fetchingAt: Date.now() });
  try {
    const d = await fetchStatus(cfg, ident, job.day, job.airport || unit.dest || 'IST', manual);
    const { usage, ...data } = d;
    if (usage) S.usage = usage;
    await S.store.updateFlight(id, clean({
      data, fetchedAt: Date.now(), fetchingAt: 0,
      error: data.found ? null : (data.reason || 'not_found'), errorMsg: data.found ? null : (data.message || null),
    }));
    if (manual) toast(data.found ? `${ident} güncellendi` : (data.message || 'Uçuş bulunamadı'), data.found ? 'ok' : 'warn');
  } catch (e) {
    if (e.usage) S.usage = e.usage;
    await S.store.updateFlight(id, clean({ fetchingAt: 0, fetchedAt: Date.now(), error: e.code || 'error', errorMsg: e.message }));
    if (manual || e.code === 'limit' || e.code === 'bad_key' || e.code === 'unauthorized') toast(e.message, 'error');
  }
}

async function findUnit(job, unit, manual) {
  const id = flightDocId(job.day, unit);
  await S.store.updateFlight(id, { fetchingAt: Date.now() });
  try {
    const r = await findFlight(cfg, unit, job.day);
    if (r.usage) S.usage = r.usage;
    const cands = (r.candidates || []).slice(0, 4).map(c => ({ ident: c.ident, sched_arr: c.sched_arr, sched_dep: c.sched_dep, diff_min: c.diff_min }));
    const patch = { findAt: Date.now(), fetchingAt: 0, candidates: cands, error: r.match ? null : 'no_match' };
    if (r.match) Object.assign(patch, { ident: r.match.ident });
    await S.store.updateFlight(id, clean(patch));
    if (r.match) {
      toast(`${unit.origin} → ${unit.dest || 'IST'} ${unit.arr}: ${r.match.ident} bulundu`, 'ok');
      await refreshUnit(job, { ...unit, flight: r.match.ident }, false);
    } else if (manual) toast(cands.length ? 'Tam eşleşme yok, olası uçuşlardan birini seç.' : 'Bu rota ve saatte uçuş bulunamadı.', 'warn');
  } catch (e) {
    if (e.usage) S.usage = e.usage;
    await S.store.updateFlight(id, clean({ fetchingAt: 0, findAt: Date.now(), error: e.code || 'error', errorMsg: e.message }));
    if (manual) toast(e.message, 'error');
  }
}

async function setUnitIdent(job, unit, ident) {
  const id = flightDocId(job.day, unit);
  await S.store.updateFlight(id, { ident, data: null, fetchedAt: 0, error: null, errorMsg: null });
  toast(`Uçuş no: ${ident}`, 'ok');
  if (cfg.workerUrl) refreshUnit(job, { ...unit, flight: ident }, false);
}

// Uçuş durumu değişince (indi / rötar) bildirim
function notifyChanges(prev, next) {
  if (!Object.keys(prev).length) return;
  const today = todayStr();
  for (const job of S.jobs) {
    if (job.day !== today && job.day !== S.day) continue;
    for (const u of job.units || []) {
      const id = flightDocId(job.day, u);
      if (!next[id] || prev[id] === next[id] || !prev[id]) continue;
      const a = unitView(job, u, prev[id]), b = unitView(job, u, next[id]);
      if (a.state === b.state) continue;
      const name = b.ident || `${u.origin} → IST`;
      if (b.state === 'indi') { toast(`🛬 ${name} indi (${fmtTime(b.act)})`, 'ok'); buzz(); }
      else if (b.state === 'gec' || b.state === 'rotar') { toast(`⏱ ${name}: ${b.label}`, 'warn'); buzz(); }
      else if (b.state === 'iptal') { toast(`⚠ ${name}: ${b.label}`, 'error'); buzz(); }
      else if (b.state === 'havada' && a.state !== 'havada') toast(`✈ ${name} kalktı`);
    }
  }
}
const buzz = () => { try { navigator.vibrate?.([120, 60, 120]); } catch { /* yok */ } };

/* ================================================================== */
/*  Alt sayfalar (sheet), onay, bildirim                               */
/* ================================================================== */
function openSheet({ title, body, wide = false, onMount, onClose }) {
  const root = $('#sheet-root');
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="sheet-backdrop"></div>
    <div class="sheet ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="sheet-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Kapat">${icon('x')}</button></div>
      <div class="sheet-body">${body}</div>
    </div>`;
  root.appendChild(wrap);
  document.body.classList.add('noscroll');
  requestAnimationFrame(() => wrap.classList.add('open'));
  let closed = false;
  // Telefonda geri tuşu siteden çıkmasın, önce bu pencereyi kapatsın
  const sid = uid();
  try { history.pushState({ sheet: sid }, ''); } catch { /* yok */ }
  const close = (fromPop = false) => {
    if (closed) return;
    closed = true;
    openSheets.delete(sid);
    if (fromPop !== true && history.state?.sheet === sid) { ignorePop++; try { history.back(); } catch { ignorePop--; } }
    onClose?.();
    wrap.classList.remove('open');
    setTimeout(() => { wrap.remove(); if (!root.children.length) document.body.classList.remove('noscroll'); }, 180);
    document.removeEventListener('keydown', onKey);
  };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  openSheets.set(sid, close);
  wrap.querySelector('.sheet-backdrop').onclick = () => close();
  wrap.querySelector('[data-close]').onclick = () => close();
  onMount?.(wrap.querySelector('.sheet-body'), close);
  return close;
}
const openSheets = new Map();
let ignorePop = 0;
window.addEventListener('popstate', () => {
  const top = [...openSheets.keys()].pop();
  if (ignorePop > 0) {
    // Kodla kapatılan pencerenin geri adımı; o arada yeni pencere açıldıysa onun adımını geri koy
    ignorePop--;
    if (top && history.state?.sheet !== top) history.pushState({ sheet: top }, '');
    return;
  }
  if (top && history.state?.sheet !== top) openSheets.get(top)(true);
});
// Sayfa yeniden yüklenince eski "pencere açık" adımı kalmasın
try { if (history.state?.sheet) history.replaceState(null, ''); } catch { /* yok */ }

function confirmSheet(text, okLabel = 'Tamam', danger = false) {
  return new Promise(res => {
    let answer = false;
    openSheet({
      title: 'Emin misin?',
      body: `<p class="confirm-text">${esc(text)}</p>
        <div class="row-btns"><button class="btn" data-no>Vazgeç</button><button class="btn ${danger ? 'danger' : 'primary'}" data-yes>${esc(okLabel)}</button></div>`,
      onMount: (b, c) => {
        b.querySelector('[data-no]').onclick = c;
        b.querySelector('[data-yes]').onclick = () => { answer = true; c(); };
      },
      onClose: () => res(answer),
    });
  });
}

function menuSheet(title, items) {
  openSheet({
    title,
    body: `<div class="menu">${items.filter(Boolean).map((it, i) => `<button class="menu-item ${it.danger ? 'danger' : ''} ${it.on ? 'on' : ''}" data-i="${i}">${icon(it.icon || 'check')}<span>${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span></button>`).join('')}</div>`,
    onMount: (b, close) => {
      const list = items.filter(Boolean);
      b.querySelectorAll('.menu-item').forEach(btn => {
        btn.onclick = async () => { close(); try { await list[+btn.dataset.i].fn(); } catch (e) { toast(e.message, 'error'); } };
      });
    },
  });
}

function toast(msg, kind = 'info', action) {
  const root = $('#toast-root');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="link">${esc(action.label)}</button>` : ''}`;
  root.appendChild(el);
  while (root.children.length > 3) root.firstElementChild.remove();
  requestAnimationFrame(() => el.classList.add('show'));
  const kill = () => { el.classList.remove('show'); setTimeout(() => el.remove(), 250); };
  if (action) el.querySelector('button').onclick = () => { action.fn(); kill(); };
  setTimeout(kill, action ? 6000 : 3500);
}

/* ================================================================== */
/*  Menüler / düzenleyiciler                                           */
/* ================================================================== */
function openPaxMenu(job, pid) {
  const p = job.pax[pid];
  const n = waNumber(p.phone);
  menuSheet(p.name, [
    n && { label: "WhatsApp'tan ara", sub: '+' + n, icon: 'wa', fn: () => { if (isPhone) location.href = waHref(n); else openExt(waHref(n)); } },
    { label: 'Adı / telefonu düzenle', icon: 'edit', fn: () => openPaxEditor(job, pid) },
    { label: 'Yolcuyu listeden çıkar', icon: 'trash', danger: true, fn: async () => {
      if (!await confirmSheet(`${p.name} bu işten çıkarılsın mı?`, 'Çıkar', true)) return;
      await S.store.updateJob(job.id, { [`pax.${pid}.removed`]: true });
      toast('Yolcu çıkarıldı', 'ok', { label: 'Geri al', fn: () => S.store.updateJob(job.id, { [`pax.${pid}.removed`]: false }) });
    } },
  ]);
}

function openJobMenu(job) {
  const v = viewJob(job);
  menuSheet(`${fmtTime(v.eta) || job.time} · ${v.pax.map(p => p.name).join(', ')}`, [
    { label: 'Düzenle', sub: 'Saat, uçuş, yolcular, otel, şoför, not', icon: 'edit', fn: () => openJobEditor(job) },
    { label: hasCar(job) ? 'Aracı / şoförü değiştir' : 'Araç / şoför ata', sub: hasCar(job) ? [job.plate, job.driverName].filter(Boolean).join(' · ') : 'Plaka, şoför adı ve telefonu', icon: 'car', fn: () => openCarSheet(job) },
    { label: 'Görsel ekle', sub: 'Ekran görüntüsü / fotoğraf bu işe eklenir, ekip görür', icon: 'image', fn: () => pickImageFor(job) },
    { label: job.assignee === S.me.name ? 'İşi bırak' : 'Ben alıyorum', icon: 'user', fn: () => actions.claim(null, job) },
    { label: 'İniş saatini güncelle', sub: 'Erken inecek ya da rötar var: yeni saati gir', icon: 'plane', fn: () => openEtaEditor(job) },
    { label: job.manualDelay ? 'Rötar işaretini kaldır' : 'Rötarlı olarak işaretle', sub: 'Kart sarı çerçeveli görünür', icon: 'clock',
      fn: () => S.store.updateJob(job.id, { manualDelay: !job.manualDelay }) },
    stageOf(job) && { label: 'Son adımı geri al', sub: `Şu an: ${STAGES[stageOf(job) - 1].label}`, icon: 'undo', fn: () => actions['stage-back'](null, job) },
    { label: 'Benzer iş ekle', sub: 'Tarih, otel, şoför aynı kalır; yolcuyu yazarsın', icon: 'copy', fn: () => openJobEditor(null, null, job) },
    { label: 'İşi sil', icon: 'trash', danger: true, fn: () => deleteJob(job) },
  ]);
}

// Onay + "Geri al" ile silme (menüden ve düzenleme formundan)
async function deleteJob(job) {
  const names = paxList(job).map(p => p.name).join(', ');
  if (!await confirmSheet(`${job.time || ''} ${names} işi tamamen silinsin mi?`.trim(), 'Sil', true)) return false;
  const { id, ...data } = job;
  await S.store.deleteJobs([id]);
  if (S.openJob === id) S.openJob = null;
  toast('İş silindi', 'ok', { label: 'Geri al', fn: () => S.store.addJobs([{ id, ...data }]) });
  return true;
}

// Yeni iniş saati (FlightAware/THY'de görülen). Plan saati korunur, fark rötar/erken olarak görünür.
function openEtaEditor(job) {
  const v = viewJob(job);
  const plan = v.views.find(x => x.sched)?.sched || v.planned;
  const cur = job.etaManual ? new Date(job.etaManual) : null;
  openSheet({
    title: 'İniş saatini güncelle',
    body: `<p class="muted">${plan ? `Plan: <b>${fmtTime(plan)}</b>. ` : ''}FlightAware / THY'de gördüğün yeni iniş saatini yaz. Kalan süre ve rötar buna göre hesaplanır.</p>
      <label class="field">Yeni iniş saati<input type="time" data-eta value="${cur ? fmtTime(cur) : plan ? fmtTime(plan) : ''}"></label>
      <p class="small" data-diff></p>
      <div class="row-btns">${cur ? '<button class="btn" data-clear>Plana dön</button>' : ''}<button class="btn primary big" data-save>Kaydet</button></div>`,
    onMount: (b, close) => {
      const inp = b.querySelector('[data-eta]');
      // Gece yarısını geçen saatler: plana en yakın günü seç (23:50 plan, 00:30 yeni = ertesi gün)
      const toDate = t => {
        const d = atDay(job.day, t);
        if (!d || !plan) return d;
        const diff = d - plan, day = 864e5;
        if (diff > day / 2) return new Date(d.getTime() - day);
        if (diff < -day / 2) return new Date(d.getTime() + day);
        return d;
      };
      const showDiff = () => {
        const d = toDate(inp.value);
        const m = d && plan ? Math.round((d - plan) / 60000) : null;
        b.querySelector('[data-diff]').textContent = m == null ? '' : m === 0 ? 'Plandaki saatle aynı' : m > 0 ? `Rötar +${m} dk · ${untilText(d)}` : `${-m} dk erken · ${untilText(d)}`;
      };
      inp.oninput = showDiff;
      showDiff();
      inp.focus();
      b.querySelector('[data-clear]')?.addEventListener('click', async () => { await S.store.updateJob(job.id, { etaManual: '' }); toast('Plan saatine dönüldü', 'ok'); close(); });
      b.querySelector('[data-save]').onclick = async () => {
        const d = toDate(inp.value);
        if (!d) return toast('Saati yaz (ör. 00:30).', 'warn');
        const same = plan && Math.abs(d - plan) < 60000;
        await S.store.updateJob(job.id, { etaManual: same ? '' : d.toISOString() });
        toast(same ? 'Plan saati kullanılıyor' : `Yeni iniş ${fmtTime(d)} kaydedildi`, 'ok');
        close();
      };
    },
  });
}

function openIdentEditor(job, unit) {
  const rec = unit ? S.flights[flightDocId(job.day, unit)] : null;
  openSheet({
    title: unit ? 'Uçuş no' : 'Uçuş ekle',
    body: `${unit ? `<p class="muted">${esc(unit.origin || '')} → ${esc(unit.dest || 'IST')} ${esc(unit.arr || '')}</p>` : ''}
      <label class="field">Uçuş no<input data-ident placeholder="ör. TK2243" value="${esc(rec?.ident || unit?.flight || '')}" autocapitalize="characters"></label>
      ${unit ? '' : `<label class="field">Nereden (isteğe bağlı)<input data-origin placeholder="ör. ESB" maxlength="3"></label>`}
      <div class="row-btns"><button class="btn primary big" data-save>Kaydet</button></div>`,
    onMount: (b, close) => {
      const inp = b.querySelector('[data-ident]');
      inp.focus();
      b.querySelector('[data-save]').onclick = async () => {
        const code = parseFlights(inp.value)[0];
        if (!code) return toast('Geçerli bir uçuş no yaz (ör. TK2243).', 'warn');
        if (unit) {
          if (unit.flight !== code) await S.store.updateJob(job.id, { units: job.units.map(u => (u.key === unit.key ? { ...u, flight: code } : u)) });
          await setUnitIdent(job, unit, code);
        } else {
          const origin = (b.querySelector('[data-origin]')?.value || '').toUpperCase().trim();
          const u = { key: code, flight: code, origin, dest: job.airport || 'IST', dep: '', arr: '' };
          const units = [...(job.units || []).filter(x => x.key !== code), u];
          const patch = { units };
          if (!job.units?.length) paxList(job).forEach(p => { patch[`pax.${p.id}.units`] = [code]; });
          await S.store.updateJob(job.id, patch);
          if (cfg.workerUrl) refreshUnit({ ...job, units }, u, false);
        }
        close();
      };
    },
  });
}

function openPaxEditor(job, pid) {
  const p = pid ? job.pax[pid] : { name: '', phone: '' };
  openSheet({
    title: pid ? 'Yolcuyu düzenle' : 'Yolcu ekle',
    body: `<label class="field">Ad soyad<input data-name value="${esc(p.name)}"></label>
      <label class="field">Telefon / WhatsApp<input data-phone inputmode="tel" value="${esc(p.phone)}" placeholder="+90 5xx xxx xx xx"></label>
      <div class="row-btns"><button class="btn primary big" data-save>Kaydet</button></div>`,
    onMount: (b, close) => {
      b.querySelector('[data-save]').onclick = async () => {
        const name = b.querySelector('[data-name]').value.trim();
        const phone = b.querySelector('[data-phone]').value.trim();
        if (!name) return;
        if (pid) await S.store.updateJob(job.id, { [`pax.${pid}.name`]: name, [`pax.${pid}.phone`]: phone });
        else {
          const id = 'p' + uid();
          const order = Math.max(-1, ...paxList(job).map(x => x.order ?? 0)) + 1;
          await S.store.updateJob(job.id, { [`pax.${id}`]: { name, phone, units: job.units?.length === 1 ? [job.units[0].key] : [], order, } });
        }
        close();
      };
    },
  });
}

/* ---------- İş ekle / düzenle: tek form ---------- */
const KINDS = [['gelis', 'Karşılama'], ['donus', 'Dönüş'], ['transfer', 'Transfer']];
const AIRPORT_NAMES = { IST: 'İstanbul Havalimanı (İGA)', SAW: 'Sabiha Gökçen Havalimanı' };
const EDIT_FIELDS = ['day', 'time', 'kind', 'airport', 'gate', 'pickupDetail', 'dest', 'destDetail', 'driverName', 'driverPhone', 'plate', 'vehicle', 'note', 'source'];

// Daha önce girilmiş şoförler: adı seçince telefon ve plaka kendiliğinden dolsun
function knownDrivers() {
  const m = new Map();
  for (const j of S.jobs) {
    if (!j.driverName) continue;
    const cur = m.get(norm(j.driverName)) || {};
    m.set(norm(j.driverName), { name: j.driverName, phone: j.driverPhone || cur.phone || '', plate: j.plate || cur.plate || '' });
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'tr'));
}
const distinct = k => [...new Set(S.jobs.map(j => j[k]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'tr'));

// job: düzenlenecek iş (null = yeni) · focus: 'vehicle' ise araç bölümüne gider · tpl: "benzer iş" için örnek
function openJobEditor(job, focus = null, tpl = null) {
  const isNew = !job;
  const j = job || {
    day: S.day || todayStr(), time: '', kind: 'gelis', airport: 'IST', units: [], pax: {},
    ...(tpl && Object.fromEntries(EDIT_FIELDS.map(k => [k, tpl[k] ?? '']))),
    ...(tpl && { units: tpl.units || [] }),
  };
  const curFlights = (j.units || []).map(u => u.flight).filter(Boolean);
  const rows = isNew ? [{ id: '', name: '', phone: '' }] : paxList(j).map(p => ({ id: p.id, name: p.name, phone: p.phone || '' }));
  const drivers = knownDrivers();
  const kind = j.kind || (j.airport ? 'gelis' : 'transfer');
  const input = (k, label, attrs = '') => `<label class="field">${label}<input data-k="${k}" value="${esc(j[k] || '')}" ${attrs}></label>`;
  const paxRow = p => `<div class="pe-row" data-pid="${esc(p.id)}">
      <input data-pn placeholder="Ad Soyad" value="${esc(p.name)}" autocomplete="off" aria-label="Yolcu adı">
      <input data-pp placeholder="Telefon (WhatsApp)" inputmode="tel" value="${esc(p.phone)}" autocomplete="off" aria-label="Yolcu telefonu">
      <button type="button" class="icon-btn sm ghost" data-prm aria-label="Yolcuyu çıkar" title="Yolcuyu çıkar">${icon('trash')}</button>
    </div>`;
  const datalist = (id, vals) => `<datalist id="${id}">${vals.map(v => `<option value="${esc(v)}">`).join('')}</datalist>`;

  openSheet({
    title: isNew ? (tpl ? 'Benzer iş ekle' : 'Yeni iş') : 'İşi düzenle',
    wide: true,
    body: `<form class="editor" novalidate>
      <section class="ed-sec" data-sec="when">
        <h3>${icon('clock')} Ne zaman, nereden</h3>
        <div class="seg" data-kind role="radiogroup" aria-label="İş türü">${KINDS.map(([k, l]) => `<button type="button" role="radio" data-v="${k}" aria-checked="${kind === k}" class="${kind === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <div class="form-grid three">
          <label class="field">Tarih<input type="date" data-k="day" value="${esc(j.day || '')}" required></label>
          <label class="field">Saat<input type="time" data-k="time" value="${esc(j.time || '')}"></label>
          <label class="field">Havalimanı<select data-k="airport">${['IST', 'SAW', ''].map(a => `<option value="${a}" ${(j.airport ?? '') === a ? 'selected' : ''}>${a || 'Yok'}</option>`).join('')}</select></label>
        </div>
        <div class="form-grid">
          <label class="field">Uçuş no<input data-flights value="${esc(curFlights.join(', '))}" placeholder="ör. TK1726 — birden çoksa virgülle" autocapitalize="characters" autocomplete="off"></label>
          ${input('pickupDetail', 'Karşılama noktası', 'list="dl-pickup" placeholder="Dış Hatlar / İç Hatlar" autocomplete="off"')}
          ${input('gate', 'Çıkış kapısı', `inputmode="numeric" autocomplete="off" placeholder="${esc(S.settings.defaultGate || GATE)} (varsayılan)" maxlength="6"`)}
        </div>
      </section>

      <section class="ed-sec" data-sec="pax">
        <h3>${icon('user')} Yolcular <span class="count" data-pcount></span></h3>
        <div class="pe-list" data-plist>${rows.map(paxRow).join('')}</div>
        <button type="button" class="btn sm add-row" data-padd>${icon('plus')} Yolcu ekle</button>
      </section>

      <section class="ed-sec" data-sec="dest">
        <h3>${icon('hotel')} Nereye</h3>
        <div class="form-grid">
          ${input('dest', 'Otel / adres', 'list="dl-dest" autocomplete="off"')}
          ${input('destDetail', 'Adres detayı', 'autocomplete="off"')}
        </div>
      </section>

      <section class="ed-sec" data-sec="vehicle">
        <h3>${icon('car')} Araç ve şoför</h3>
        ${drivers.length ? `<div class="drv-pick"><span class="muted small">Kayıtlı şoförler</span>${drivers.map((d, i) => `<button type="button" class="chip" data-drv="${i}">${esc(d.name)}${d.plate ? ` <span class="plate">${esc(d.plate)}</span>` : ''}</button>`).join('')}</div>` : ''}
        <div class="form-grid">
          ${input('driverName', 'Şoför adı', 'list="dl-drivers" autocomplete="off"')}
          ${input('driverPhone', 'Şoför telefonu', 'inputmode="tel" autocomplete="off" placeholder="05xx xxx xx xx"')}
          ${input('plate', 'Plaka', 'autocapitalize="characters" autocomplete="off" placeholder="34 ABC 123"')}
          ${input('vehicle', 'Araç tipi', 'autocomplete="off" placeholder="ör. Vito"')}
        </div>
        <div class="car-img-row">
          <label class="btn sm car-img-btn">${icon('camera')}<span>Ekran görüntüsünden doldur</span><input type="file" accept="image/*" data-car-img hidden></label>
          <button type="button" class="link small" data-clear-car>Araç bilgisini temizle</button>
        </div>
      </section>

      <section class="ed-sec" data-sec="note">
        <h3>${icon('edit')} Not ve etiket</h3>
        <label class="field">Not<textarea data-k="note" rows="2" placeholder="Ekibin bilmesi gereken bir şey">${esc(j.note || '')}</textarea></label>
        ${input('source', 'Liste etiketi', 'list="dl-src" autocomplete="off" placeholder="ör. Innovation Week"')}
      </section>

      ${datalist('dl-pickup', ['Dış Hatlar', 'İç Hatlar'])}${datalist('dl-dest', distinct('dest'))}
      ${datalist('dl-drivers', drivers.map(d => d.name))}${datalist('dl-src', distinct('source'))}

      <div class="row-btns sticky ed-foot">
        ${isNew ? '' : `<button type="button" class="btn danger-ghost" data-del>${icon('trash')}<span>Sil</span></button>`}
        <span class="spacer"></span>
        <button type="button" class="btn" data-cancel>Vazgeç</button>
        <button type="submit" class="btn primary" data-save>${icon('check')} ${isNew ? 'İşi ekle' : 'Kaydet'}</button>
      </div>
    </form>`,
    onMount: (b, close) => {
      const form = b.querySelector('form');
      const $k = k => b.querySelector(`[data-k="${k}"]`);
      let curKind = kind;
      b.querySelectorAll('[data-kind] button').forEach(btn => btn.onclick = () => {
        curKind = btn.dataset.v;
        b.querySelectorAll('[data-kind] button').forEach(x => { x.classList.toggle('on', x === btn); x.setAttribute('aria-checked', x === btn); });
        if (curKind === 'transfer' && $k('airport').value && !curFlights.length) $k('airport').value = '';
        if (curKind !== 'transfer' && !$k('airport').value) $k('airport').value = 'IST';
      });

      // Yolcu satırları
      const list = b.querySelector('[data-plist]');
      const count = () => { b.querySelector('[data-pcount]').textContent = list.querySelectorAll('[data-pn]').length > 1 ? [...list.querySelectorAll('[data-pn]')].filter(i => i.value.trim()).length : ''; };
      const addRow = (focusIt = true) => {
        list.insertAdjacentHTML('beforeend', paxRow({ id: '', name: '', phone: '' }));
        if (focusIt) list.lastElementChild.querySelector('[data-pn]').focus();
        count();
      };
      list.addEventListener('input', count);
      list.addEventListener('click', e => {
        const rm = e.target.closest('[data-prm]');
        if (!rm) return;
        rm.closest('.pe-row').remove();
        if (!list.children.length) addRow(false);
        count();
      });
      // Son satırda Enter: yeni yolcu satırı
      list.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.matches('[data-pp]') && e.target.closest('.pe-row') === list.lastElementChild) { e.preventDefault(); addRow(); }
      });
      b.querySelector('[data-padd]').onclick = () => addRow();
      count();

      // Şoför seçimi: telefon ve plaka dolar
      const fillDriver = d => { $k('driverName').value = d.name; $k('driverPhone').value = d.phone; $k('plate').value = d.plate; };
      b.querySelectorAll('[data-drv]').forEach(c => c.onclick = () => fillDriver(drivers[+c.dataset.drv]));
      $k('driverName').addEventListener('change', () => {
        const d = drivers.find(x => norm(x.name) === norm($k('driverName').value));
        if (d) { if (!$k('driverPhone').value) $k('driverPhone').value = d.phone; if (!$k('plate').value) $k('plate').value = d.plate; }
      });
      $k('plate').addEventListener('blur', () => { $k('plate').value = $k('plate').value.toLocaleUpperCase('tr').replace(/\s+/g, ' ').trim(); });
      b.querySelector('[data-clear-car]').onclick = () => ['driverName', 'driverPhone', 'plate', 'vehicle'].forEach(k => { $k(k).value = ''; });
      // Tek iş: ekran görüntüsündeki şoför bilgisini forma yaz (kaydetmeden önce kontrol edilir)
      b.querySelector('[data-car-img]').onchange = async e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        const lbl = b.querySelector('.car-img-btn span');
        const old = lbl.textContent;
        lbl.textContent = 'Okunuyor…';
        try {
          if (!S.store.readCars) throw new Error('Resim okuma sadece canlı modda çalışır.');
          const found = await S.store.readCars(file, j.id ? [carCtx(j)] : []);
          if (!found.length) throw new Error('Resimde şoför / plaka bulunamadı.');
          const pick = found.find(f => f.job === j.id) || bestLocal(found, j) || found[0];
          for (const k of ['driverName', 'driverPhone', 'plate', 'vehicle']) if (pick[k]) $k(k).value = pick[k];
          toast(found.length > 1 ? `${found.length} araç okundu, bu işe uyan yazıldı. Kontrol edip kaydet.` : 'Şoför bilgisi yazıldı. Kontrol edip kaydet.', 'ok');
        } catch (err) { toast(err.message, 'error'); }
        finally { lbl.textContent = old; }
      };

      const sec = focus && b.querySelector(`[data-sec="${focus}"]`);
      if (sec) {
        sec.classList.add('flash');
        setTimeout(() => {
          sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
          const first = [...sec.querySelectorAll('input:not([type=file]), textarea')].find(i => !i.value) || sec.querySelector('input:not([type=file]), textarea');
          first?.focus({ preventScroll: true });
        }, 220);
      }

      b.querySelector('[data-cancel]').onclick = close;
      b.querySelector('[data-del]')?.addEventListener('click', async () => { if (await deleteJob(job)) close(); });

      form.onsubmit = async e => {
        e.preventDefault();
        const g = k => ($k(k)?.value || '').trim();
        const vals = Object.fromEntries(EDIT_FIELDS.map(k => [k, k === 'kind' ? curKind : g(k)]));
        if (!vals.day) { $k('day').focus(); return toast('Tarih seç.', 'warn'); }
        const paxRows = [...list.querySelectorAll('.pe-row')]
          .map(r => ({ id: r.dataset.pid, name: r.querySelector('[data-pn]').value.trim(), phone: r.querySelector('[data-pp]').value.trim() }))
          .filter(p => p.name);
        if (!paxRows.length) { list.querySelector('[data-pn]')?.focus(); return toast('En az bir yolcu adı yaz.', 'warn'); }

        // Uçuşlar: yazılan uçuş no'lar değiştiyse birimleri yeniden kur (var olanlar korunur)
        const codes = parseFlights(b.querySelector('[data-flights]').value);
        const tField = vals.kind === 'donus' ? 'dep' : 'arr';
        let units = j.units || [];
        if (isNew || codes.join(',') !== curFlights.join(',')) {
          units = codes.map(c => {
            const old = (j.units || []).find(u => u.flight === c || u.key === c);
            return old || { key: c, flight: c, origin: '', dest: vals.airport || 'IST', dep: '', arr: '', fresh: true };
          });
        }
        // Tek uçuşlu işte uçuş saati iş saatini izliyorsa birlikte değişsin
        units = units.map(u => {
          const { fresh, ...rest } = u;
          return units.length === 1 && (fresh || (u[tField] && u[tField] === j.time)) ? { ...rest, [tField]: vals.time } : rest;
        });
        const keys = units.map(u => u.key);
        const unitsFor = old => keys.length === 1 ? [keys[0]] : (old || []).filter(k => keys.includes(k));

        if (isNew) {
          const nj = {
            id: uid(), ...vals, pickup: AIRPORT_NAMES[vals.airport] || vals.airport, service: vals.kind === 'donus' ? 'Dönüş' : vals.kind === 'transfer' ? 'Transfer' : 'Geliş',
            category: '', units, assignee: '', createdAt: Date.now(), createdBy: S.me?.name || '', pax: {},
          };
          paxRows.forEach((p, i) => { nj.pax['p' + i] = { name: p.name, phone: p.phone, units: unitsFor([]), order: i }; });
          nj.sig = jobSignature(nj);
          await S.store.addJobs([nj]);
          S.day = nj.day;
          toast('İş eklendi', 'ok', { label: 'Geri al', fn: () => S.store.deleteJobs([nj.id]) });
          close();
          render();
          schedulePoll();
          return;
        }

        const patch = {}, undo = {};
        const set = (k, v, old) => { patch[k] = v; undo[k] = old; };
        for (const k of EDIT_FIELDS) if ((j[k] ?? '') !== vals[k]) set(k, vals[k], j[k] ?? '');
        if (patch.airport !== undefined) set('pickup', AIRPORT_NAMES[vals.airport] || vals.airport, j.pickup ?? '');
        const unitsChanged = JSON.stringify(units) !== JSON.stringify(j.units || []);
        if (unitsChanged) set('units', units, j.units || []);

        const kept = new Set();
        let order = Math.max(-1, ...paxList(j).map(p => p.order ?? 0));
        for (const p of paxRows) {
          const o = p.id && j.pax?.[p.id];
          if (o && !o.removed) {
            kept.add(p.id);
            if (o.name !== p.name) set(`pax.${p.id}.name`, p.name, o.name);
            if ((o.phone || '') !== p.phone) set(`pax.${p.id}.phone`, p.phone, o.phone || '');
            if (unitsChanged && JSON.stringify(o.units || []) !== JSON.stringify(unitsFor(o.units))) set(`pax.${p.id}.units`, unitsFor(o.units), o.units || []);
          } else {
            const id = 'p' + uid();
            patch[`pax.${id}`] = { name: p.name, phone: p.phone, units: unitsFor([]), order: ++order };
            undo[`pax.${id}.removed`] = true;
          }
        }
        paxList(j).forEach(p => { if (!kept.has(p.id)) set(`pax.${p.id}.removed`, true, false); });

        if (!Object.keys(patch).length) { toast('Değişiklik yok'); close(); return; }
        const sig = jobSignature({ day: vals.day, time: vals.time, pax: Object.fromEntries(paxRows.map((p, i) => [i, p])) });
        if (sig !== j.sig) set('sig', sig, j.sig || '');
        patch.editedBy = S.me?.name || '';
        patch.editedAt = Date.now();

        await S.store.updateJob(j.id, patch);
        if (vals.day !== j.day) S.day = vals.day;
        toast(vals.day !== j.day ? `İş ${fmtDayLabel(vals.day).main} gününe taşındı` : 'Değişiklikler kaydedildi', 'ok',
          { label: 'Geri al', fn: () => S.store.updateJob(j.id, undo) });
        close();
        render();
        if (unitsChanged) schedulePoll();
      };
    },
  });
}

/* ================================================================== */
/*  İçe aktarma                                                        */
/* ================================================================== */
function openImport() {
  const I = { rows: null, sheets: null, sheetIdx: 0, analysis: null, onlyAirport: false, defaultDay: S.day || todayStr(), fileName: '' };

  openSheet({
    title: 'Liste ekle',
    wide: true,
    body: `
      <div class="seg" data-tabs>
        <button class="on" data-tab="file">${icon('upload')} Excel / resim</button>
        <button data-tab="paste">${icon('copy')} Yapıştır</button>
      </div>
      <div data-pane="file">
        <label class="drop">
          <input type="file" accept=".xlsx,.xls,.csv,.ods,image/*" hidden data-file>
          <div class="drop-ic">${icon('upload')}</div>
          <b>Excel dosyasını veya resmi seç</b>
          <span class="muted">WhatsApp'tan gelen .xlsx listesi ya da listenin fotoğrafı / ekran görüntüsü</span>
        </label>
      </div>
      <div data-pane="paste" class="hidden">
        <label class="field">Excel'de satırları seç, kopyala ve buraya yapıştır (başlık satırı dahil)
          <textarea rows="7" data-paste placeholder="İsim	TEL	TARİH	..."></textarea></label>
        <div class="row-btns"><button class="btn primary" data-parse>Oku</button></div>
      </div>
      <div data-result></div>
      <p class="muted small center">Tek bir iş mi ekleyeceksin? <button class="link" data-new>Yeni iş formunu aç</button></p>`,
    onMount: (b, close) => {
      b.querySelectorAll('[data-tab]').forEach(t => t.onclick = () => {
        b.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x === t));
        b.querySelectorAll('[data-pane]').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== t.dataset.tab));
      });

      const fileInput = b.querySelector('[data-file]');
      const drop = b.querySelector('.drop');
      const handleFile = async file => {
        if (!file) return;
        I.fileName = file.name;
        const isImg = /^image\//.test(file.type) || /\.(jpe?g|png|webp|heic)$/i.test(file.name);
        b.querySelector('[data-result]').innerHTML = `<div class="lk-row muted"><div class="spinner sm"></div> ${esc(file.name)} okunuyor…${isImg ? ' (resim, 10-30 sn sürebilir)' : ''}</div>`;
        try {
          if (isImg) {
            if (!S.store.readImage) throw new Error('Resim okuma sadece canlı (Firebase) modda çalışır.');
            I.sheets = null;
            loadRows(await S.store.readImage(file));
            return;
          }
          I.sheets = await readFile(file);
          I.sheetIdx = Math.max(0, I.sheets.findIndex(s => s.rows.some(r => r.some(c => String(c).trim()))));
          loadRows(I.sheets[I.sheetIdx].rows);
        } catch (e) {
          b.querySelector('[data-result]').innerHTML = `<p class="error">${esc(e.message)}</p>`;
        }
      };
      fileInput.onchange = () => handleFile(fileInput.files[0]);
      // Kopyalanan resmi (ekran görüntüsü) doğrudan yapıştırma
      b.addEventListener('paste', e => {
        const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith('image/'));
        if (f) { e.preventDefault(); handleFile(f); }
      });
      drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
      drop.ondragleave = () => drop.classList.remove('over');
      drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); handleFile(e.dataTransfer.files[0]); };

      b.querySelector('[data-parse]').onclick = () => {
        const t = b.querySelector('[data-paste]').value;
        if (!t.trim()) return;
        I.sheets = null; I.fileName = 'yapıştırılan liste';
        loadRows(parsePaste(t));
      };

      b.querySelector('[data-new]').onclick = () => { close(); openJobEditor(null); };

      function loadRows(rows) {
        I.rows = rows;
        I.grouped = detectGrouped(rows);
        I.analysis = I.grouped ? { columns: [] } : analyze(rows);
        draw();
      }

      function draw() {
        const res = b.querySelector('[data-result]');
        const built = I.grouped ? buildGroupedJobs(I.rows, { defaultDay: I.defaultDay })
          : buildJobs(I.rows, I.analysis, { defaultDay: I.defaultDay, onlyAirport: I.onlyAirport });
        let { jobs, stats } = built;
        if (I.grouped && I.onlyAirport) { stats.skippedNotAirport = jobs.filter(j => !j.airport).length; jobs = jobs.filter(j => j.airport); }
        // Hangi listeden geldiği (kartta renkli etiket)
        const source = sourceLabel(I.fileName);
        if (source) jobs.forEach(j => { j.source = source; });
        const { fresh, updates, same } = diffImport(jobs);
        const dup = same;
        const days = [...new Set([...fresh, ...updates.map(u => u.j)].map(j => j.day))].sort();
        const total = fresh.length + updates.length;

        res.innerHTML = `
          ${I.sheets && I.sheets.length > 1 ? `<label class="field">Sayfa<select data-sheet>${I.sheets.map((s, i) => `<option value="${i}" ${i === I.sheetIdx ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>` : ''}
          <div class="imp-summary">
            <div class="stat st-havada"><b>${fresh.length}</b><span>yeni iş</span></div>
            <div class="stat st-planli"><b>${fresh.reduce((s, j) => s + Object.keys(j.pax).length, 0)}</b><span>yolcu</span></div>
            <div class="stat st-bilinmiyor"><b>${stats.skippedNotAirport}</b><span>havalimanı dışı (atlandı)</span></div>
            ${updates.length ? `<div class="stat st-rotar"><b>${updates.length}</b><span>değişmiş (güncellenecek)</span></div>` : ''}
            ${dup ? `<div class="stat st-bilinmiyor"><b>${dup}</b><span>zaten aynı (atlanacak)</span></div>` : ''}
          </div>
          <div class="imp-opts">
            <label class="check"><input type="checkbox" data-only ${I.onlyAirport ? 'checked' : ''}> Sadece havalimanından alınacaklar (karşılama)</label>
            <label class="field inline">Tarih yoksa şu gün<input type="date" data-defday value="${esc(I.defaultDay)}"></label>
          </div>
          ${days.length ? `<p class="muted small">Günler: ${days.map(d => { const f = fmtDayLabel(d); return `${f.main} ${f.sub}`; }).join(', ')}</p>` : ''}

          ${I.grouped ? `<p class="muted small">Gruplu transfer listesi tanındı: ${stats.pax} yolcu, ${stats.jobs} araç.${stats.duplicates?.length ? ` Aynı araçta iki kez yazılan: ${esc(stats.duplicates.join(', '))} (bir kez eklenir).` : ''}</p>` : ''}
          <details class="mapping ${I.grouped ? 'hidden' : ''}" ${total || I.grouped ? '' : 'open'}>
            <summary>Sütun eşleştirme <span class="muted">(otomatik — yanlışsa düzelt)</span></summary>
            <div class="map-list">${I.analysis.columns.filter(c => c.samples.length || c.header.trim()).map(c => `
              <div class="map-row ${c.field === 'ignore' ? 'off' : ''}">
                <div class="map-h"><b>${esc(c.header)}</b><small>${c.samples.map(esc).join(' | ') || '—'}</small></div>
                <select data-col="${c.index}">${FIELDS.map(([k, l]) => `<option value="${k}" ${k === c.field ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
              </div>`).join('')}</div>
          </details>

          <div class="preview">
            ${fresh.slice(0, 40).map(j => {
              const f = fmtDayLabel(j.day);
              return `<div class="pv-row">
                <div class="pv-time"><b>${esc(j.time || '—')}</b><small>${esc(f.main)}</small></div>
                <div class="pv-main">
                  <div>${j.kind === 'donus' ? '<span class="tag kind-donus">Dönüş</span> ' : ''}<b>${esc(j.units.map(u => u.flight || `${u.origin}→${u.dest} ${u.arr}`).join(', ') || [j.pickup, j.dest].filter(Boolean).join(' → ') || j.service || 'uçuş yok')}</b> ${j.airport && j.airport !== 'IST' ? `<span class="tag strong">${esc(j.airport)}</span>` : ''} <span class="muted">→ ${esc((j.dest || '').slice(0, 40))}</span></div>
                  <div class="muted small">${Object.values(j.pax).map(p => esc(p.name)).join(', ')}</div>
                  ${j.driverName || j.plate ? `<div class="muted small">${icon('car')} ${esc(j.plate)} ${esc(j.driverName)}</div>` : ''}
                </div></div>`;
            }).join('')}
            ${fresh.length > 40 ? `<p class="muted small">…ve ${fresh.length - 40} iş daha</p>` : ''}
            ${updates.slice(0, 40).map(u => `<div class="pv-row upd">
                <div class="pv-time"><b>${esc(u.j.time || '—')}</b><small>güncelle</small></div>
                <div class="pv-main">
                  <div class="muted small">${Object.values(u.j.pax).map(p => esc(p.name)).join(', ')}</div>
                  <div class="small"><b>${u.changes.map(esc).join(' · ')}</b></div>
                </div></div>`).join('')}
            ${!total && dup ? `<p class="muted">Bu listedeki bütün işler zaten ekli ve değişiklik yok.</p>` : ''}
            ${!total && !dup ? `<p class="muted">Eklenecek iş bulunamadı. Sütun eşleştirmesini kontrol et${I.onlyAirport ? ' ya da "Sadece havalimanından alınacaklar" seçeneğini kapat' : ''}.</p>` : ''}
          </div>
          <div class="row-btns sticky">
            <button class="btn" data-cancel>Vazgeç</button>
            <button class="btn primary big" data-import ${total ? '' : 'disabled'}>${icon('check')} ${[fresh.length && `${fresh.length} ekle`, updates.length && `${updates.length} güncelle`].filter(Boolean).join(', ') || 'Eklenecek yok'}</button>
          </div>`;

        res.querySelector('[data-sheet]')?.addEventListener('change', e => { I.sheetIdx = +e.target.value; loadRows(I.sheets[I.sheetIdx].rows); });
        res.querySelector('[data-only]').onchange = e => { I.onlyAirport = e.target.checked; draw(); };
        res.querySelector('[data-defday]').onchange = e => { I.defaultDay = e.target.value || todayStr(); draw(); };
        res.querySelectorAll('[data-col]').forEach(sel => sel.onchange = () => {
          I.analysis.columns.find(c => c.index === +sel.dataset.col).field = sel.value;
          draw();
          res.querySelector('.mapping').open = true;
        });
        res.querySelector('[data-cancel]').onclick = close;
        res.querySelector('[data-import]').onclick = async e => {
          e.target.disabled = true;
          if (fresh.length) await S.store.addJobs(fresh);
          for (const u of updates) await S.store.updateJob(u.old.id, u.patch);
          toast([fresh.length && `${fresh.length} iş eklendi`, updates.length && `${updates.length} iş güncellendi`].filter(Boolean).join(', '), 'ok');
          if (days.length && !days.includes(S.day)) S.day = days.includes(todayStr()) ? todayStr() : days[0];
          close();
          render();
          schedulePoll();
        };
      }
    },
  });
}

// Yeni listeyi mevcut işlerle karşılaştır: aynı gün + aynı yolcular = aynı iş.
// Değişen alanlar (saat, şoför, plaka, otel, uçuş…) güncellenir; yolcu durumları, kapı, sahip korunur.
const UPDATE_FIELDS = ['time', 'kind', 'airport', 'pickup', 'pickupDetail', 'dest', 'destDetail', 'vehicle', 'plate',
  'driverName', 'driverPhone', 'category', 'service', 'note', 'units'];
const FIELD_NAMES = { time: 'saat', plate: 'plaka', driverName: 'şoför', driverPhone: 'şoför tel', dest: 'otel/adres', units: 'uçuş', note: 'not', vehicle: 'araç' };
const namesKey = j => j.day + '|' + Object.values(j.pax || {}).filter(p => !p.removed).map(p => norm(p.name)).sort().join('|');

function diffImport(jobs) {
  const byNames = new Map(S.jobs.map(j => [namesKey(j), j]));
  const fresh = [], updates = [];
  let same = 0;
  for (const j of jobs) {
    const old = byNames.get(namesKey(j));
    if (!old) { fresh.push(j); continue; }
    const patch = {}, changes = [];
    for (const k of UPDATE_FIELDS) {
      if (JSON.stringify(old[k] ?? '') === JSON.stringify(j[k] ?? '')) continue;
      patch[k] = j[k] ?? '';
      if (FIELD_NAMES[k]) {
        const txt = v => k === 'units' ? (v || []).map(u => u.flight || u.key).join('+') : String(v || '—');
        changes.push(`${FIELD_NAMES[k]}: ${txt(old[k])} → ${txt(j[k])}`);
      }
    }
    if (!Object.keys(patch).length) { same++; continue; }
    if (patch.units) {
      const newPax = Object.values(j.pax);
      for (const [pid, p] of Object.entries(old.pax || {})) {
        const np = newPax.find(x => norm(x.name) === norm(p.name));
        patch[`pax.${pid}.units`] = np ? np.units : [];
      }
    }
    patch.sig = jobSignature({ ...old, ...patch });
    updates.push({ old, j, patch, changes: changes.length ? changes : ['küçük değişiklik'] });
  }
  return { fresh, updates, same };
}

/* ================================================================== */
/*  Ayarlar                                                            */
/* ================================================================== */
function openSettings() {
  const st = S.settings;
  const dayJobs = S.jobs.filter(j => j.day === S.day);
  openSheet({
    title: 'Ayarlar',
    wide: true,
    body: `
      <section class="set-sec">
        <h3>Hesap</h3>
        <div class="set-row"><div><b>${esc(S.me?.name || '')}</b><small>${S.store.mode === 'firebase' ? 'Ortak liste · canlı senkron' : 'Yerel mod · veriler sadece bu cihazda'}</small></div>
          <button class="btn sm" data-logout>${icon('logout')} Çıkış</button></div>
        ${S.store.shareLink ? `<div class="set-row"><div><b>Ekip linki</b><small>Arkadaşlarına bunu gönder, linke tıklayıp adlarını yazmaları yeterli</small></div>
          <button class="btn sm primary" data-share>${icon('copy')} Linki kopyala</button></div>` : ''}
      </section>

      <section class="set-sec">
        <h3>Karşılama</h3>
        <div class="form-grid">
          <label class="field">Varsayılan çıkış kapısı<input data-s="defaultGate" inputmode="numeric" maxlength="6" value="${esc(st.defaultGate || GATE)}"></label>
        </div>
        <p class="muted small">Kapısı ayrıca yazılmamış bütün işlerde bu görünür. Tek bir işin kapısını değiştirmek için karttaki kapıya dokun.</p>
      </section>

      <section class="set-sec">
        <h3>Uçuş takibi</h3>
        <div class="set-row"><div><b>Otomatik takip</b><small>${cfg.workerUrl ? 'Açık · FlightAware AeroAPI' : 'Kapalı · KURULUM.md 3. adım'}</small></div>
          ${cfg.workerUrl ? `<button class="btn sm" data-usage>${icon('refresh')} Kullanım</button>` : ''}</div>
        ${S.usage ? `<p class="muted small" data-usage-txt>Bugün ${S.usage.count} / ${S.usage.limit} sorgu kullanıldı.</p>` : '<p class="muted small" data-usage-txt></p>'}
        <div class="form-grid">
          <label class="field">Yenileme aralığı (dk)<input type="number" min="3" max="60" data-s="pollMin" value="${esc(st.pollMin)}"></label>
          <label class="field">THY uçuş durumu sayfası<input data-s="thyUrl" value="${esc(st.thyUrl)}"></label>
        </div>
      </section>

      <div class="row-btns"><button class="btn primary big" data-save>Kaydet</button></div>

      <section class="set-sec danger-zone">
        <h3>Temizlik</h3>
        <div class="set-row"><div><b>Seçili günün işlerini sil</b><small>${esc(fmtDayLabel(S.day).main)} · ${dayJobs.length} iş</small></div>
          <button class="btn sm danger" data-delday ${dayJobs.length ? '' : 'disabled'}>${icon('trash')} Sil</button></div>
        <div class="set-row"><div><b>Tüm işleri sil</b><small>${S.jobs.length} iş · 10 gün bitince</small></div>
          <button class="btn sm danger" data-delall ${S.jobs.length ? '' : 'disabled'}>${icon('trash')} Hepsini sil</button></div>
      </section>`,
    onMount: (b, close) => {
      b.querySelector('[data-save]').onclick = async () => {
        const patch = {};
        b.querySelectorAll('[data-s]').forEach(i => { patch[i.dataset.s] = i.type === 'number' ? +i.value : i.value.trim(); });
        if (!patch.defaultGate) patch.defaultGate = GATE;
        await S.store.saveSettings(patch);
        toast('Ayarlar kaydedildi', 'ok');
        close();
      };
      b.querySelector('[data-share]')?.addEventListener('click', async () => {
        const link = S.store.shareLink();
        try { await navigator.clipboard.writeText(link); toast('Ekip linki kopyalandı, WhatsApp grubuna yapıştır', 'ok'); }
        catch { window.prompt('Ekip linki', link); }
      });
      b.querySelector('[data-logout]').onclick = async () => {
        await S.store.logout();
        location.reload();
      };
      b.querySelector('[data-usage]')?.addEventListener('click', async () => {
        try { const r = await getUsage(cfg); S.usage = r.usage; b.querySelector('[data-usage-txt]').textContent = `Bugün ${r.usage.count} / ${r.usage.limit} sorgu kullanıldı.`; }
        catch (e) { b.querySelector('[data-usage-txt]').textContent = e.message; }
      });
      b.querySelector('[data-delday]').onclick = async () => {
        if (!await confirmSheet(`${fmtDayLabel(S.day).main} gününün ${dayJobs.length} işi silinsin mi?`, 'Sil', true)) return;
        await S.store.deleteJobs(dayJobs.map(j => j.id));
        toast('Günün işleri silindi', 'ok');
        close();
      };
      b.querySelector('[data-delall]').onclick = async () => {
        if (!await confirmSheet(`Tüm ${S.jobs.length} iş kalıcı olarak silinsin mi? Bu geri alınamaz.`, 'Hepsini sil', true)) return;
        await S.store.deleteJobs(S.jobs.map(j => j.id));
        toast('Tüm işler silindi', 'ok');
        close();
      };
    },
  });
}

/* ================================================================== */
/* ---------- Açık / koyu tema ---------- */
const darkMq = window.matchMedia?.('(prefers-color-scheme: dark)');
function currentTheme() {
  const t = document.documentElement.dataset.theme;
  return t === 'light' || t === 'dark' ? t : (darkMq?.matches ? 'dark' : 'light');
}
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('karsilama.theme', t); } catch { /* yok */ }
  paintThemeBtn();
}
function paintThemeBtn() {
  const b = document.getElementById('theme-btn');
  const dark = currentTheme() === 'dark';
  if (b) { b.innerHTML = icon(dark ? 'sun' : 'moon'); b.title = dark ? 'Açık temaya geç' : 'Koyu temaya geç'; }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#121924' : '#ffffff');
}
darkMq?.addEventListener?.('change', paintThemeBtn);
paintThemeBtn();

function fillIcons(root) {
  $$('[class^="i-"],[class*=" i-"]', root).forEach(el => {
    const name = [...el.classList].find(c => c.startsWith('i-')).slice(2);
    el.outerHTML = icon(name);
  });
}


/* ================================================================== */
/*  Ekran görüntüsünden şoför / araç ekleme                            */
/* ================================================================== */
const carCtx = j => ({
  id: j.id, gun: j.day, saat: j.time, tur: j.kind === 'donus' ? 'dönüş' : 'geliş',
  ucus: (j.units || []).map(u => u.flight).filter(Boolean).join(', '),
  yolcular: Object.values(j.pax || {}).filter(p => !p.removed).map(p => p.name),
});
const jobLabel = j => `${fmtDayLabel(j.day).main} ${j.time || ''} · ${(j.units || []).map(u => u.flight).filter(Boolean).join('+') || j.service || ''} · ${Object.values(j.pax || {}).filter(p => !p.removed).map(p => p.name).join(', ')}`;

// Model eşleştiremezse: yolcu adı kelimeleri + uçuş no ile kendimiz bul
function localScore(f, j) {
  const words = new Set(Object.values(j.pax || {}).flatMap(p => norm(p.name).split(/\s+/)).filter(w => w.length > 2));
  let sc = 0;
  for (const n of f.names) for (const w of norm(n).split(/\s+/)) if (w.length > 2 && words.has(w)) sc += 2;
  const fl = norm(f.flight).replace(/\s/g, '');
  if (fl && (j.units || []).some(u => norm(u.flight).replace(/\s/g, '') === fl)) sc += 3;
  if (f.time && f.time === j.time) sc += 1;
  return sc;
}
function bestLocal(found, j) {
  let best = null, bs = 0;
  for (const f of found) { const sc = localScore(f, j); if (sc > bs) { bs = sc; best = f; } }
  return bs >= 2 ? best : null;
}

function openCarsFromImage() {
  const today = todayStr();
  const pool = S.jobs.filter(j => j.day >= today || j.day === S.day).sort((a, b) => (a.day + a.time).localeCompare(b.day + b.time));
  openSheet({
    title: 'Araçları ekran görüntüsünden ekle',
    wide: true,
    body: `<div class="cars-img">
      <p class="muted">Transfer firmasından gelen mesajın / listenin ekran görüntüsünü seç. Şoför, telefon ve plaka okunur,
        doğru yolcuya eşlenir. Kaydetmeden önce kontrol edersin.</p>
      <label class="btn primary big car-pick">${icon('camera')}<span>Ekran görüntüsü seç</span><input type="file" accept="image/*" hidden data-file></label>
      <div data-out></div>
    </div>`,
    onMount(b, close) {
      const out = b.querySelector('[data-out]');
      const pickBtn = b.querySelector('.car-pick span');
      b.querySelector('[data-file]').onchange = async e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (!S.store.readCars) return toast('Resim okuma sadece canlı modda çalışır.', 'error');
        pickBtn.textContent = 'Okunuyor… (10-20 sn)';
        out.innerHTML = '';
        let found, shot = null;
        try { shot = await compress(file); } catch { /* görsel eklenmez, okuma yine denenir */ }
        try { found = await S.store.readCars(file, pool.map(carCtx)); }
        catch (err) { toast(err.message, 'error'); pickBtn.textContent = 'Ekran görüntüsü seç'; return; }
        pickBtn.textContent = 'Başka ekran görüntüsü seç';
        if (!found.length) { out.innerHTML = '<p class="banner">Resimde şoför / plaka bilgisi bulunamadı.</p>'; return; }
        for (const f of found) {
          if (!f.job) {
            let best = null, bs = 0;
            for (const j of pool) { const sc = localScore(f, j); if (sc > bs) { bs = sc; best = j; } }
            if (bs >= 2) f.job = best.id;
          }
        }
        const opts = sel => `<option value="">— eşleşmedi, iş seç —</option>` + pool.map(j => `<option value="${j.id}" ${j.id === sel ? 'selected' : ''}>${esc(jobLabel(j))}</option>`).join('');
        out.innerHTML = `<div class="car-rows">${found.map((f, i) => `
          <div class="car-row" data-i="${i}">
            <label class="car-check"><input type="checkbox" ${f.job ? 'checked' : ''} data-on></label>
            <div class="car-main">
              <div class="car-who">${icon('car')} <b>${esc(f.driverName || 'Şoför adı yok')}</b>
                ${f.plate ? `<span class="tag plate">${esc(f.plate)}</span>` : ''}${f.vehicle ? `<span class="tag">${esc(f.vehicle)}</span>` : ''}
                ${f.driverPhone ? `<span class="muted small">${esc(f.driverPhone)}</span>` : ''}</div>
              ${f.names.length || f.flight ? `<div class="muted small">Resimde: ${esc([f.names.join(', '), f.flight, f.time].filter(Boolean).join(' · '))}</div>` : ''}
              <select data-job>${opts(f.job)}</select>
              <div class="car-warn small" data-warn></div>
            </div>
          </div>`).join('')}</div>
          <div class="row-btns sticky"><button class="btn primary big" data-save>Seçilenleri kaydet</button></div>`;
        const rows = [...out.querySelectorAll('.car-row')];
        const refresh = () => {
          let n = 0;
          rows.forEach(r => {
            const id = r.querySelector('[data-job]').value;
            const on = r.querySelector('[data-on]');
            if (!id) on.checked = false;
            const j = S.jobs.find(x => x.id === id);
            r.querySelector('[data-warn]').textContent = j && (j.plate || j.driverName) ? `Bu işte zaten araç var (${[j.plate, j.driverName].filter(Boolean).join(' · ')}), üzerine yazılır.` : '';
            r.classList.toggle('off', !on.checked);
            if (on.checked) n++;
          });
          const btn = out.querySelector('[data-save]');
          btn.disabled = !n;
          btn.textContent = n ? `Seçilenleri kaydet (${n})` : 'Kaydedilecek eşleşme yok';
        };
        rows.forEach(r => {
          r.querySelector('[data-job]').onchange = e => { if (e.target.value) r.querySelector('[data-on]').checked = true; refresh(); };
          r.querySelector('[data-on]').onchange = refresh;
        });
        refresh();
        out.querySelector('[data-save]').onclick = async () => {
          const todo = rows.filter(r => r.querySelector('[data-on]').checked && r.querySelector('[data-job]').value)
            .map(r => ({ f: found[+r.dataset.i], j: S.jobs.find(x => x.id === r.querySelector('[data-job]').value) })).filter(x => x.j);
          const undo = [];
          try {
            const fileId = shot && todo.length ? await S.store.addFile(shot.data, { jobs: todo.map(t => t.j.id) }) : null;
            for (const { f, j } of todo) {
              const patch = {};
              if (fileId) patch[`att.${fileId}`] = { thumb: shot.thumb, at: Date.now(), by: S.me?.name || '', kind: 'arac' };
              for (const k of ['driverName', 'driverPhone', 'plate', 'vehicle']) if (f[k]) patch[k] = f[k];
              undo.push([j.id, Object.fromEntries(Object.keys(patch).map(k => [k, k.startsWith('att.') ? null : j[k] || '']))]);
              await S.store.updateJob(j.id, patch);
            }
            toast(`${todo.length} işe araç eklendi`, 'ok', { label: 'Geri al', fn: () => Promise.all(undo.map(([id, p]) => S.store.updateJob(id, p))) });
            close();
          } catch (err) { toast('Kaydedilemedi: ' + err.message, 'error'); }
        };
      };
    },
  });
}

/* ================================================================== */
/*  Görseller: ekran görüntüsü / fotoğraf işe eklenir, ekip görür      */
/* ================================================================== */
const attList = job => Object.entries(job.att || {}).filter(([, a]) => a && a.thumb)
  .map(([id, a]) => ({ id, ...a })).sort((a, b) => (a.at || 0) - (b.at || 0));
const compress = async file => (await import('./image.js')).compressImage(file);

function pickFile(onFile) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/*';
  inp.onchange = () => { const f = inp.files?.[0]; if (f) onFile(f); };
  inp.click();
}

async function attachShot(job, shot, kind = 'gorsel') {
  if (!S.store.addFile) throw new Error('Görsel ekleme bu modda yok.');
  const id = await S.store.addFile(shot.data, { job: job.id });
  return { [`att.${id}`]: { thumb: shot.thumb, at: Date.now(), by: S.me?.name || '', kind } };
}

function pickImageFor(job) {
  pickFile(async file => {
    toast('Görsel ekleniyor…');
    try {
      const shot = await compress(file);
      await S.store.updateJob(job.id, await attachShot(job, shot));
      S.openJob = job.id;
      toast('Görsel işe eklendi', 'ok');
    } catch (e) { toast('Görsel eklenemedi: ' + e.message, 'error'); }
  });
}

const dayOf = t => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });

function openImageViewer(job, id) {
  const a = job.att?.[id];
  openSheet({
    title: 'Görsel',
    wide: true,
    body: `<div class="viewer"><img src="${a?.thumb || ''}" alt="" data-img class="blur">
      <div class="viewer-meta muted small">${a?.by ? esc(a.by) + ' · ' : ''}${a?.at ? esc(fmtDayLabel(dayOf(a.at)).main + ' ' + fmtTime(new Date(a.at))) : ''}</div></div>
      <div class="row-btns"><button class="btn danger-ghost" data-del>${icon('trash')} Görseli kaldır</button><span class="spacer"></span><button class="btn" data-close-v>Kapat</button></div>`,
    onMount: async (b, close) => {
      b.querySelector('[data-close-v]').onclick = close;
      b.querySelector('[data-del]').onclick = async () => {
        if (!await confirmSheet('Bu görsel işten kaldırılsın mı?', 'Kaldır', true)) return;
        const old = job.att[id];
        await S.store.updateJob(job.id, { [`att.${id}`]: null });
        toast('Görsel kaldırıldı', 'ok', { label: 'Geri al', fn: () => S.store.updateJob(job.id, { [`att.${id}`]: old }) });
        close();
      };
      try {
        const data = await S.store.getFile(id);
        const img = b.querySelector('[data-img]');
        if (data && img) { img.src = data; img.classList.remove('blur'); }
        else if (img) b.querySelector('.viewer-meta').textContent = 'Görselin büyük hali bulunamadı.';
      } catch (e) { toast('Görsel açılamadı: ' + e.message, 'error'); }
    },
  });
}

// Tek işe araç / şoför: kayıtlı şoförden seç, elle yaz ya da ekran görüntüsü yükle (okunur + işe eklenir)
function openCarSheet(job) {
  const v = viewJob(job);
  const drivers = knownDrivers();
  let shot = null;
  const field = (k, label, attrs = '') => `<label class="field">${label}<input data-k="${k}" value="${esc(job[k] || '')}" ${attrs}></label>`;
  openSheet({
    title: hasCar(job) ? 'Aracı / şoförü değiştir' : 'Araç / şoför ata',
    body: `<div class="car-sheet">
      <div class="cs-job"><b>${v.eta ? fmtTime(v.eta) : esc(job.time || '—')}</b><div><span>${esc(v.pax.map(p => p.name).join(', ') || 'Yolcu yok')}</span>
        <small class="muted">${esc([fmtDayLabel(job.day).main, (job.units || []).map(u => u.flight).filter(Boolean).join(' + '), job.dest].filter(Boolean).join(' · '))}</small></div></div>
      <label class="shot-pick" data-pick>${icon('camera')}<span><b>Ekran görüntüsü yükle</b><small>Şoför mesajını / listeyi seç. Bilgiler okunur, görsel bu işe eklenir.</small></span><input type="file" accept="image/*" hidden data-file></label>
      <div class="shot-prev hidden" data-prev><img alt="" data-pimg><div class="shot-side"><div class="shot-st" data-st></div><button type="button" class="link small" data-rm>Görseli çıkar</button></div></div>
      ${drivers.length ? `<div class="drv-pick"><span class="muted small">Kayıtlı şoförler</span>${drivers.map((d, i) => `<button type="button" class="chip" data-drv="${i}">${esc(d.name)}${d.plate ? ` <span class="plate">${esc(d.plate)}</span>` : ''}</button>`).join('')}</div>` : ''}
      <div class="form-grid">
        ${field('driverName', 'Şoför adı', 'autocomplete="off"')}
        ${field('driverPhone', 'Şoför telefonu', 'inputmode="tel" autocomplete="off" placeholder="05xx xxx xx xx"')}
        ${field('plate', 'Plaka', 'autocapitalize="characters" autocomplete="off" placeholder="34 ABC 123"')}
        ${field('vehicle', 'Araç tipi', 'autocomplete="off" placeholder="ör. Vito"')}
      </div>
      <div class="row-btns sticky ed-foot">
        ${hasCar(job) ? `<button type="button" class="btn danger-ghost" data-clear>${icon('trash')}<span>Kaldır</span></button>` : ''}
        <span class="spacer"></span>
        <button type="button" class="btn" data-cancel>Vazgeç</button>
        <button type="button" class="btn primary" data-save>${icon('check')} Kaydet</button>
      </div></div>`,
    onMount: (b, close) => {
      const $k = k => b.querySelector(`[data-k="${k}"]`);
      const st = b.querySelector('[data-st]');
      b.querySelectorAll('[data-drv]').forEach(c => c.onclick = () => {
        const d = drivers[+c.dataset.drv];
        $k('driverName').value = d.name; $k('driverPhone').value = d.phone; $k('plate').value = d.plate;
      });
      $k('plate').addEventListener('blur', () => { $k('plate').value = $k('plate').value.toLocaleUpperCase('tr').replace(/\s+/g, ' ').trim(); });
      b.querySelector('[data-cancel]').onclick = close;
      b.querySelector('[data-rm]').onclick = () => {
        shot = null;
        b.querySelector('[data-prev]').classList.add('hidden');
        b.querySelector('[data-pick]').classList.remove('hidden');
      };
      b.querySelector('[data-file]').onchange = async e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        try { shot = await compress(file); } catch (err) { toast('Görsel açılamadı: ' + err.message, 'error'); return; }
        b.querySelector('[data-pimg]').src = shot.data;
        b.querySelector('[data-prev]').classList.remove('hidden');
        b.querySelector('[data-pick]').classList.add('hidden');
        st.className = 'shot-st busy';
        st.innerHTML = '<span class="spinner sm"></span> Bilgiler okunuyor…';
        try {
          if (!S.store.readCars) throw new Error('Otomatik okuma bu modda yok. Bilgileri görsele bakarak yaz.');
          const found = await S.store.readCars(file, [carCtx(job)]);
          const pick = found.find(f => f.job === job.id) || bestLocal(found, job) || found[0];
          if (!pick) throw new Error('Görselde şoför / plaka bulunamadı. Bilgileri elle yaz.');
          for (const k of ['driverName', 'driverPhone', 'plate', 'vehicle']) if (pick[k]) $k(k).value = pick[k];
          st.className = 'shot-st ok';
          st.textContent = 'Bilgiler dolduruldu, kontrol edip kaydet.';
        } catch (err) {
          st.className = 'shot-st warn';
          st.textContent = err.message;
        }
      };
      b.querySelector('[data-clear]')?.addEventListener('click', async () => {
        const undo = Object.fromEntries(['driverName', 'driverPhone', 'plate', 'vehicle'].map(k => [k, job[k] || '']));
        await S.store.updateJob(job.id, { driverName: '', driverPhone: '', plate: '', vehicle: '' });
        toast('Araç kaldırıldı', 'ok', { label: 'Geri al', fn: () => S.store.updateJob(job.id, undo) });
        close();
      });
      b.querySelector('[data-save]').onclick = async e => {
        const btn = e.currentTarget;
        const vals = Object.fromEntries(['driverName', 'driverPhone', 'plate', 'vehicle'].map(k => [k, $k(k).value.trim()]));
        if (!vals.driverName && !vals.plate && !vals.driverPhone && !shot) { toast('Şoför adı, plaka ya da görsel ekle.', 'warn'); return; }
        btn.disabled = true;
        try {
          const patch = {}, undo = {};
          for (const [k, val] of Object.entries(vals)) if ((job[k] || '') !== val) { patch[k] = val; undo[k] = job[k] || ''; }
          if (shot) {
            const a = await attachShot(job, shot, 'arac');
            Object.assign(patch, a);
            Object.keys(a).forEach(k => { undo[k] = null; });
          }
          if (!Object.keys(patch).length) { close(); return; }
          await S.store.updateJob(job.id, patch);
          toast(shot ? 'Araç bilgisi ve görsel eklendi' : 'Araç bilgisi kaydedildi', 'ok', { label: 'Geri al', fn: () => S.store.updateJob(job.id, undo) });
          close();
        } catch (err) { btn.disabled = false; toast('Kaydedilemedi: ' + err.message, 'error'); }
      };
    },
  });
}

/* ================================================================== */
/*  Kapı: karttaki kapıya dokun → değiştir (bu iş / bu günün tüm işleri) */
/* ================================================================== */
function openGateEditor(job) {
  const def = String(S.settings.defaultGate || GATE);
  const cur = gateOf(job);
  const used = [...new Set([def, ...S.jobs.map(j => j.gate).filter(Boolean).map(String)])].sort((a, b) => a.localeCompare(b, 'tr', { numeric: true }));
  const sameDay = S.jobs.filter(j => j.day === job.day && stageOf(j) < STAGES.length);
  openSheet({
    title: 'Çıkış kapısı',
    body: `<p class="muted">${esc(paxList(job).map(p => p.name).join(', '))} · ${esc(fmtDayLabel(job.day).main)} ${esc(job.time || '')}</p>
      <div class="gate-pick">${used.map(g => `<button type="button" class="gate big ${g === cur ? 'on' : ''}" data-g="${esc(g)}"><small>Kapı</small><b>${esc(g)}</b></button>`).join('')}</div>
      <label class="field">Kapı numarası<input data-gate inputmode="numeric" maxlength="6" value="${esc(cur)}" autocomplete="off"></label>
      ${sameDay.length > 1 ? `<label class="check"><input type="checkbox" data-all> Bu günün bekleyen ${sameDay.length} işinin hepsine uygula</label>` : ''}
      <div class="row-btns">${job.gate ? `<button class="btn" data-reset>Varsayılana dön (${esc(def)})</button>` : ''}<button class="btn primary big" data-save>Kaydet</button></div>`,
    onMount: (b, close) => {
      const inp = b.querySelector('[data-gate]');
      b.querySelectorAll('[data-g]').forEach(btn => btn.onclick = () => {
        inp.value = btn.dataset.g;
        b.querySelectorAll('[data-g]').forEach(x => x.classList.toggle('on', x === btn));
      });
      const apply = async g => {
        const all = b.querySelector('[data-all]')?.checked;
        const list = all ? sameDay : [job];
        const undo = list.map(j => [j.id, j.gate || '']);
        const val = g === def ? '' : g;
        await Promise.all(list.map(j => S.store.updateJob(j.id, { gate: val })));
        toast(list.length > 1 ? `${list.length} işin kapısı ${g} yapıldı` : `Kapı ${g}`, 'ok',
          { label: 'Geri al', fn: () => Promise.all(undo.map(([id, old]) => S.store.updateJob(id, { gate: old }))) });
        close();
      };
      b.querySelector('[data-save]').onclick = () => {
        const g = inp.value.trim().toUpperCase();
        if (!g) { toast('Kapı numarasını yaz.', 'warn'); return; }
        apply(g);
      };
      b.querySelector('[data-reset]')?.addEventListener('click', () => apply(def));
    },
  });
}
