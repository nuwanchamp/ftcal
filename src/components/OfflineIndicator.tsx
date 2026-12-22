import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed left-1/2 top-[calc(52px+env(safe-area-inset-top))] z-40 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-2 rounded-xl border border-amber-400/40 bg-[#14171b] px-3 py-2 text-[11px] font-medium text-amber-200 shadow-lg sm:top-16 sm:px-3.5 sm:text-xs"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-300" />
      <span className="truncate">Offline — using cached anatomy &amp; local routine</span>
    </div>
  );
}
