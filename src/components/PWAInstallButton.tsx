import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import { isTauriRuntime } from '../lib/apiClient.ts';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled || isTauriRuntime()) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[#4B77BE]/30 bg-[#4B77BE]/10 px-3 py-1.5 text-xs font-semibold text-[#4B77BE] hover:bg-[#4B77BE]/15 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
      >
        <Download className="h-3.5 w-3.5" />
        Install POS App
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[#EBDCCB] bg-white px-3 py-1.5 text-xs font-semibold text-[#4B77BE] hover:bg-[#F9F3E9] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
      >
        <Smartphone className="h-3.5 w-3.5" />
        {isIOS ? 'Install on iPad/iOS' : 'Install PWA'}
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2A1815]/45 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#EBDCCB] bg-[#FFFDF7] p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-display text-lg font-bold text-[#9E1B24]">
                  Install Dream Rolls POS Terminal
                </h3>
                <p className="mt-1 text-sm text-[#765F59]">
                  Run full-screen offline on your Sta. Mesa counter tablet or laptop.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="rounded-lg p-1.5 text-[#765F59] hover:bg-[#F9F3E9] cursor-pointer"
                aria-label="Close install instructions"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5 rounded-xl border border-[#EBDCCB] bg-white p-4 text-sm text-[#2A1815]">
              {isIOS ? (
                <>
                  <p>1. Tap the <strong>Share</strong> icon in the Safari toolbar.</p>
                  <p>2. Scroll down and select <strong>Add to Home Screen</strong>.</p>
                  <p>3. Tap <strong>Add</strong> to launch Dream Rolls in standalone kiosk mode.</p>
                </>
              ) : (
                <>
                  <p>1. Open the browser address bar or menu (Chrome / Edge).</p>
                  <p>2. Click <strong>Install Dream Rolls POS &amp; Ledger</strong> or <strong>Add to Home Screen</strong>.</p>
                  <p>3. Offline Workbox caching and IndexedDB outbox sync activate automatically.</p>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full rounded-xl bg-[#9E1B24] py-2.5 text-sm font-semibold text-white hover:bg-[#82141C] transition-colors cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};
