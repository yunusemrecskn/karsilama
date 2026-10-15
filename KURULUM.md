# Karşılama — Havalimanı karşılama ekibi uygulaması

Ekibin ortak, canlı yolcu takip ekranı. Telefonda uygulama gibi açılır, indirme gerekmez.

- **Ekip linki (ekibe ve yetkililere bu gönderilir):** https://your-firebase-project.web.app
  - Linke giren adını yazıp girer. Hesap, şifre, kod yok.
  - Eski `#ekip=...` linkleri de çalışmaya devam eder.

## Günlük kullanım
1. **+ Liste ekle** → gelen Excel'i **veya listenin resmini** seç (ya da Excel'den kopyala → **Yapıştır**). Tek kayıt için **+ Yeni iş** (telefonda sağ alttaki düğme).
   - Resim Gemini ile okunur (10-30 sn). Yoğunsa 1-2 dk sonra tekrar dene. Önizlemede isimleri kontrol et.
2. Önizlemede kontrol et → **ekle / güncelle**.
   - Aynı gün + aynı yolcular zaten varsa, değişen bilgiler (saat, şoför, plaka, otel, uçuş) **güncellenir**. Yolcu durumları korunur.
   - Hiç değişmemiş işler atlanır. Aynı liste iki kez yüklense de çift kayıt olmaz.
   - Listedeki bütün satırlar (otel→toplantı, dönüş transferleri dahil) eklenir. Sadece karşılamalar için önizlemede "Sadece havalimanından alınacaklar" kutusunu işaretle.
   - Notlardaki TC kimlik no ve doğum tarihleri otomatik silinir.
3. Kartlar iniş saatine göre sıralı. İnişe 2 saat kalanlar açık, diğerleri kapalı gelir, dokununca açılır.
4. Yolcu başına: **WhatsApp** (hazır mesaj) → **Yazdım** → **Karşıladım** → **Teslim et**. Tüm grup için **Hepsi araçta**.
5. **Düzenleme:** kartta **⋯ → Düzenle** (saat, uçuş, yolcu ekle/çıkar, otel, şoför, not), **Araç ata** (kayıtlı şoförü seçince telefon ve plaka dolar), **Benzer iş ekle**, **Sil**. Her değişiklikten sonra çıkan **Geri al** ile işlem geri alınır. Araç atanmamış işler üstteki özette ve **Araçsız** filtresinde görünür.
6. **Ben alıyorum** ile iş üstüne alınır, herkes kimin aldığını görür.
6. Uçuş takibi: kartlardaki **FlightAware** ve **THY** butonları. Rötar görülürse **⋯ → Rötarlı olarak işaretle**.
7. Kapı: bütün işlerde **13** (misafirler yabancı). Tek iş için rozete dokunarak değiştirilir, genel kapı Ayarlar'da.
8. Üstteki ☀/🌙 düğmesi açık/koyu temayı değiştirir (her telefonda ayrı hatırlanır).
9. Kartlarda renkli etiket = hangi listeden geldiği; turuncu DÖNÜŞ = havalimanına bırakma; sarı çerçeve = rötar.
10. 10 gün bitince: **Ayarlar → Tüm işleri sil**.

## Teknik
```
karsilama/
├── app/               site (Firebase Hosting'e yüklenen klasör)
│   ├── config.js      Firebase bağlantı ayarı
│   └── js/            app.js (arayüz), store.js (veri), importer.js (Excel okuma),
│                      flights.js (uçuş linkleri/durum), airports.js, util.js
├── firestore.rules    veritabanı kuralı: sadece teams/<ekip anahtarı>/ erişilebilir
├── firebase.json      yayın ayarı
├── worker/worker.js   (isteğe bağlı, kurulmadı) FlightAware AeroAPI vekili
└── baslat.bat         bilgisayarda yerel çalıştırma (http://127.0.0.1:8765)
```
- Firebase projesi: `your-firebase-project`
- Veritabanı: Firestore, `teams/YOUR_TEAM_KEY/{jobs, flights, meta}`
- Resim okuma: ayrı Firebase projesi `your-ai-firebase-project` (AI Logic + Gemini Developer API, ücretsiz). Okul hesabında Gemini kapalı olduğu için ayrı. Ayarı `app/config.js` → `aiFirebase`.

**Değişikliği yayına almak** (karsilama klasöründe):
```
firebase deploy --only hosting --project your-firebase-project
firebase deploy --only firestore:rules --project your-firebase-project   (kural değişirse)
```

**Ekip anahtarı:** `app/config.js` içindeki `team` ile `firestore.rules` içindeki değer aynı olmalı.

## İsteğe bağlı: otomatik rötar/iniş takibi
Şu an kapalı. Açmak için FlightAware AeroAPI anahtarı (kart ister) + Cloudflare Worker (`worker/worker.js`) gerekir.
Kurulunca `app/config.js` içindeki `workerUrl` ve `appToken` doldurulur. Kartlar rötarda turuncu/kırmızı, inişte yeşil olur.
