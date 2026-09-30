// Kurulum ayarları — KURULUM.md'deki adımlarla doldurulur.
// Boş bırakılırsa uygulama "yerel mod"da çalışır (veriler sadece bu cihazda, deneme için).
export default {
  // Firebase konsolu > Proje ayarları > Web uygulaması > firebaseConfig
  firebase: {
    apiKey: '',
    authDomain: '',
    projectId: '',
    appId: '',
  },

  // Ekip anahtarı (firestore.rules'taki ile aynı). Link direkt açılır, kod sorulmaz.
  team: '',

  // Resim okuma (Gemini) için ayrı Firebase projesi — kişisel hesapta (okul hesabında Gemini kapalı).
  // Boşsa resim okuma yukarıdaki ana projeyi dener.
  aiFirebase: {
    apiKey: '',
    authDomain: '',
    projectId: '',
    appId: '',
  },

  // Cloudflare Worker adresi (FlightAware vekili), ör. 'https://karsilama-ucus.kullanici.workers.dev'
  workerUrl: '',

  // Worker'daki APP_TOKEN ile aynı rastgele metin
  appToken: '',
};
