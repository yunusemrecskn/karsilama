// Resim olarak gelen listeyi (Excel ekran görüntüsü, fotoğraf, WhatsApp mesajı)
// Gemini ile tabloya çevirir. Çıktı, Excel okumasıyla aynı: satır dizisi (ilk satır başlık).
// Firebase AI Logic kullanılır: anahtar gerekmez, Firebase projesinden çalışır.

const PROMPT = `Bu resim, havalimanında karşılanacak yolcuların listesi.
Resimdeki tabloyu HİÇBİR ŞEYİ DEĞİŞTİRMEDEN satır satır aktar.
- Çıktı: JSON dizi dizisi. İlk satır sütun başlıkları, sonraki her satır bir yolcu.
- Başlıklar ve hücreler resimde nasıl yazıyorsa aynen yaz (isim, telefon, uçuş no, tarih, saat, araç, otel...).
- Birden fazla satıra yayılmış (birleştirilmiş) hücreyi her yolcunun satırına tekrar yaz.
- Boş ayırıcı satırları ve renkli boş satırları atla.
- Resim tablo değil de mesaj/liste ise şu başlıklarla tabloya çevir: Ad Soyad, Telefon, Tarih, Saat, Uçuş, Nereden, Araç, Şoför, Plaka, Otel, Not
  (olmayan bilgiyi boş bırak).
- Uydurma bilgi ekleme. Okunamayan yeri boş bırak.`;

// flash-lite: hızlı ve ücretsiz kotası geniş; yoğunluk/kota olursa sıradakine geçilir
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-flash-latest'];

// Büyük fotoğrafları küçült (yazı okunur kalsın diye uzun kenar en fazla 2400px)
async function toBase64(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.92).split(',')[1];
}

// Ekibe kaydedilecek görsel: Firestore belgesine sığsın diye küçültülür (~100-300 KB) + küçük önizleme
export async function compressImage(file) {
  const bmp = await createImageBitmap(file);
  const draw = (max, q) => {
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', q);
    c.width = c.height = 0;   // telefonda tuval hafızasını hemen bırak
    return url;
  };
  let data = draw(1600, 0.75);
  for (const [m, q] of [[1400, 0.65], [1100, 0.6], [900, 0.55]]) { if (data.length < 900000) break; data = draw(m, q); }
  const thumb = draw(220, 0.6);
  bmp.close?.();
  return { data, thumb };
}

async function ask(app, fbUrl, file, prompt) {
  const [ai, data] = await Promise.all([import(fbUrl + 'firebase-ai.js'), toBase64(file)]);
  const inst = ai.getAI(app, { backend: new ai.GoogleAIBackend() });
  let lastErr;
  for (const model of MODELS) {
    try {
      const m = ai.getGenerativeModel(inst, { model, generationConfig: { responseMimeType: 'application/json', temperature: 0 } });
      const r = await m.generateContent([prompt, { inlineData: { mimeType: 'image/jpeg', data } }]);
      return JSON.parse(r.response.text().replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch (e) {
      lastErr = e;
      // model yoksa, yoğunsa ya da kotası dolduysa sıradakini dene
      if (!/not found|404|not supported|no longer available|high demand|overloaded|unavailable|500|503|429|quota|RESOURCE_EXHAUSTED/i.test(e.message)) break;
    }
  }
  const msg = String(lastErr?.message || lastErr);
  if (/App Check|app-check|appcheck|401|UNAUTHENTICATED/i.test(msg)) {
    throw new Error('Otomatik okuma şu an kapalı (Firebase App Check). Görsel yine eklenir, bilgileri ona bakarak yaz.');
  }
  if (/api-not-enabled|has not been used|disabled|PERMISSION_DENIED|403/i.test(msg)) {
    throw new Error('Resim okuma henüz açılmamış (Firebase konsolunda AI Logic açılmalı).');
  }
  if (/quota|429|RESOURCE_EXHAUSTED|high demand|overloaded|unavailable|500|503/i.test(msg)) throw new Error('Resim okuma şu an yoğun, 1-2 dakika sonra tekrar dene.');
  throw new Error('Resim okunamadı: ' + msg);
}

export async function imageToRows(app, fbUrl, file) {
  const rows = await ask(app, fbUrl, file, PROMPT);
  if (!Array.isArray(rows) || !rows.length) throw new Error('Resimde liste bulunamadı.');
  return rows.map(row => (Array.isArray(row) ? row : Object.values(row || {})).map(v => (v == null ? '' : String(v))));
}

// Şoför / araç bilgisi içeren ekran görüntüsü (WhatsApp mesajı, transfer firması tablosu, SMS...)
// jobs: [{ id, gun, saat, ucus, yolcular }] — model her aracı bu işlerden birine eşler.
export async function imageToCars(app, fbUrl, file, jobs) {
  const prompt = `Bu resimde havalimanı transferleri için şoför / araç bilgisi var (WhatsApp mesajı, tablo, SMS olabilir).
Resimdeki HER araç ataması için bir nesne çıkar:
{"job": "<aşağıdaki listeden eşleşen işin id'si, emin değilsen null>", "yolcular": ["resimde yazan yolcu adları"], "ucus": "", "saat": "", "sofor": "şoför adı soyadı", "telefon": "şoför telefonu", "plaka": "plaka", "arac": "araç tipi (Vito, Sprinter...)"}
Kurallar:
- Bilgileri resimde nasıl yazıyorsa öyle yaz, uydurma. Olmayan alanı "" bırak.
- Eşleştirmeyi yolcu adı (kısmi/soyadı olabilir, Türkçe karakter farkı olabilir), uçuş no ve saate göre yap.
- Bir şoför birden çok işe atanmışsa her iş için ayrı nesne yaz.
- Çıktı yalnızca JSON dizi.
İş listesi:
${JSON.stringify(jobs)}`;
  const out = await ask(app, fbUrl, file, prompt);
  const list = Array.isArray(out) ? out : Array.isArray(out?.items) ? out.items : [];
  const s = v => (v == null ? '' : String(v)).trim();
  return list.map(o => ({
    job: jobs.some(j => j.id === o.job) ? o.job : null,
    names: (Array.isArray(o.yolcular) ? o.yolcular : [o.yolcular]).map(s).filter(Boolean),
    flight: s(o.ucus), time: s(o.saat),
    driverName: s(o.sofor), driverPhone: s(o.telefon), plate: s(o.plaka).toUpperCase(), vehicle: s(o.arac),
  })).filter(o => o.driverName || o.driverPhone || o.plate);
}
