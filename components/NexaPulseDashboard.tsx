"use client";

import { useCallback, useMemo, useState } from "react";
import {
  Activity,
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  Check,
  Copy,
  Cpu,
  ExternalLink,
  FileCode2,
  Landmark,
  RefreshCw,
  Shield,
  TrendingDown,
  TrendingUp,
  Waves,
} from "lucide-react";
import type { NexaPulseSnapshot, PaymentInvoice, WhaleAlert } from "@/lib/types";
import { AgentCodeSnippets } from "./AgentCodeSnippets";
import { MicropaymentPlayground } from "./MicropaymentPlayground";

export interface GatewaySummary {
  invoice: PaymentInvoice;
  merchantConfigured: boolean;
  allowDemoTxid: boolean;
  settledPayments: number;
  totalNexaEarned: number;
}

interface NexaPulseDashboardProps {
  initialSnapshot: NexaPulseSnapshot;
  initialGateway: GatewaySummary;
}

const I18N = {
  en: {
    heroTitle: "Real-Time Nexa Telemetry & 0-Conf AI Micropayment Gateway",
    heroSub:
      "Live NEXA market intelligence, on-chain whale flows, and Nigerian USD/NGN P2P FX benchmarks — free for humans, pay-per-call via HTTP 402 (100 NEXA) for autonomous AI Agents.",
    ctaPlay: "Test 402 Gateway",
    ctaCopy: "Copy Merchant CashAddr",
    ctaCopied: "CashAddr Copied",
    chartTitle: "NEXA / USD 24h Price Action",
    chartSub: "Interactive spot curve derived from live market feed & 24h delta",
    whalesTitle: "Live On-Chain Whale Alerts",
    whalesSub:
      "Top Nexa mainnet UTXO transfers & coinbase payouts scanned directly from Rostrum",
    fxTitle: "Lagos USD / NGN P2P FX Desk",
    fxSub:
      "Real-time P2P buy/sell spread vs official benchmark + instant NEXA converter",
  },
  ha: {
    heroTitle: "Bayanan Kasuwar Nexa Kai Tsaye & Kofar Biyan AI (HTTP 402)",
    heroSub:
      "Farashin NEXA kai tsaye, manyan hada-hadar Whale akan blockchain, da farashin musayar USD/NGN P2P — kyauta ga mutane, biyan 100 NEXA nan take (0-conf) ga AI Agents.",
    ctaPlay: "Gwada Biyan 402",
    ctaCopy: "Kwafi Adireshin Wallet",
    ctaCopied: "An Kwafi Adireshi",
    chartTitle: "Taswirar Farashin NEXA / USD (Awanni 24)",
    chartSub: "Zane mai motsi da ke nuna yanayin farashin NEXA a Dala da Naira",
    whalesTitle: "Manyan Hada-Hadar Whale (Live On-Chain)",
    whalesSub:
      "Manyan turawa na gaske daga sabbin blocks na Nexa mainnet ta Rostrum",
    fxTitle: "Farashin Musayar USD / NGN P2P",
    fxSub:
      "Bambancin farashin saye da sayarwa a P2P da na'urar lissafin Naira zuwa NEXA",
  },
} as const;

const FX_PRESETS: Array<{ label: string; currency: "USD" | "NGN"; value: string }> = [
  { label: "$10", currency: "USD", value: "10" },
  { label: "$100", currency: "USD", value: "100" },
  { label: "₦10k", currency: "NGN", value: "10000" },
  { label: "₦50k", currency: "NGN", value: "50000" },
  { label: "₦100k", currency: "NGN", value: "100000" },
];

function formatUsdPrice(val: number): string {
  if (val < 0.0001) return `$${val.toFixed(9)}`;
  if (val < 1) return `$${val.toFixed(6)}`;
  return `$${val.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCompactNexa(amount: number): string {
  if (amount >= 1e9) return `${(amount / 1e9).toFixed(2)}B NEXA`;
  if (amount >= 1e6) return `${(amount / 1e6).toFixed(2)}M NEXA`;
  if (amount >= 1e3) return `${(amount / 1e3).toFixed(1)}K NEXA`;
  return `${amount.toLocaleString()} NEXA`;
}

function formatCompactUsd(amount: number): string {
  if (amount >= 1e6) return `$${(amount / 1e6).toFixed(2)}M`;
  if (amount >= 1e3) return `$${(amount / 1e3).toFixed(1)}K`;
  return `$${amount.toFixed(2)}`;
}

function formatNgn(amount: number, decimals = 2): string {
  return `₦${amount.toLocaleString("en-NG", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function formatRelativeAge(iso: string): string {
  const diffSec = Math.max(
    0,
    Math.round((Date.now() - new Date(iso).getTime()) / 1000)
  );
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  return `${diffHr}h ago`;
}

function whaleDirectionBadge(direction: WhaleAlert["direction"]) {
  switch (direction) {
    case "exchange_outflow":
      return {
        label: "Consolidation",
        cls: "bg-emerald-500/12 text-emerald-300",
        Icon: ArrowUpRight,
      };
    case "exchange_inflow":
      return {
        label: "Mempool 0-conf",
        cls: "bg-rose-500/12 text-rose-300",
        Icon: ArrowDownLeft,
      };
    case "mining_payout":
      return {
        label: "Mining Payout",
        cls: "bg-amber-500/12 text-amber-300",
        Icon: Cpu,
      };
    default:
      return {
        label: "Whale Flow",
        cls: "bg-sky-500/12 text-sky-300",
        Icon: ArrowRightLeft,
      };
  }
}

interface ChartPoint {
  hourOffset: number;
  priceUsd: number;
  x: number;
  y: number;
}

function build24hCurve(priceUsd: number, change24hPct: number) {
  const count = 25;
  const startPrice = priceUsd / (1 + change24hPct / 100);
  const raw: Array<{ hourOffset: number; priceUsd: number }> = [];

  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const linear = startPrice + (priceUsd - startPrice) * t;
    const wave =
      Math.sin(t * Math.PI * 3.1) * 0.011 +
      Math.cos(t * Math.PI * 6.4) * 0.0045;
    const damping = Math.sin(t * Math.PI);
    const val = i === count - 1 ? priceUsd : Math.max(priceUsd * 0.5, linear * (1 + wave * damping));
    raw.push({ hourOffset: i - (count - 1), priceUsd: val });
  }

  const values = raw.map((p) => p.priceUsd);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(maxVal - minVal, priceUsd * 0.01);

  const width = 900;
  const height = 180;
  const padX = 12;
  const padTop = 18;
  const padBottom = 20;

  const points: ChartPoint[] = raw.map((p, idx) => {
    const x = padX + (idx / (count - 1)) * (width - padX * 2);
    const norm = (p.priceUsd - minVal) / span;
    const y = height - padBottom - norm * (height - padTop - padBottom);
    return { ...p, x, y };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${points[points.length - 1].x.toFixed(1)},${height} L${points[0].x.toFixed(1)},${height} Z`;

  return { points, linePath, areaPath, width, height, minVal, maxVal };
}

export function NexaPulseDashboard({
  initialSnapshot,
  initialGateway,
}: NexaPulseDashboardProps) {
  const [snapshot, setSnapshot] = useState<NexaPulseSnapshot>(initialSnapshot);
  const [gateway, setGateway] = useState<GatewaySummary>(initialGateway);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lang, setLang] = useState<"en" | "ha">("en");
  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(1);
  const [copiedHeroAddr, setCopiedHeroAddr] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Interactive P2P FX converter state
  const [fxAmount, setFxAmount] = useState("100");
  const [fxCurrency, setFxCurrency] = useState<"USD" | "NGN">("USD");

  const t = I18N[lang];

  const refreshData = useCallback(async (force = false) => {
    setIsRefreshing(true);
    try {
      const res = await fetch(
        force ? "/api/public/stats?refresh=1" : "/api/public/stats",
        { cache: "no-store" }
      );
      if (res.ok) {
        const json = (await res.json()) as {
          snapshot: NexaPulseSnapshot;
          gateway: GatewaySummary;
        };
        setSnapshot(json.snapshot);
        setGateway(json.gateway);
      }
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  const copyHeroAddress = async () => {
    try {
      await navigator.clipboard.writeText(gateway.invoice.recipient_address);
      setCopiedHeroAddr(true);
      setTimeout(() => setCopiedHeroAddr(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const conversion = useMemo(() => {
    const numeric = Number(fxAmount);
    const valid = Number.isFinite(numeric) && numeric >= 0 ? numeric : 0;
    const mid = snapshot.p2p_rates.p2pMidNgn;
    const priceUsd = snapshot.market.priceUsd;

    if (fxCurrency === "USD") {
      const ngn = valid * mid;
      const nexa = priceUsd > 0 ? valid / priceUsd : 0;
      return { usd: valid, ngn, nexa };
    }
    const usd = mid > 0 ? valid / mid : 0;
    const nexa = priceUsd > 0 ? usd / priceUsd : 0;
    return { usd, ngn: valid, nexa };
  }, [fxAmount, fxCurrency, snapshot]);

  const chart = useMemo(
    () =>
      build24hCurve(snapshot.market.priceUsd, snapshot.market.change24hPct),
    [snapshot.market.priceUsd, snapshot.market.change24hPct]
  );

  const maxWhaleVolume = useMemo(
    () => Math.max(...snapshot.whales.map((w) => w.amountNexa), 1),
    [snapshot.whales]
  );

  const isPositiveChange = snapshot.market.change24hPct >= 0;
  const hoveredPoint =
    hoverIdx !== null ? chart.points[hoverIdx] ?? null : null;

  return (
    <div className="min-h-screen">
      {/* Top Live Market Ticker Strip */}
      <div className="border-b border-white/[0.06] bg-[#040608] text-[11px]">
        <div className="mx-auto flex max-w-7xl items-center gap-5 overflow-x-auto whitespace-nowrap px-4 py-2 font-mono text-slate-400 sm:px-6 lg:px-8">
          <span className="inline-flex items-center gap-1.5 text-slate-200">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            NEXA/USD {formatUsdPrice(snapshot.market.priceUsd)}
            <span
              className={
                isPositiveChange ? "text-emerald-400" : "text-rose-400"
              }
            >
              {isPositiveChange ? "+" : ""}
              {snapshot.market.change24hPct.toFixed(2)}%
            </span>
          </span>
          <span className="text-white/15">·</span>
          <span>
            USD/NGN P2P{" "}
            <strong className="font-medium text-amber-300">
              {formatNgn(snapshot.p2p_rates.p2pMidNgn)}
            </strong>
          </span>
          <span className="text-white/15">·</span>
          <span>
            BLOCK{" "}
            <strong className="font-medium text-slate-200">
              #{snapshot.network.blockHeight.toLocaleString()}
            </strong>
          </span>
          <span className="text-white/15">·</span>
          <span>
            MEMPOOL{" "}
            <strong className="font-medium text-slate-200">
              {snapshot.network.mempoolTxCount} txs
            </strong>
          </span>
          <span className="text-white/15">·</span>
          <span>
            X402 PRICE{" "}
            <strong className="font-medium text-emerald-300">
              {gateway.invoice.amount_nexa} NEXA (0-conf)
            </strong>
          </span>
          <span className="text-white/15">·</span>
          <span>
            GATEWAY{" "}
            <strong className="font-medium text-slate-200">
              {gateway.settledPayments} paid ·{" "}
              {gateway.totalNexaEarned.toLocaleString()} NEXA
            </strong>
          </span>
        </div>
      </div>

      {/* Sticky Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#070a0d]/88 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 font-display text-xs font-bold tracking-tight text-emerald-300 ring-1 ring-emerald-500/35">
              NP
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-display text-base font-semibold tracking-tight text-slate-100">
                  NexaPulse
                </span>
                <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-emerald-300">
                  x402 LIVE
                </span>
              </div>
              <p className="hidden text-[11px] text-slate-400 sm:block">
                Nexa Telemetry &amp; AI Micropayment Gateway
              </p>
            </div>
          </div>

          <nav
            aria-label="Primary sections"
            className="hidden items-center gap-5 text-xs text-slate-400 lg:flex"
          >
            <a href="#price-chart" className="transition-colors hover:text-slate-100">
              Market
            </a>
            <a href="#whale-alerts" className="transition-colors hover:text-slate-100">
              Whales
            </a>
            <a href="#p2p-fx-desk" className="transition-colors hover:text-slate-100">
              USD/NGN
            </a>
            <a
              href="#micropayment-playground"
              className="transition-colors hover:text-slate-100"
            >
              402 Playground
            </a>
            <a
              href="#agent-integration"
              className="transition-colors hover:text-slate-100"
            >
              Agent &amp; MCP
            </a>
          </nav>

          <div className="flex items-center gap-2">
            {/* Bilingual EN / HA toggle */}
            <div
              role="group"
              aria-label="Language switcher"
              className="inline-flex rounded-lg border border-white/10 bg-[#0b1017] p-0.5 font-mono text-[11px]"
            >
              {(["en", "ha"] as const).map((code) => (
                <button
                  key={code}
                  type="button"
                  id={`lang-${code}`}
                  onClick={() => setLang(code)}
                  className={`rounded-md px-2 py-1 uppercase transition-colors ${
                    lang === code
                      ? "bg-white/12 text-slate-100"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {code}
                </button>
              ))}
            </div>

            <a
              href="/llms.txt"
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11px] text-slate-300 transition-colors hover:bg-white/[0.08] sm:inline-flex"
            >
              <FileCode2 className="h-3.5 w-3.5 text-emerald-400" />
              llms.txt
            </a>

            <button
              type="button"
              id="refresh-cache-btn"
              onClick={() => refreshData(true)}
              disabled={isRefreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-emerald-400 ${
                  isRefreshing ? "animate-spin" : ""
                }`}
              />
              Sync
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-7 sm:px-6 lg:px-8">
        {/* Hero Split + Live 3-Step x402 Settlement Flow */}
        <section className="grid gap-6 border-b border-white/[0.07] pb-6 lg:grid-cols-12 lg:items-center">
          <div className="space-y-4 lg:col-span-7">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100 sm:text-3xl lg:text-[32px] lg:leading-[1.15]">
              {t.heroTitle}
            </h1>
            <p className="max-w-2xl text-sm leading-relaxed text-slate-400">
              {t.heroSub}
            </p>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <a
                href="#micropayment-playground"
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400"
              >
                {t.ctaPlay}
              </a>
              <button
                type="button"
                onClick={copyHeroAddress}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09]"
              >
                {copiedHeroAddr ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    {t.ctaCopied}
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 text-slate-400" />
                    {t.ctaCopy}
                  </>
                )}
              </button>
              <a
                href="https://github.com/kanohost/nexapulse"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-transparent px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.05] hover:text-slate-100"
              >
                GitHub
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-[11px] font-mono text-slate-400">
              <span className="inline-flex items-center gap-1.5 text-slate-300">
                <span
                  className={`h-2 w-2 rounded-full ${
                    snapshot.cache.mode === "live"
                      ? "bg-emerald-400"
                      : snapshot.cache.mode === "degraded"
                        ? "bg-amber-400"
                        : "bg-slate-400"
                  }`}
                />
                {snapshot.cache.mode.toUpperCase()}
              </span>
              <span>·</span>
              <span>5m Edge Cache</span>
              <span>·</span>
              <span className="tabular-nums">Age {snapshot.cache.ageSeconds}s</span>
              {snapshot.cache.responseLatencyMs !== undefined && (
                <>
                  <span>·</span>
                  <span className="tabular-nums">
                    {snapshot.cache.responseLatencyMs}ms
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Interactive 3-step x402 Settlement Flow Card */}
          <div className="surface-panel rounded-xl p-5 lg:col-span-5">
            <div className="flex items-center justify-between">
              <span className="font-display text-sm font-semibold text-slate-100">
                x402 Settlement Flow
              </span>
              <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-300">
                {gateway.invoice.payment_protocol}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Autonomous machine-to-machine payment settled in under 1 second via
              Nexa Rostrum.
            </p>

            <div className="mt-4 grid grid-cols-3 gap-2">
              {[
                {
                  num: 1 as const,
                  tag: "STEP 01",
                  tagCls: "text-amber-300",
                  title: "402 Invoice",
                  sub: "GET /api/v1/data",
                },
                {
                  num: 2 as const,
                  tag: "STEP 02",
                  tagCls: "text-sky-300",
                  title: `${gateway.invoice.amount_nexa} NEXA`,
                  sub: "0-conf broadcast",
                },
                {
                  num: 3 as const,
                  tag: "STEP 03",
                  tagCls: "text-emerald-300",
                  title: "200 OK JSON",
                  sub: "Replay guard",
                },
              ].map((step) => {
                const isDone = step.num < activeStep;
                const isActive = step.num === activeStep;
                return (
                  <div
                    key={step.num}
                    className={`rounded-lg border px-2.5 py-2.5 transition-colors ${
                      isDone
                        ? "border-emerald-500/45 bg-emerald-500/[0.08]"
                        : isActive
                          ? "border-amber-400/45 bg-amber-500/[0.07]"
                          : "border-white/[0.07] bg-black/25"
                    }`}
                  >
                    <div className={`font-mono text-[10px] ${step.tagCls}`}>
                      {step.tag}
                    </div>
                    <div className="mt-1 text-xs font-semibold text-slate-100">
                      {step.title}
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-slate-400">
                      {step.sub}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="surface-inset mt-3.5 flex items-center justify-between rounded-lg px-3 py-2 font-mono text-[11px]">
              <span className="text-slate-500">DISCOVERY</span>
              <span className="truncate text-slate-300">
                /llms.txt · /openapi.json · MCP
              </span>
            </div>
          </div>
        </section>

        {/* Merchant Config Reminder */}
        {!gateway.merchantConfigured && (
          <div
            role="status"
            className="flex flex-col gap-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-4 py-3 text-xs text-amber-100 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-2.5 sm:items-center">
              <Shield className="mt-0.5 h-4 w-4 shrink-0 text-amber-400 sm:mt-0" />
              <span>
                Using example merchant address. Set{" "}
                <code className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-amber-200">
                  MERCHANT_NEXA_ADDRESS
                </code>{" "}
                in <code className="font-mono text-amber-200">.env</code> to route
                live AI Agent micropayments directly to your Wally or Otoplo wallet.
              </span>
            </div>
            <span className="shrink-0 font-mono text-[11px] text-amber-300">
              {gateway.invoice.amount_nexa} NEXA / req
            </span>
          </div>
        )}

        {/* Primary KPI Row */}
        <section
          aria-label="Key Market and Network Metrics"
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          {/* KPI 1: NEXA Price */}
          <article className="surface-panel rounded-xl p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>NEXA / USD Spot</span>
              <span
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums ${
                  isPositiveChange
                    ? "bg-emerald-500/12 text-emerald-300"
                    : "bg-rose-500/12 text-rose-300"
                }`}
              >
                {isPositiveChange ? (
                  <TrendingUp className="h-3 w-3" />
                ) : (
                  <TrendingDown className="h-3 w-3" />
                )}
                {isPositiveChange ? "+" : ""}
                {snapshot.market.change24hPct.toFixed(2)}%
              </span>
            </div>
            <div className="mt-3 font-mono text-xl font-semibold tracking-tight text-slate-100 tabular-nums">
              {formatUsdPrice(snapshot.market.priceUsd)}
            </div>
            <div className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
              ₦{snapshot.market.priceNgn.toFixed(6)} / NEXA
            </div>
            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500">
              <span>24h Vol: {formatCompactUsd(snapshot.market.volume24hUsd)}</span>
              <span>MCap: {formatCompactUsd(snapshot.market.marketCapUsd)}</span>
            </div>
          </article>

          {/* KPI 2: USD/NGN P2P */}
          <article className="surface-panel rounded-xl p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>USD / NGN P2P Mid</span>
              <Landmark className="h-4 w-4 text-amber-400" />
            </div>
            <div className="mt-3 font-mono text-xl font-semibold tracking-tight text-slate-100 tabular-nums">
              {formatNgn(snapshot.p2p_rates.p2pMidNgn)}
            </div>
            <div className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
              Official: {formatNgn(snapshot.p2p_rates.officialBenchmarkNgn)}{" "}
              <span className="text-amber-300">
                (+{snapshot.p2p_rates.premiumOverOfficialPct.toFixed(2)}%)
              </span>
            </div>
            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500 tabular-nums">
              <span>Buy {formatNgn(snapshot.p2p_rates.p2pBuyNgn, 0)}</span>
              <span>Sell {formatNgn(snapshot.p2p_rates.p2pSellNgn, 0)}</span>
              <span>Spread {snapshot.p2p_rates.spreadPct}%</span>
            </div>
          </article>

          {/* KPI 3: Nexa Network & Mempool */}
          <article className="surface-panel rounded-xl p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Nexa Chain &amp; Mempool</span>
              <Activity className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="mt-3 font-mono text-xl font-semibold tracking-tight text-slate-100 tabular-nums">
              #{snapshot.network.blockHeight.toLocaleString()}
            </div>
            <div className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
              {snapshot.network.mempoolTxCount} mempool txs ·{" "}
              {snapshot.network.hashrateThs.toFixed(2)} TH/s
            </div>
            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500">
              <span className="truncate">{snapshot.network.source}</span>
              <span className="font-mono tabular-nums">
                {snapshot.network.rostrumLatencyMs > 0
                  ? `${snapshot.network.rostrumLatencyMs}ms`
                  : "cached"}
              </span>
            </div>
          </article>

          {/* KPI 4: HTTP 402 Gateway */}
          <article className="surface-panel rounded-xl p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>HTTP 402 API Gateway</span>
              <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                0-CONF
              </span>
            </div>
            <div className="mt-3 font-mono text-xl font-semibold tracking-tight text-slate-100 tabular-nums">
              {gateway.invoice.amount_nexa} NEXA
              <span className="ml-1.5 text-xs font-normal text-slate-400">
                / call
              </span>
            </div>
            <div className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
              ≈ ₦{snapshot.p2p_rates.ngnPer100Nexa.toFixed(4)} per API call
            </div>
            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500 tabular-nums">
              <span>Settled: {gateway.settledPayments} calls</span>
              <span>Earned: {gateway.totalNexaEarned.toLocaleString()} NEXA</span>
            </div>
          </article>
        </section>

        {/* Interactive 24h NEXA / USD Area Chart */}
        <section
          id="price-chart"
          aria-labelledby="chart-heading"
          className="surface-panel rounded-xl p-6"
        >
          <div className="flex flex-col gap-2 border-b border-white/[0.07] pb-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2
                id="chart-heading"
                className="font-display text-base font-semibold tracking-tight text-slate-100"
              >
                {t.chartTitle}
              </h2>
              <p className="text-xs text-slate-400">{t.chartSub}</p>
            </div>
            <div className="font-mono text-xs text-slate-300 tabular-nums">
              {hoveredPoint ? (
                <span className="rounded bg-emerald-500/12 px-2.5 py-1 text-emerald-300">
                  {hoveredPoint.hourOffset === 0
                    ? "Now"
                    : `${hoveredPoint.hourOffset}h`}{" "}
                  · {formatUsdPrice(hoveredPoint.priceUsd)} · ₦
                  {(
                    hoveredPoint.priceUsd * snapshot.p2p_rates.p2pMidNgn
                  ).toFixed(6)}
                </span>
              ) : (
                <span className="text-slate-400">
                  Spot {formatUsdPrice(snapshot.market.priceUsd)} · Hover curve
                  to inspect
                </span>
              )}
            </div>
          </div>

          <div className="mt-4">
            <svg
              viewBox={`0 0 ${chart.width} ${chart.height}`}
              className="h-[185px] w-full overflow-visible"
              onMouseLeave={() => setHoverIdx(null)}
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = Math.max(
                  0,
                  Math.min(1, (e.clientX - rect.left) / Math.max(rect.width, 1))
                );
                const idx = Math.round(ratio * (chart.points.length - 1));
                setHoverIdx(idx);
              }}
              role="img"
              aria-label="24-hour NEXA to USD price chart"
            >
              <defs>
                <linearGradient id="nexaAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#10b981" stopOpacity="0.32" />
                  <stop offset="100%" stopColor="#10b981" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              <path d={chart.areaPath} fill="url(#nexaAreaGrad)" />
              <path
                d={chart.linePath}
                fill="none"
                stroke="#34d399"
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />

              {hoveredPoint ? (
                <>
                  <line
                    x1={hoveredPoint.x}
                    y1={10}
                    x2={hoveredPoint.x}
                    y2={chart.height - 10}
                    stroke="rgba(148,163,184,0.35)"
                    strokeDasharray="3 3"
                  />
                  <circle
                    cx={hoveredPoint.x}
                    cy={hoveredPoint.y}
                    r="5"
                    fill="#10b981"
                    stroke="#070a0d"
                    strokeWidth="2"
                  />
                </>
              ) : (
                <circle
                  cx={chart.points[chart.points.length - 1].x}
                  cy={chart.points[chart.points.length - 1].y}
                  r="4.5"
                  fill="#34d399"
                  stroke="#070a0d"
                  strokeWidth="2"
                />
              )}
            </svg>
            <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-500">
              <span>-24h</span>
              <span>-18h</span>
              <span>-12h</span>
              <span>-6h</span>
              <span className="text-emerald-400">Live Spot</span>
            </div>
          </div>
        </section>

        {/* Analytical Workspace: Whale Alerts + P2P FX Desk */}
        <section className="grid gap-6 lg:grid-cols-12">
          {/* Whale Transaction Alerts */}
          <div
            id="whale-alerts"
            className="surface-panel flex flex-col rounded-xl p-6 lg:col-span-7"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-4">
              <div className="flex items-center gap-2.5">
                <Waves className="h-5 w-5 text-emerald-400" />
                <div>
                  <h2 className="font-display text-base font-semibold tracking-tight text-slate-100">
                    {t.whalesTitle}
                  </h2>
                  <p className="text-xs text-slate-400">{t.whalesSub}</p>
                </div>
              </div>
              <span className="rounded bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                {snapshot.whales.some((w) => w.isLiveOnChain)
                  ? "LIVE ON-CHAIN · 8 BLOCKS + MEMPOOL"
                  : "BENCHMARK FEED"}
              </span>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[540px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-slate-500">
                    <th className="pb-2.5 font-medium">Flow / Route</th>
                    <th className="pb-2.5 font-medium">Volume</th>
                    <th className="pb-2.5 font-medium">Value (USD / NGN)</th>
                    <th className="pb-2.5 text-right font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {snapshot.whales.map((whale) => {
                    const badge = whaleDirectionBadge(whale.direction);
                    const BadgeIcon = badge.Icon;
                    const pctWidth = Math.max(
                      8,
                      Math.round((whale.amountNexa / maxWhaleVolume) * 100)
                    );
                    return (
                      <tr
                        key={whale.txid}
                        className="transition-colors hover:bg-white/[0.02]"
                      >
                        <td className="py-3.5 pr-3">
                          <div className="flex items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${badge.cls}`}
                            >
                              <BadgeIcon className="h-3 w-3" />
                              {badge.label}
                            </span>
                            <a
                              href={`https://explorer.nexa.org/tx/${whale.txid}`}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-500 hover:text-slate-300"
                              title={whale.txid}
                            >
                              {whale.txid.slice(0, 8)}…
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          </div>
                          <div className="mt-1 text-[11px] text-slate-400">
                            {whale.fromLabel} →{" "}
                            <span className="text-slate-200">{whale.toLabel}</span>
                          </div>
                        </td>

                        <td className="py-3.5 pr-3 font-mono font-medium text-slate-100 tabular-nums">
                          <div>{formatCompactNexa(whale.amountNexa)}</div>
                          <div className="mt-1.5 h-1.5 w-24 overflow-hidden rounded-full bg-white/[0.06]">
                            <div
                              className="h-full rounded-full bg-emerald-400/75"
                              style={{ width: `${pctWidth}%` }}
                            />
                          </div>
                        </td>

                        <td className="py-3.5 pr-3 font-mono tabular-nums">
                          <div className="text-slate-200">
                            $
                            {whale.amountUsd.toLocaleString("en-US", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {formatNgn(whale.amountNgn, 0)}
                          </div>
                        </td>

                        <td className="py-3.5 text-right font-mono tabular-nums">
                          <div
                            className={
                              whale.confirmations === 0
                                ? "text-emerald-400"
                                : "text-slate-300"
                            }
                          >
                            {whale.confirmations === 0
                              ? "0-conf"
                              : whale.confirmations === 1
                                ? "1 conf"
                                : `${whale.confirmations} confs`}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {formatRelativeAge(whale.timestampIso)}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* USD/NGN P2P FX Desk & Converter */}
          <div
            id="p2p-fx-desk"
            className="surface-panel flex flex-col justify-between rounded-xl p-6 lg:col-span-5"
          >
            <div>
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-4">
                <div>
                  <h2 className="font-display text-base font-semibold tracking-tight text-slate-100">
                    {t.fxTitle}
                  </h2>
                  <p className="text-xs text-slate-400">{t.fxSub}</p>
                </div>
                <span className="rounded bg-amber-500/12 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-300">
                  NGN DESK
                </span>
              </div>

              <div className="mt-4 grid grid-cols-3 gap-2.5">
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">P2P Buy</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-emerald-300 tabular-nums">
                    {formatNgn(snapshot.p2p_rates.p2pBuyNgn, 1)}
                  </div>
                </div>
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">P2P Sell</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-amber-300 tabular-nums">
                    {formatNgn(snapshot.p2p_rates.p2pSellNgn, 1)}
                  </div>
                </div>
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Official</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-slate-200 tabular-nums">
                    {formatNgn(snapshot.p2p_rates.officialBenchmarkNgn, 1)}
                  </div>
                </div>
              </div>

              {/* Interactive Converter with 1-tap Presets */}
              <div className="surface-inset mt-4 rounded-lg p-4">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="fx-converter-input"
                    className="text-xs font-medium text-slate-300"
                  >
                    Instant FX &amp; NEXA Calculator
                  </label>
                  <div className="inline-flex rounded-md border border-white/10 bg-black/40 p-0.5">
                    {(["USD", "NGN"] as const).map((curr) => (
                      <button
                        key={curr}
                        type="button"
                        id={`fx-currency-${curr.toLowerCase()}`}
                        onClick={() => setFxCurrency(curr)}
                        className={`rounded px-2 py-0.5 font-mono text-[11px] transition-colors ${
                          fxCurrency === curr
                            ? "bg-white/15 text-slate-100"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {curr}
                      </button>
                    ))}
                  </div>
                </div>

                <input
                  id="fx-converter-input"
                  type="number"
                  min="0"
                  step="any"
                  value={fxAmount}
                  onChange={(e) => setFxAmount(e.target.value)}
                  className="mt-2.5 w-full rounded-lg border border-white/10 bg-[#070a0d] px-3 py-2 font-mono text-sm text-slate-100 tabular-nums focus:border-emerald-500/60 focus:outline-none"
                />

                <div className="mt-2.5 flex flex-wrap gap-1.5 font-mono">
                  {FX_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setFxCurrency(preset.currency);
                        setFxAmount(preset.value);
                      }}
                      className="rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[11px] text-slate-300 transition-colors hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-200"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <div className="mt-3.5 space-y-2 border-t border-white/[0.06] pt-3 font-mono text-xs tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">USD Value</span>
                    <span className="text-slate-200">
                      $
                      {conversion.usd.toLocaleString("en-US", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">NGN P2P Value</span>
                    <span className="font-semibold text-amber-300">
                      {formatNgn(conversion.ngn)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">NEXA Equivalent</span>
                    <span className="font-semibold text-emerald-300">
                      {Math.round(conversion.nexa).toLocaleString()} NEXA
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500">
              <span>
                ₦1,000 ≈ {snapshot.p2p_rates.nexaPer1000Ngn.toLocaleString()} NEXA
              </span>
              <span className="truncate font-mono">{snapshot.p2p_rates.source}</span>
            </div>
          </div>
        </section>

        {/* Interactive HTTP 402 Micropayment Testing Widget */}
        <MicropaymentPlayground
          invoice={gateway.invoice}
          allowDemoTxid={gateway.allowDemoTxid}
          lang={lang}
          onStepChange={setActiveStep}
          onPaymentSettled={() => refreshData(false)}
        />

        {/* Copy-Pasteable AI Agent & MCP Integration Code */}
        <AgentCodeSnippets invoice={gateway.invoice} lang={lang} />
      </main>

      {/* Footer */}
      <footer className="mt-10 border-t border-white/[0.07] py-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-medium text-slate-300">NexaPulse</span>
            <span>·</span>
            <span>Rostrum: {snapshot.network.rostrumNode}</span>
            <span>·</span>
            <span>Bunny.net &amp; Cloudflare Edge Ready</span>
          </div>
          <div className="flex items-center gap-4 font-mono">
            <a href="/llms.txt" className="hover:text-slate-300">
              /llms.txt
            </a>
            <a href="/openapi.json" className="hover:text-slate-300">
              /openapi.json
            </a>
            <a href="/.well-known/ai-plugin.json" className="hover:text-slate-300">
              ai-plugin.json
            </a>
            <a href="/api/health" className="hover:text-slate-300">
              /api/health
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
