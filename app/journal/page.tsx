import type { Metadata } from "next";
import { JournalPage } from "@/components/trades/journal-page";

export const metadata: Metadata = { title: "Журнал · Scalp Terminal" };

export default function Page() {
  return <JournalPage />;
}
