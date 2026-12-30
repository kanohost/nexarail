import type { Metadata } from "next";
import { Archivo, IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import "./globals.css";

const ibmPlexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans",
  display: "swap",
});

const archivo = Archivo({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-display",
  display: "swap",
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "NexaRail — Zero-Conf HTTP 402 Payment Rails & On-Chain Intelligence for AI Agents",
  description:
    "NexaRail (nexarail.com) provides instant 0-conf HTTP 402 NEXA micropayment APIs for autonomous AI agents: live market telemetry, whale ledger, mempool sniper, native token scanner, multi-exchange arbitrage, Rostrum address lookup, Web-to-Markdown reader, and HTTPS webhooks.",
  keywords: [
    "NexaRail",
    "nexarail.com",
    "Nexa",
    "NEXA",
    "HTTP 402",
    "x402",
    "AI Agent Payment Rails",
    "Rostrum",
    "0-conf",
    "MCP Server",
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
      className={`${ibmPlexSans.variable} ${archivo.variable} ${ibmPlexMono.variable}`}
      style={{ colorScheme: "dark" }}
    >
      <body className="min-h-screen antialiased">
        {children}
      </body>
    </html>
  );
}
