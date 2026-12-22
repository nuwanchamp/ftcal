import { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  onLightBackdrop?: boolean;
}

export function PWAInstallButton({ onLightBackdrop = false }: PWAInstallButtonProps) {
  const { isInstalled, canPromptNative, shouldShowIOSGuide, promptInstall } = usePWAInstall();
  const [showIOSModal, setShowIOSModal] = useState(false);

  if (isInstalled || (!canPromptNative && !shouldShowIOSGuide)) {
    return null;
  }

  const handleClick = () => {
    if (canPromptNative) {
      void promptInstall();
    } else if (shouldShowIOSGuide) {
      setShowIOSModal(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        aria-label="Install Vecta Form app"
        className={`pointer-events-auto flex whitespace-nowrap shrink-0 items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
          onLightBackdrop
            ? 'border-[#1c1f23]/18 bg-white/85 text-[#1c1f23] hover:border-[#2563eb]/60 hover:text-[#2563eb]'
            : 'border-white/15 bg-[#14171b]/88 text-[#60a5fa] hover:border-[#3b82f6]/70 hover:bg-[#1c2026]'
        }`}
      >
        <Download className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Install</span>
      </button>

      {showIOSModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center"
          onClick={() => setShowIOSModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Install Vecta Form on iPhone or iPad"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-white/12 bg-[#14171b] p-5 text-[#f2f4f7] shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-semibold text-white">
                  Install Vecta Form
                </h3>
                <p className="mt-1 text-xs text-[#9aa5b1]">
                  Add this app to your Home Screen for full-screen offline access.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowIOSModal(false)}
                aria-label="Close install instructions"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-[#9aa5b1] hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <ol className="mt-4 space-y-2.5 text-sm text-[#d4dbe3]">
              <li className="flex items-center gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/10 font-mono text-xs text-[#60a5fa]">
                  1
                </span>
                <span className="inline-flex items-center gap-1.5">
                  Tap the <Share className="inline h-4 w-4 text-[#60a5fa]" /> Share button in Safari.
                </span>
              </li>
              <li className="flex items-center gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/10 font-mono text-xs text-[#60a5fa]">
                  2
                </span>
                <span>Scroll and tap Add to Home Screen.</span>
              </li>
              <li className="flex items-center gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/10 font-mono text-xs text-[#60a5fa]">
                  3
                </span>
                <span>Tap Add to launch Vecta Form as an app.</span>
              </li>
            </ol>
          </div>
        </div>
      )}
    </>
  );
}
