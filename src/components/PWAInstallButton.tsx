import React, { useState } from 'react';
import { Download, MonitorSmartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, isMobile, install } = usePWAInstall();
  const [showMobileGuide, setShowMobileGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={`inline-flex items-center gap-1.5 rounded-md bg-teal-700 text-white font-medium hover:bg-teal-800 transition-colors cursor-pointer ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-1.5 text-xs'
        }`}
        title="Install as Desktop / Mobile App (Works Offline, Fixed Icon)"
      >
        <Download className="w-3.5 h-3.5" />
        Install App
      </button>
    );
  }

  if (isIOS || isMobile) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowMobileGuide(true)}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          <MonitorSmartphone className="w-3.5 h-3.5 text-teal-700" />
          {isIOS ? 'Install on iPhone' : 'Mobile App'}
        </button>

        {showMobileGuide ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 no-print">
            <div className="w-full max-w-sm rounded-lg bg-white border border-slate-200 p-5 shadow-xl space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <h3 className="text-sm font-semibold text-slate-900">
                  {isIOS ? 'Install on iPhone / iPad' : 'Install as Mobile App (Android)'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowMobileGuide(false)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {isIOS ? (
                <p className="text-xs text-slate-600 leading-relaxed">
                  1. Tap the <strong>Share</strong> icon in Safari&apos;s toolbar.<br />
                  2. Scroll down and tap <strong>Add to Home Screen</strong>.<br />
                  3. Open directly from your home screen like a native mobile app.
                </p>
              ) : (
                <p className="text-xs text-slate-600 leading-relaxed">
                  1. Tap the <strong>⋮ Menu</strong> (top-right corner of Chrome).<br />
                  2. Tap <strong>Add to Home screen</strong> or <strong>Install app</strong>.<br />
                  3. Confirm <strong>Install</strong> — the app icon will appear on your phone home screen and open fullscreen!
                </p>
              )}
              <button
                type="button"
                onClick={() => setShowMobileGuide(false)}
                className="w-full rounded-md bg-teal-700 py-2 text-xs font-medium text-white hover:bg-teal-800 cursor-pointer"
              >
                Got It
              </button>
            </div>
          </div>
        ) : null}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 right-4 sm:right-auto z-50 flex items-center gap-2 rounded-md border border-amber-700/30 bg-amber-600 px-3 py-2 text-xs font-medium text-white shadow-lg no-print">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — Bills &amp; KOTs saved locally; will auto-sync on reconnect.</span>
    </div>
  );
};
