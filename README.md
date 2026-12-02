# Dream Rolls POS (`v1.1.0`)

Offline-first Point-of-Sale, Menu Editor, Batch Allocation, Chilled Shelf-Life Monitor, Express Pickup Queue, Live Spreadsheet Viewer, and Double-Entry Ledger for **Dream Rolls Classic Crepe Rolls (Sta. Mesa, Manila)**.

Built with **Rust + Tauri v2** and an embedded local **SQLite** database (`rusqlite`) — 100% offline with zero external server required.

## Download Native Apps (Windows `.exe` & Android `.apk`)

Share these files directly to any Windows PC or Android phone/tablet:

- **Latest Release Page:** https://github.com/ghiiisLaine/Dream-Rolls/releases/latest
- **Android App (`.apk`):** `Dream-Rolls-POS-Ledger-Android.apk` (signed for direct install)
- **Windows Installer (`.exe`):** `Dream-Rolls-POS-Ledger-Windows-Setup.exe`
- **Windows Portable (`.exe`):** `Dream-Rolls-POS-Ledger-Portable.exe`

Every push to `main` automatically compiles updated Windows `.exe` and Android `.apk` files via GitHub Actions (`.github/workflows/build-native.yml`).

## Run Locally (Development)

**Prerequisites:** Node.js (plus Rust + Tauri v2 for native builds)

1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the local dev server:
   ```bash
   npm run dev
   ```
3. Build the frontend:
   ```bash
   npm run build
   ```
