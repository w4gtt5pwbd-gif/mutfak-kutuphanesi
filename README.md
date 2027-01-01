# Mutfak Kütüphanesi

Railway üzerinde çalışan, iPad öncelikli kişisel tarif arşivi.

## Altyapı
- Uygulama: Railway web servisi
- Veritabanı: Railway PostgreSQL
- Arayüz: ilk Floot sürümünün koyu editoryal görünümü ve temel akışları
- Kalıcı kayıtlar: tarifler, malzemeler, yapılış adımları ve haftalık menü Railway PostgreSQL'de tutulur.
- Floot çalışma zamanı uygulamanın çalışması için gerekli değildir.

## Taşınan arşiv
- 168 tarif
- 682 malzeme kaydı
- 385 yapılış adımı
- 4 haftalık menü kaydı

İlk veri aktarım dosyası `data/seed.json` içindedir. Sunucu ilk açılışta Railway veritabanı boşsa bu verileri aktarır. Sonraki açılışlarda mevcut kayıtlar korunur.

## Özellikler
- Tarif arşivi, arama, kategori ve etiket filtreleri
- Tarif ekleme, düzenleme, silme ve favoriler
- YouTube, Instagram, TikTok ve web bağlantısı kaydetme
- Tarif fotoğrafı ve kaynak bağlantısı
- Haftalık menü planlama
- Menüden otomatik alışveriş listesi
- iPad ana ekranına eklenebilir PWA ve paylaşım bağlantısı desteği

Bağlantıdan malzeme veya yapılış bilgisi alınamazsa kaynak bağlantısı, başlık ve görsel yedeği kaydedilir; tarif içeriği uydurulmaz.

## Yayın
`main` dalına yapılan commit'ler Railway servisine dağıtılır. Uygulama `npm start` ile, derleme ise `npm run build` ile çalışır.
