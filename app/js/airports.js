// Havalimanı bilgileri: iç hat / dış hat ayrımı ve kod tanıma.
import { norm } from './util.js';

// Türkiye havalimanları: IATA -> [ICAO, şehir anahtar kelimeleri]
export const TR_AIRPORTS = {
  IST: ['LTFM', 'istanbul havalimani', 'istanbul airport', 'iga'],
  SAW: ['LTFJ', 'sabiha', 'gokcen'],
  ESB: ['LTAC', 'ankara', 'esenboga'],
  ADB: ['LTBJ', 'izmir', 'adnan menderes'],
  AYT: ['LTAI', 'antalya'],
  DLM: ['LTBS', 'dalaman'],
  BJV: ['LTFE', 'bodrum', 'milas'],
  ADA: ['LTAF', 'adana sakirpasa'],
  COV: ['LTDB', 'cukurova', 'adana', 'mersin'],
  GZT: ['LTAJ', 'gaziantep'],
  TZX: ['LTCG', 'trabzon'],
  KYA: ['LTAN', 'konya'],
  ASR: ['LTAU', 'kayseri'],
  VAN: ['LTCI', 'van'],
  DIY: ['LTCC', 'diyarbakir'],
  ERZ: ['LTCE', 'erzurum'],
  SZF: ['LTFH', 'samsun'],
  MLX: ['LTAT', 'malatya'],
  EZS: ['LTCA', 'elazig'],
  EDO: ['LTFD', 'edremit', 'balikesir koca seyit'],
  BAL: ['LTCJ', 'batman'],
  BGG: ['LTCU', 'bingol'],
  CKZ: ['LTBH', 'canakkale'],
  DNZ: ['LTAY', 'denizli', 'cardak'],
  ERC: ['LTCD', 'erzincan'],
  HTY: ['LTDA', 'hatay'],
  IGD: ['LTCT', 'igdir'],
  ISE: ['LTFC', 'isparta'],
  KCM: ['LTCN', 'kahramanmaras'],
  KSY: ['LTCF', 'kars'],
  KFS: ['LTAL', 'kastamonu'],
  MQM: ['LTCR', 'mardin'],
  MSR: ['LTCK', 'mus'],
  NAV: ['LTAZ', 'nevsehir', 'kapadokya'],
  NOP: ['LTCM', 'sinop'],
  OGU: ['LTCB', 'ordu', 'giresun'],
  RZV: ['LTFO', 'rize', 'artvin'],
  GNY: ['LTCS', 'sanliurfa', 'gap'],
  TEQ: ['LTBU', 'tekirdag', 'corlu'],
  USQ: ['LTBO', 'usak'],
  VAS: ['LTAR', 'sivas'],
  YEI: ['LTBR', 'bursa', 'yenisehir'],
  AJI: ['LTCO', 'agri'],
  ADF: ['LTCP', 'adiyaman'],
  BZI: ['LTBF', 'balikesir merkez'],
  KZR: ['LTBZ', 'zafer', 'kutahya'],
  AOE: ['LTBY', 'eskisehir', 'anadolu'],
  GZP: ['LTFG', 'gazipasa', 'alanya'],
  NKT: ['LTCV', 'sirnak'],
  SXZ: ['LTCL', 'siirt'],
  MZH: ['LTAP', 'amasya', 'merzifon'],
  TJK: ['LTAW', 'tokat'],
  ONQ: ['LTAS', 'zonguldak'],
  YKO: ['LTCW', 'hakkari', 'yuksekova'],
  BXN: ['LTBV', 'bodrum imsik'],
  CII: ['LTBD', 'aydin'],
  KCO: ['LTBQ', 'kocaeli', 'cengiz topel'],
};

// Bizim çalıştığımız (karşılama yapılan) havalimanları
export const HOME_AIRPORTS = ['IST', 'SAW'];

const ICAO_TO_IATA = Object.fromEntries(Object.entries(TR_AIRPORTS).map(([iata, [icao]]) => [icao, iata]));

const up = s => norm(s).toUpperCase();

// Metinden havalimanı kodunu çıkarır: "İST", "Istanbul Havalimani (IST)", "Sabiha Gökçen", "CGK" ...
export function airportCode(text) {
  if (!text) return '';
  const s = up(text);
  if (/\bIST\b|ISTANBUL HAVALIMANI|ISTANBUL AIRPORT|\bIGA\b|ISTANBUL HAVAALANI/.test(s)) return 'IST';
  if (/\bSAW\b|SABIHA/.test(s)) return 'SAW';
  const paren = s.match(/\(([A-Z]{3})\)/);
  if (paren) return paren[1];
  const t = s.trim();
  if (/^[A-Z]{3}$/.test(t)) return t;
  if (/^LT[A-Z]{2}$/.test(t)) return ICAO_TO_IATA[t] || t;
  // "... Havalimanı" geçiyorsa şehir adından bul
  if (/HAVALIMANI|HAVAALANI|AIRPORT/.test(s)) {
    const n = norm(text);
    for (const [iata, [, ...keys]] of Object.entries(TR_AIRPORTS)) if (keys.some(k => n.includes(k))) return iata;
  }
  return '';
}

export const isHomeAirport = code => HOME_AIRPORTS.includes(code);

export function toIcao(iata) {
  return TR_AIRPORTS[iata]?.[0] || iata;
}

// true: iç hat, false: dış hat, null: bilinmiyor
export function isDomesticOrigin(code) {
  if (!code) return null;
  const c = code.toUpperCase();
  if (TR_AIRPORTS[c] || ICAO_TO_IATA[c] || /^LT[A-Z]{2}$/.test(c)) return true;
  return /^[A-Z]{3,4}$/.test(c) ? false : null;
}

// Uçuş numarasından tahmin (THY iç hatları çoğunlukla TK2000–2999, TK7000–7999)
export function isDomesticFlight(flight) {
  const m = String(flight || '').match(/^TK(\d{1,4})$/);
  if (!m) return null;
  const n = +m[1];
  return (n >= 2000 && n <= 2999) || (n >= 7000 && n <= 7999);
}
