import type { Metadata } from "next";
import { Suspense } from "react";
import { BacktestHeader, BacktestPage } from "@/components/backtest/backtest-page";

export const metadata: Metadata = { title: "Бэктест · Scalp Terminal" };

// The run and the filter are in the address, which is known in the browser only
export default function Page() {
  return (
    <Suspense fallback={<BacktestHeader />}>
      <BacktestPage />
    </Suspense>
  );
}
