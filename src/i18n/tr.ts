import type { strings as frStrings, templates as frTemplates } from "./fr";

export const strings: typeof frStrings = {
  "loading": "Yükleniyor…",
  "empty": "Bu filtreyle eşleşen görev yok.",
  "retry": "Tekrar dene",
  "refresh": "Yenile",
  "edit-title": "Başlığı düzenle",
  "open-in-opentodo": "OpenTodo'da aç",
  "delete-task": "Görevi sil",
  "add-subtask": "Alt görev ekle…",
  "due-today": "Bugüne",
  "due-tomorrow": "Yarına",
  "due-next-week": "Bir hafta sonra",
  "clear-due": "Tarihi kaldır",
  "priority": "Öncelik",
  "subtask-created": "Alt görev oluşturuldu",
  "task-deleted": "Görev silindi",
  "title-saved": "Başlık güncellendi",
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
  "parse-error": {
    "expected-name": "İsim bekleniyor",
    "unterminated-quote": "Kapatılmamış tırnak işareti",
    "unexpected-text": (pos: number) => `${pos} konumunda beklenmeyen metin`,
    "expected-closing-paren": "Kapanan parantez bekleniyor",
    "invalid-energy": (val: string) => `Geçersiz enerji düzeyi: ${val} (deep, medium veya low)`,
    "unknown-term": (pos: number) => `${pos} konumunda bilinmeyen terim`,
    "expected-date": (pos: number) => `${pos} konumunda tarih değeri bekleniyor`,
  },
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
  "delete-confirm": (title) => `"${title}" silinsin mi?`,
  "connect-failed": (msg) => `Bağlantı başarısız: ${msg}`,
  "sync-failed": (msg) => `OpenTodo Shortcodes: bağlantı başarısız — ${msg}`,
  "load-error": (msg) => `Görevler yüklenemedi: ${msg}`,
  "connected": (version) => `OpenTodo ${version} ile bağlandı`,
  "settings.connected-desc": (url, user, version) =>
    `${url} adresine ${user} olarak bağlandı · OpenTodo ${version}`,
};
