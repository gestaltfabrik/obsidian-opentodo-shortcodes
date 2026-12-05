import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Yükleniyor…",
  "empty": "Bu filtreyle eşleşen görev yok.",
  "retry": "Tekrar dene",
  "refresh": "Yenile",
  "add-task": "Görev ekle…",
  "settings.connected": "Bağlandı",
  "settings.disconnect": "Bağlantıyı kes",
  "settings.disconnect-desc": "Token, önbelleğe alınmış projeler ve etiketler bu cihazdan kaldırılacak.",
  "settings.disconnect-btn": "Bağlantıyı kes",
  "settings.default-project": "Varsayılan proje",
  "settings.default-project-desc": "Proje filtresi olmadan oluşturulan görevler için proje (boş = Inbox)",
  "settings.server-url": "Sunucu adresi",
  "settings.server-url-desc": "OpenTodo sunucunuz (ör. todo.example.com)",
  "settings.api-token": "API anahtarı",
  "settings.api-token-desc": "Ayarlar → Entegrasyonlar → API anahtarları'ndan tam erişim anahtarı",
  "settings.connect": "Bağlantı",
  "settings.connect-desc": "Bağlantıyı test et ve senkronizasyonu başlat",
  "settings.connect-btn": "Bağlan",
};

export const templates: typeof frTemplates = {
  "show-more": (n) => `Daha fazla göster (${n})`,
  "task-count": (open, done) => {
    let s = `${open} görev`;
    if (done > 0) s += ` · ${done} tamamlandı`;
    return s;
  },
  "render-error": (msg) => `Görüntüleme hatası: ${msg}`,
  "filter-error": (msg) => `Filtre hatası: ${msg}`,
  "task-created": (title) => `Görev oluşturuldu: ${title}`,
  "create-failed": (msg) => `Oluşturma başarısız: ${msg}`,
  "update-failed": (msg) => `Güncelleme başarısız: ${msg}`,
  "connect-failed": (msg) => `Bağlantı başarısız: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: bağlantı başarısız — ${msg}`,
  "load-error": (msg) => `Görevler yüklenemedi: ${msg}`,
  "connected": (version) => `OpenTodo ${version} ile bağlandı`,
  "settings.connected-desc": (url, user, version) =>
    `${url} adresine ${user} olarak bağlandı · OpenTodo ${version}`,
};
