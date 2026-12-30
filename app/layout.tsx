import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-space-grotesk",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "NexaPulse — Nexa Market Telemetry & HTTP 402 AI Micropayment Gateway",
  description:
    "Global Nexa Layer-1 intelligence platform and HTTP 402 AI Agent micropayment gateway. Live NEXA/USD & BTC pricing, whale alerts, block throughput, mempool sniper feeds, native token scanning, and HTTPS whale webhooks with instant 0-conf Rostrum settlement.",
  keywords: [
    "Nexa",
    "NEXA",
    "HTTP 402",
    "x402",
    "AI Agent Micropayments",
    "Rostrum",
    "0-conf",
    "Mempool Sniper",
    "Nexa Tokens",
    "Whale Alerts",
    "libnexa-ts",
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable} dark`}
    >
      <body className="min-h-screen antialiased selection:bg-emerald-500/25 selection:text-emerald-200">
        {children}
      </body>
    </html>
  );
}
