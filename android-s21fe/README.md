# Kamera Pro — Native Android (Samsung Galaxy S21 FE)

Proyek **Kotlin + Jetpack Compose + Camera2 API** siap dibuka langsung di **Android Studio**.

## Struktur File
- `settings.gradle.kts`, `build.gradle.kts`, `gradle.properties`, `gradle/wrapper/gradle-wrapper.properties` — konfigurasi Gradle root
- `app/build.gradle.kts` — konfigurasi modul aplikasi & dependensi Compose / Camera2 / CameraX / EXIF
- `app/src/main/AndroidManifest.xml` — izin kamera, audio, getar, dan internet (HTTPS only)
- `app/src/main/java/com/kameralabs/s21fe/`
  - `CameraCapabilities.kt` — deteksi lensa logis/fisik (`0.6x UW`, `1x Main`, `2x Crop`, `3x Optical Tele`, `10x Hybrid`) + flag RAW/OIS/EIS/Manual
  - `CameraController.kt` — sesi Camera2, RAW DNG + JPEG, OIS/EIS, kontrol Pro manual, tap-to-focus/AE-AF lock, histogram, audio meter dB, video
  - `CameraHudState.kt` — ViewModel + StateFlow + sensor horizon Rotation Vector
  - `CameraScreen.kt` — UI Jetpack Compose AMOLED (`#05070B` / `#0D131F`) berbahasa Indonesia
  - `AiDslrClient.kt` — client **AI DSLR (FLUX Kontext)** yang memanggil backend `POST /api/ai-cam/enhance`
  - `MainActivity.kt` — izin runtime & lifecycle

## Cara Build APK di Android Studio
1. Ekstrak ZIP, lalu buka folder **`android-s21fe`** lewat **File > Open** di Android Studio (Ladybug / terbaru).
2. Tunggu **Gradle Sync** selesai (Android Studio akan mengunduh Gradle `8.9` otomatis).
3. *(Opsional untuk AI DSLR)* Salin `local.properties.example` menjadi `local.properties`, lalu isi:
   ```properties
   AI_ENHANCE_BACKEND_URL=https://url-backend-kamu.run.app
   ```
   atau isi langsung di dalam aplikasi lewat **Pengaturan > URL Server AI DSLR**.
   Pastikan `FAL_KEY` hanya disimpan di server backend (`Settings > Secrets`), **bukan** di dalam APK.
4. Sambungkan **Samsung Galaxy S21 FE** (USB Debugging aktif) lalu klik **Run** atau **Build > Build Bundle(s) / APK(s) > Build APK(s)**.
