# Dream Rolls POS & Ledger (PWA)

Offline-first Point-of-Sale, Batch Allocation, Chilled Shelf-Life Monitor, Express Pickup Queue, and Automated Double-Entry Centavo Ledger for **Dream Rolls Classic Crepe Rolls (Sta. Mesa, Manila)**.

## Download Native Apps (Rust + Tauri v2 — 100% Offline)

Built with **Rust**, **Tauri v2**, and an embedded local **SQLite** database (`rusqlite`) — no internet or server required. Share the installer files directly to any Windows PC or Android phone/tablet:

- **Latest Downloads (Windows `.exe` & Android `.apk`):** https://github.com/ghiiisLaine/Dream-Rolls/releases/latest
- **Build Pipeline:** GitHub Actions compiles `Dream-Rolls-POS-Ledger-Windows-Setup.exe`, `Dream-Rolls-POS-Ledger-Portable.exe`, and signed `Dream-Rolls-POS-Ledger-Android.apk` automatically on every push to `main`.

## Live Web App (HTTPS PWA)

- **Live URL:** https://dream-rolls.vercel.app
- **Vercel Dashboard:** https://vercel.com/ghiiislaine/dream-rolls

### Install as a Standalone App
- **Windows / Mac / Chromebook (Chrome or Edge):** Open https://dream-rolls.vercel.app and click **Install POS App** / **Install PWA** in the top-right header (or the install icon in the address bar).
- **Android (Chrome):** Open https://dream-rolls.vercel.app and tap **Install POS App** (or menu **⋮ → Install app**).
- **iPad / iPhone (Safari):** Open https://dream-rolls.vercel.app, tap **Share**, and select **Add to Home Screen**.

## Run Locally

**Prerequisites:** Node.js

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the development server:
   ```bash
   npm run dev
   ```
3. Build for production (generates PWA `manifest.webmanifest` and Workbox `sw.js`):
   ```bash
   npm run build
   ```
