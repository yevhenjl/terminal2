import type { Metadata } from "next";
import localFont from "next/font/local";
import { EARLY_REQUESTS_SCRIPT } from "@/lib/early/early-requests";
import "./globals.css";

// Geist ships in the `geist` package (variable woff2, latin + cyrillic), so dev, build and e2e never fetch a font.
// The variable names stay the ones globals.css reads.
const geistSans = localFont({
  variable: "--font-sans",
  src: "../node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2",
  weight: "100 900",
});

const geistMono = localFont({
  variable: "--font-geist-mono",
  src: "../node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2",
  weight: "100 900",
});

export const metadata: Metadata = {
  title: "Scalp Terminal",
  description: "Скринер и график для скальпинга USDT-M фьючерсов",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="ru"
      className={`dark ${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        {/* The settings and the chart's candles are asked for while the stylesheet and the scripts load. An async module,
            because an ordinary inline script waits for the stylesheets before it */}
        <script type="module" async dangerouslySetInnerHTML={{ __html: EARLY_REQUESTS_SCRIPT }} />
      </head>
      <body className="flex min-h-full flex-col bg-background text-foreground">{children}</body>
    </html>
  );
}
