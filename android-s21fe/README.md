# Kamera Pro — Native Android (Samsung Galaxy S21 FE)

Proyek **Kotlin + Jetpack Compose + Camera2 API** — **100% gratis, offline, tanpa API key**.

## Fitur Utama
- **Deteksi lensa dinamis** (`0.6x UW`, `1x Main`, `2x Crop`, `3x Optical Tele`, `10x Hybrid`) + flag RAW/OIS/EIS/Manual
- **RAW (DNG) + JPEG**, kontrol manual Pro (ISO, shutter, AF/MF, AWB Lock, EV), OIS/EIS
- **DSLR Lokal Gratis (`LocalDslrEnhancer.kt`)**: shadow lift, highlight recovery, shadow denoise, unsharp optical clarity, dan tone curve sesuai kata kunci prompt (malam, hangat, sejuk, film, tajam, hitam putih) — diproses langsung di perangkat ke `DCIM/KameraPro`
- Horizon level dengan kunci hijau 0°, histogram langsung + peringatan highlight clip, meteran audio dB video, pratinjau LUT non-destruktif

## Build APK
- **GitHub Actions**: otomatis jalan di tab **Actions** → download artifact `kamera-pro-s21fe-debug`.
- **Android Studio**: **File > Open** → pilih folder `android-s21fe` → **Build > Build APK(s)**.
