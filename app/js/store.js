// Veri katmanı. config.js'de Firebase ayarı varsa ekipçe ortak (canlı) çalışır,
// yoksa "yerel mod": veriler yalnızca bu tarayıcıda saklanır (deneme için).
import { uid } from './util.js';

const FB = 'https://www.gstatic.com/firebasejs/12.19.0/';
const NAME_KEY = 'karsilama.name';
const LOGIN_AT_KEY = 'karsilama.loginAt';   // bu cihazda isimle giriş zamanı (girişleri sıfırlama için)
export const loginAt = () => Number(localStorage.getItem(LOGIN_AT_KEY)) || 0;

export async function createStore(cfg) {
  const hasFirebase = cfg.firebase && cfg.firebase.apiKey && cfg.firebase.projectId;
  return hasFirebase ? firebaseStore(cfg.firebase, cfg.team, cfg.aiFirebase) : localStore();
}

/* ------------------------------------------------------------------ */
/*  Firebase (Firestore). Hesap/şifre yok: ekibin verisi                */
/*  teams/<ekip anahtarı>/ altında durur. Anahtar paylaşılan linkin    */
/*  config.js'de sabittir; site linkini bilen herkes girer.           */
/* ------------------------------------------------------------------ */
const TEAM_KEY = 'karsilama.team';

const userDocId = name => 'u_' + String(name).toLocaleLowerCase('tr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
function deviceName() {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : 'Bilgisayar';
}

// Linkteki ekip anahtarını al, sakla ve adres çubuğundan temizle
function readTeamFromUrl() {
  const m = (location.hash + '&' + location.search).match(/[#&?]ekip=([A-Za-z0-9_-]{6,64})/);
  if (!m) return null;
  try { localStorage.setItem(TEAM_KEY, m[1]); } catch { /* yok */ }
  history.replaceState(null, '', location.pathname);
  return m[1];
}

function dropOldCache() {
  try {
    if (localStorage.getItem('karsilama.cacheDropped') === '1' || !indexedDB.databases) return;
    indexedDB.databases().then(list => {
      list.filter(d => d.name && d.name.startsWith('firestore/')).forEach(d => indexedDB.deleteDatabase(d.name));
      localStorage.setItem('karsilama.cacheDropped', '1');
    }).catch(() => {});
  } catch { /* yok */ }
}

async function firebaseStore(fbCfg, fixedTeam, aiCfg) {
  const [{ initializeApp, getApps }, fsM] = await Promise.all([
    import(FB + 'firebase-app.js'),
    import(FB + 'firebase-firestore.js'),
  ]);
  const {
    initializeFirestore, memoryLocalCache, collection, doc,
    onSnapshot, setDoc, updateDoc, deleteDoc, getDoc, writeBatch,
  } = fsM;

  const app = initializeApp(fbCfg);
  // Veriler yalnızca hafızada: telefonda IndexedDB'li çok sekmeli önbellek, sekme arka planda
  // öldürülünce açılışta kilitlenip tarayıcıyı donduruyordu. Eski önbelleği bir kez sil.
  dropOldCache();
  const db = initializeFirestore(app, { localCache: memoryLocalCache() });

  let team = fixedTeam || readTeamFromUrl() || localStorage.getItem(TEAM_KEY) || '';
  if (fixedTeam && location.hash.includes('ekip=')) history.replaceState(null, '', location.pathname);
  const name = localStorage.getItem(NAME_KEY);
  let me = team && name ? { uid: name, name } : null;

  const col = c => collection(db, 'teams', team, c);
  const ref = (c, id) => doc(db, 'teams', team, c, id);
  const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

  return {
    mode: 'firebase',
    needsTeam: () => !team,
    me: () => me,
    async login(name, code) {
      const key = (code || team || '').trim();
      if (!key) throw new Error('Ekip linkiyle aç ya da ekip kodunu yaz.');
      try {
        await getDoc(doc(db, 'teams', key, 'meta', 'settings'));
      } catch (e) {
        throw new Error(e.code === 'permission-denied' ? 'Ekip kodu yanlış. Ekip linkini tekrar aç.' : 'Bağlanılamadı: ' + e.message);
      }
      team = key;
      localStorage.setItem(TEAM_KEY, key);
      localStorage.setItem(NAME_KEY, name);
      localStorage.setItem(LOGIN_AT_KEY, String(Date.now()));
      me = { uid: name, name };
      return me;
    },
    async logout() { me = null; localStorage.removeItem(NAME_KEY); localStorage.removeItem(LOGIN_AT_KEY); },
    readImage: async file => {
      const aiApp = aiCfg?.apiKey ? (getApps().find(a => a.name === 'ai') || initializeApp(aiCfg, 'ai')) : app;
      return (await import('./image.js')).imageToRows(aiApp, FB, file);
    },
    readCars: async (file, jobs) => {
      const aiApp = aiCfg?.apiKey ? (getApps().find(a => a.name === 'ai') || initializeApp(aiCfg, 'ai')) : app;
      return (await import('./image.js')).imageToCars(aiApp, FB, file, jobs);
    },
    shareLink: () => fixedTeam ? `${location.origin}/` : `${location.origin}${location.pathname}#ekip=${team}`,
    onJobs(cb, onErr) {
      return onSnapshot(col('jobs'), { includeMetadataChanges: true }, s => {
        cb(s.docs.map(d => ({ id: d.id, ...d.data() })), { fromCache: s.metadata.fromCache, pending: s.metadata.hasPendingWrites });
      }, onErr);
    },
    onFlights(cb, onErr) {
      return onSnapshot(col('flights'), s => {
        const m = {}; s.docs.forEach(d => { m[d.id] = d.data(); }); cb(m);
      }, onErr);
    },
    onSettings(cb) {
      return onSnapshot(ref('meta', 'settings'), s => cb(s.exists() ? s.data() : {}), () => cb({}));
    },
    // Giriş yapanlar: her kişi için meta/u_<ad> (son görülme, son giriş, cihaz)
    presence(name, extra = {}) {
      if (!name) return Promise.resolve();
      return setDoc(ref('meta', userDocId(name)), { name, lastSeen: Date.now(), device: deviceName(), ...extra }, { merge: true }).catch(() => {});
    },
    onUsers(cb) {
      return onSnapshot(col('meta'), s => cb(s.docs.filter(d => d.id.startsWith('u_')).map(d => d.data())), () => cb([]));
    },
    async addJobs(list) {
      for (const part of chunks(list, 400)) {
        const b = writeBatch(db);
        part.forEach(j => { const { id, ...data } = j; b.set(ref('jobs', id || uid()), data); });
        await b.commit();
      }
    },
    updateJob: (id, patch) => updateDoc(ref('jobs', id), patch),
    async updateJobs(ids, patch) {
      const b = writeBatch(db); ids.forEach(id => b.update(ref('jobs', id), patch)); await b.commit();
    },
    async deleteJobs(ids) {
      for (const part of chunks(ids, 400)) {
        const b = writeBatch(db); part.forEach(id => b.delete(ref('jobs', id))); await b.commit();
      }
    },
    updateFlight: (id, patch) => setDoc(ref('flights', id), patch, { merge: true }),
    deleteFlight: id => deleteDoc(ref('flights', id)),
    saveSettings: patch => setDoc(ref('meta', 'settings'), patch, { merge: true }),
    // Görseller (ekran görüntüsü): ayrı koleksiyonda, sadece açınca okunur (liste hafif kalır)
    async addFile(data, extra = {}) {
      const id = uid();
      await setDoc(ref('files', id), { data, at: Date.now(), by: me?.name || '', ...extra });
      return id;
    },
    async getFile(id) { const s = await getDoc(ref('files', id)); return s.exists() ? s.data().data : null; },
    deleteFile: id => deleteDoc(ref('files', id)).catch(() => {}),
  };
}

/* ------------------------------------------------------------------ */
/*  Yerel mod (localStorage) — aynı tarayıcıdaki sekmeler arasında    */
/*  da senkron olur, böylece ortak liste davranışı denenebilir.       */
/* ------------------------------------------------------------------ */
function localStore() {
  const KEY = 'karsilama.local.v1';
  const load = () => {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
  };
  let data = { jobs: {}, flights: {}, settings: {}, ...load() };
  const subs = { jobs: new Set(), flights: new Set(), settings: new Set() };

  const emit = () => {
    const jobs = Object.entries(data.jobs).map(([id, j]) => ({ id, ...j }));
    subs.jobs.forEach(cb => cb(jobs, { fromCache: false, pending: false }));
    subs.flights.forEach(cb => cb({ ...data.flights }));
    subs.settings.forEach(cb => cb({ ...data.settings }));
  };
  const save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* kota */ }
    emit();
  };
  window.addEventListener('storage', e => {
    if (e.key === KEY) { data = { jobs: {}, flights: {}, settings: {}, ...load() }; emit(); }
  });

  // "pax.p0.status" gibi noktalı yolları uygular
  const applyPatch = (obj, patch) => {
    for (const [k, v] of Object.entries(patch)) {
      const parts = k.split('.');
      let o = obj;
      for (const p of parts.slice(0, -1)) o = o[p] = (o[p] && typeof o[p] === 'object') ? o[p] : {};
      o[parts.at(-1)] = v;
    }
  };
  const sub = (kind, cb) => { subs[kind].add(cb); setTimeout(emit, 0); return () => subs[kind].delete(cb); };

  let me = localStorage.getItem(NAME_KEY) ? { uid: 'local', name: localStorage.getItem(NAME_KEY) } : null;

  return {
    mode: 'local',
    me: () => me,
    async login(name) { localStorage.setItem(NAME_KEY, name); me = { uid: 'local', name }; return me; },
    async logout() { localStorage.removeItem(NAME_KEY); me = null; },
    onJobs: cb => sub('jobs', cb),
    onFlights: cb => sub('flights', cb),
    onSettings: cb => sub('settings', cb),
    presence: async () => {},
    onUsers: cb => { cb(me ? [{ name: me.name, lastSeen: Date.now(), device: 'bu cihaz' }] : []); return () => {}; },
    async addJobs(list) { list.forEach(j => { const { id, ...d } = j; data.jobs[id || uid()] = d; }); save(); },
    async updateJob(id, patch) { if (data.jobs[id]) { applyPatch(data.jobs[id], patch); save(); } },
    async updateJobs(ids, patch) { ids.forEach(id => data.jobs[id] && applyPatch(data.jobs[id], patch)); save(); },
    async deleteJobs(ids) { ids.forEach(id => delete data.jobs[id]); save(); },
    async updateFlight(id, patch) { data.flights[id] = { ...(data.flights[id] || {}), ...patch }; save(); },
    async deleteFlight(id) { delete data.flights[id]; save(); },
    async saveSettings(patch) { data.settings = { ...data.settings, ...patch }; save(); },
    async addFile(d) { const id = uid(); try { localStorage.setItem('karsilama.file.' + id, d); } catch { /* kota */ } return id; },
    async getFile(id) { return localStorage.getItem('karsilama.file.' + id); },
    async deleteFile(id) { localStorage.removeItem('karsilama.file.' + id); },
  };
}
