export interface RestBannerProps {
  status: "ok" | "paused" | "banned";
  retryAfterSec: number;
}

/** Red banner while Binance has banned our IP (HTTP 418) and all REST is stopped (PRD §15). */
export function RestBanner({ status, retryAfterSec }: RestBannerProps) {
  if (status !== "banned") return null;
  const minutes = Math.ceil(retryAfterSec / 60);
  return (
    <div
      role="alert"
      className="shrink-0 bg-red-600 px-4 py-1.5 text-center text-sm font-medium text-white"
      data-testid="rest-banner"
    >
      Binance заблокировал IP: запросы остановлены, повтор через ~{minutes} мин
    </div>
  );
}
