"use client";

import { useCallback, useMemo, useState } from "react";
import {
  Activity,
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  Bell,
  Blocks,
  Check,
  Coins,
  Copy,
  Cpu,
  ExternalLink,
  FileCode2,
  Gauge,
  RefreshCw,
  Shield,
  TrendingDown,
  TrendingUp,
  Waves,
} from "lucide-react";
import type { NexaPulseSnapshot, PaymentInvoice, WhaleAlert } from "@/lib/types";
import { AgentCodeSnippets } from "./AgentCodeSnippets";
import { MicropaymentPlayground } from "./MicropaymentPlayground";
import { PowerToolsSection } from "./PowerToolsSection";

export interface GatewaySummary {
  invoice: PaymentInvoice;
  merchantConfigured: boolean;
  allowDemoTxid: boolean;
  settledPayments: number;
  totalNexaEarned: number;
  activeWebhooks: number;
}

interface NexaPulseDashboardProps {
  initialSnapshot: NexaPulseSnapshot;
  initialGateway: GatewaySummary;
}

function formatUsdPrice(val: number): string {
  if (val < 0.0001) return `$${val.toFixed(9)}`;
  if (val < 1) return `$${val.toFixed(6)}`;
  return `$${val.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatBtcPrice(val: number): string {
  if (!val || val <= 0) return "0 BTC";
  return `${val.toFixed(12)} BTC`;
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
    case "consolidation":
      return {
        label: "Consolidation",
        cls: "bg-emerald-500/12 text-emerald-300",
        Icon: ArrowUpRight,
      };
    case "mempool_0conf":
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
  priceBtc: number;
  x: number;
  y: number;
}

function build24hCurve(priceUsd: number, priceBtc: number, change24hPct: number) {
  const count = 25;
  const denom = 1 + change24hPct / 100;
  const startPrice = denom > 0.1 ? priceUsd / denom : priceUsd;
  const ratioBtc = priceUsd > 0 ? priceBtc / priceUsd : 0;
  const raw: Array<{ hourOffset: number; priceUsd: number; priceBtc: number }> = [];

  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const linear = startPrice + (priceUsd - startPrice) * t;
    const wave =
      Math.sin(t * Math.PI * 3.1) * 0.014 +
      Math.cos(t * Math.PI * 6.4) * 0.0055;
    const damping = Math.sin(t * Math.PI);
    const val =
      i === count - 1
        ? priceUsd
        : Math.max(priceUsd * 0.4, linear * (1 + wave * damping));
    raw.push({
      hourOffset: i - (count - 1),
      priceUsd: val,
      priceBtc: val * ratioBtc,
    });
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

  return { points, linePath, areaPath, width, height };
}

export function NexaPulseDashboard({
  initialSnapshot,
  initialGateway,
}: NexaPulseDashboardProps) {
  const [snapshot, setSnapshot] = useState<NexaPulseSnapshot>(initialSnapshot);
  const [gateway, setGateway] = useState<GatewaySummary>(initialGateway);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(1);
  const [copiedHeroAddr, setCopiedHeroAddr] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Interactive Whale Webhook registration builder
  const [hookUrl, setHookUrl] = useState("https://your-bot.example/nexa-alerts");
  const [hookMinNexa, setHookMinNexa] = useState("5000000");
  const [hookEvent, setHookEvent] = useState<"whale_alert" | "token_activity" | "all">("all");
  const [hookTxid, setHookTxid] = useState("");
  const [hookStatus, setHookStatus] = useState<{
    tone: "ok" | "warn" | "err";
    text: string;
  } | null>(null);
  const [submittingHook, setSubmittingHook] = useState(false);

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

  const registerWebhook = async () => {
    setSubmittingHook(true);
    setHookStatus(null);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (hookTxid.trim()) {
        headers["X-Payment-TxId"] = hookTxid.trim();
      }
      const res = await fetch("/api/v1/webhooks", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: hookUrl.trim(),
          label: "Dashboard Alert Hook",
          min_amount_nexa: Number(hookMinNexa) || 1_000_000,
          event_type: hookEvent,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        message?: string;
        subscription?: { id: string };
      };
      if (res.status === 201 && json.subscription) {
        setHookStatus({
          tone: "ok",
          text: `Subscribed (${json.subscription.id}). Alerts will POST automatically when matching whales hit Rostrum.`,
        });
        void refreshData(false);
      } else if (res.status === 402) {
        setHookStatus({
          tone: "warn",
          text:
            json.message ||
            `Payment required: send ${gateway.invoice.amount_nexa} NEXA and paste the txid to activate this webhook.`,
        });
      } else {
        setHookStatus({
          tone: "err",
          text: json.message || `Request failed (HTTP ${res.status}).`,
        });
      }
    } catch (err) {
      setHookStatus({
        tone: "err",
        text: err instanceof Error ? err.message : "Network error",
      });
    } finally {
      setSubmittingHook(false);
    }
  };

  const chart = useMemo(
    () =>
      build24hCurve(
        snapshot.market.priceUsd,
        snapshot.market.priceBtc,
        snapshot.market.change24hPct
      ),
    [
      snapshot.market.priceUsd,
      snapshot.market.priceBtc,
      snapshot.market.change24hPct,
    ]
  );

  const maxWhaleVolume = useMemo(
    () => Math.max(...snapshot.whales.map((w) => w.amountNexa), 1),
    [snapshot.whales]
  );

  const maxBlockTxs = useMemo(
    () => Math.max(...snapshot.recentBlocks.map((b) => b.txCount), 1),
    [snapshot.recentBlocks]
  );

  const isPositiveChange = snapshot.market.change24hPct >= 0;
  const hoveredPoint =
    hoverIdx !== null ? chart.points[hoverIdx] ?? null : null;

  return (
    <div className="min-h-screen">
      {/* Top Live Global Market Ticker Strip */}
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
            NEXA/BTC{" "}
            <strong className="font-medium text-amber-300">
              {snapshot.market.priceBtc > 0
                ? `${(snapshot.market.priceBtc * 1e8).toFixed(6)} sats`
                : "—"}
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
              {snapshot.mempool.txCount} txs
            </strong>
          </span>
          <span className="text-white/15">·</span>
          <span>
            AVG BLOCK{" "}
            <strong className="font-medium text-slate-200">
              {snapshot.blockStats.avgBlockTimeSec}s
            </strong>
          </span>
          <span className="text-white/15">·</span>
          <span>
            X402{" "}
            <strong className="font-medium text-emerald-300">
              {Number(gateway.invoice.amount_nexa).toLocaleString()} NEXA (~$
              {gateway.invoice.amount_usd_estimate.toFixed(5)})
            </strong>
          </span>
          <span className="text-white/15">·</span>
          <span>
            GATEWAY{" "}
            <strong className="font-medium text-slate-200">
              {gateway.settledPayments} paid · {gateway.activeWebhooks} webhooks
            </strong>
          </span>
        </div>
      </div>

      {/* Sticky Global Navigation */}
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
                Global Nexa Intelligence &amp; AI Micropayment Gateway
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
            <a href="#blocks-mempool" className="transition-colors hover:text-slate-100">
              Blocks &amp; Mempool
            </a>
            <a href="#tokens-webhooks" className="transition-colors hover:text-slate-100">
              Tokens &amp; Webhooks
            </a>
            <a href="#arbitrage-tools" className="transition-colors hover:text-slate-100">
              Arbitrage &amp; Tools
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
              Global Nexa On-Chain Intelligence &amp; 0-Conf AI Micropayment Gateway
            </h1>
            <p className="max-w-2xl text-sm leading-relaxed text-slate-400">
              Real-time Nexa Layer-1 market feeds, whale flows, block throughput,
              mempool sniper telemetry, native token scanning, and HTTPS webhook
              alerts — free dashboard for humans, pay-per-call via HTTP 402
              (0-conf Rostrum) for autonomous AI Agents worldwide.
            </p>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <a
                href="#micropayment-playground"
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400"
              >
                Test 402 Gateway
              </a>
              <button
                type="button"
                onClick={copyHeroAddress}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09]"
              >
                {copiedHeroAddr ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    CashAddr Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 text-slate-400" />
                    Copy Merchant CashAddr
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

            <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11px] text-slate-400">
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
              <span>5m Edge SWR Cache</span>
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
              Autonomous machine-to-machine settlement in under 1 second via Nexa
              Rostrum. No API keys, no credit cards, no KYC.
            </p>

            <div className="mt-4 grid grid-cols-3 gap-2">
              {[
                {
                  num: 1 as const,
                  tag: "STEP 01",
                  tagCls: "text-amber-300",
                  title: "402 Invoice",
                  sub: "GET /api/v1/*",
                },
                {
                  num: 2 as const,
                  tag: "STEP 02",
                  tagCls: "text-sky-300",
                  title: `${Number(gateway.invoice.amount_nexa).toLocaleString()} NEXA`,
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
                live AI Agent micropayments directly to your wallet.
              </span>
            </div>
            <span className="shrink-0 font-mono text-[11px] text-amber-300">
              {gateway.invoice.amount_nexa} NEXA / req
            </span>
          </div>
        )}

        {/* Primary Global KPI Row */}
        <section
          aria-label="Key Global Network and Market Metrics"
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          {/* KPI 1: NEXA / USD & BTC */}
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
            <div className="mt-1 truncate font-mono text-xs text-slate-400 tabular-nums">
              {formatBtcPrice(snapshot.market.priceBtc)}
            </div>
            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500">
              <span>24h Vol: {formatCompactUsd(snapshot.market.volume24hUsd)}</span>
              <span>MCap: {formatCompactUsd(snapshot.market.marketCapUsd)}</span>
            </div>
          </article>

          {/* KPI 2: Chain Throughput & PoW */}
          <article className="surface-panel rounded-xl p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Chain Throughput &amp; PoW</span>
              <Blocks className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="mt-3 font-mono text-xl font-semibold tracking-tight text-slate-100 tabular-nums">
              #{snapshot.network.blockHeight.toLocaleString()}
            </div>
            <div className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
              {snapshot.network.hashrateThs.toFixed(2)} TH/s · diff{" "}
              {snapshot.network.difficulty.toFixed(3)}
            </div>
            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500 tabular-nums">
              <span>Avg {snapshot.blockStats.avgBlockTimeSec}s / block</span>
              <span>{snapshot.blockStats.avgTxPerBlock} txs / blk</span>
            </div>
          </article>

          {/* KPI 3: Mempool & Fee Desk */}
          <article className="surface-panel rounded-xl p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Mempool Sniper Desk</span>
              <Gauge className="h-4 w-4 text-amber-400" />
            </div>
            <div className="mt-3 font-mono text-xl font-semibold tracking-tight text-slate-100 tabular-nums">
              {snapshot.mempool.txCount} pending
            </div>
            <div className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
              {snapshot.mempool.velocityTxsPerMin} txs/min ·{" "}
              {snapshot.mempool.relayFeeNexaPerKb} NEXA/KB
            </div>
            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500 tabular-nums">
              <span>Est. next confirm: {snapshot.mempool.estimatedConfirmBlocks} blk</span>
              <span>
                {snapshot.network.rostrumLatencyMs > 0
                  ? `${snapshot.network.rostrumLatencyMs}ms`
                  : "cached"}
              </span>
            </div>
          </article>

          {/* KPI 4: HTTP 402 Gateway & Webhooks */}
          <article className="surface-panel rounded-xl p-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>HTTP 402 Gateway</span>
              <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                {gateway.invoice.pricing_mode === "dynamic_usd"
                  ? "USD-PEGGED"
                  : "0-CONF"}
              </span>
            </div>
            <div className="mt-3 font-mono text-xl font-semibold tracking-tight text-slate-100 tabular-nums">
              {Number(gateway.invoice.amount_nexa).toLocaleString()} NEXA
              <span className="ml-1.5 text-xs font-normal text-slate-400">
                / call
              </span>
            </div>
            <div className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
              ≈ ${gateway.invoice.amount_usd_estimate.toFixed(6)} USD per call
            </div>
            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500 tabular-nums">
              <span>Settled: {gateway.settledPayments}</span>
              <span>Hooks: {gateway.activeWebhooks}</span>
              <span>{gateway.totalNexaEarned.toLocaleString()} NEXA</span>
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
                NEXA / USD 24h Price Action
              </h2>
              <p className="text-xs text-slate-400">
                Global spot curve derived from live USD/BTC market telemetry &amp; 24h delta
              </p>
            </div>
            <div className="font-mono text-xs text-slate-300 tabular-nums">
              {hoveredPoint ? (
                <span className="rounded bg-emerald-500/12 px-2.5 py-1 text-emerald-300">
                  {hoveredPoint.hourOffset === 0
                    ? "Now"
                    : `${hoveredPoint.hourOffset}h`}{" "}
                  · {formatUsdPrice(hoveredPoint.priceUsd)} ·{" "}
                  {(hoveredPoint.priceBtc * 1e8).toFixed(6)} sats
                </span>
              ) : (
                <span className="text-slate-400">
                  Spot {formatUsdPrice(snapshot.market.priceUsd)} · Hover curve to inspect
                </span>
              )}
            </div>
          </div>

          <div className="mt-4">
            <svg
              viewBox={`0 0 ${chart.width} ${chart.height}`}
              preserveAspectRatio="none"
              className="h-[185px] w-full overflow-visible"
              onMouseLeave={() => setHoverIdx(null)}
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = Math.max(
                  0,
                  Math.min(1, (e.clientX - rect.left) / Math.max(rect.width, 1))
                );
                setHoverIdx(Math.round(ratio * (chart.points.length - 1)));
              }}
              role="img"
              aria-label="24-hour NEXA to USD price chart"
            >
              <defs>
                <linearGradient id="nexaAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    stopColor={isPositiveChange ? "#10b981" : "#f59e0b"}
                    stopOpacity="0.32"
                  />
                  <stop
                    offset="100%"
                    stopColor={isPositiveChange ? "#10b981" : "#f59e0b"}
                    stopOpacity="0.01"
                  />
                </linearGradient>
              </defs>

              <path d={chart.areaPath} fill="url(#nexaAreaGrad)" />
              <path
                d={chart.linePath}
                fill="none"
                stroke={isPositiveChange ? "#34d399" : "#fbbf24"}
                strokeWidth="2.2"
                vectorEffect="non-scaling-stroke"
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
                    fill={isPositiveChange ? "#10b981" : "#f59e0b"}
                    stroke="#070a0d"
                    strokeWidth="2"
                  />
                </>
              ) : (
                <circle
                  cx={chart.points[chart.points.length - 1].x}
                  cy={chart.points[chart.points.length - 1].y}
                  r="4.5"
                  fill={isPositiveChange ? "#34d399" : "#fbbf24"}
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
              <span className={isPositiveChange ? "text-emerald-400" : "text-amber-300"}>
                Live Spot
              </span>
            </div>
          </div>
        </section>

        {/* Analytical Grid 1: Whale Alerts + Live Block Tape & Mempool Sniper */}
        <section id="blocks-mempool" className="grid gap-6 lg:grid-cols-12">
          <div
            id="whale-alerts"
            className="surface-panel flex flex-col rounded-xl p-6 lg:col-span-7"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-4">
              <div className="flex items-center gap-2.5">
                <Waves className="h-5 w-5 text-emerald-400" />
                <div>
                  <h2 className="font-display text-base font-semibold tracking-tight text-slate-100">
                    Live On-Chain Whale Alerts
                  </h2>
                  <p className="text-xs text-slate-400">
                    Top Nexa mainnet UTXO transfers &amp; coinbase payouts scanned from Rostrum
                  </p>
                </div>
              </div>
              <span className="rounded bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                {snapshot.whales.some((w) => w.isLiveOnChain)
                  ? `LIVE · ${snapshot.blockStats.blocksSampled || 10} BLOCKS + MEMPOOL`
                  : "BENCHMARK FEED"}
              </span>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[540px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-slate-500">
                    <th className="pb-2.5 font-medium">Flow / Route</th>
                    <th className="pb-2.5 font-medium">Volume</th>
                    <th className="pb-2.5 font-medium">Value (USD)</th>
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
                            {whale.sizeBytes ? `${whale.sizeBytes} B` : "on-chain"}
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

          {/* Live Block Tape & Mempool Sniper */}
          <div className="surface-panel flex flex-col justify-between rounded-xl p-6 lg:col-span-5">
            <div>
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2.5">
                  <Activity className="h-5 w-5 text-amber-400" />
                  <div>
                    <h2 className="font-display text-base font-semibold tracking-tight text-slate-100">
                      Recent Blocks &amp; Mempool Tape
                    </h2>
                    <p className="text-xs text-slate-400">
                      Live block intervals, tx density &amp; byte footprint
                    </p>
                  </div>
                </div>
                <span className="rounded bg-amber-500/12 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-300">
                  {snapshot.blockStats.txsInWindow} TXS / {snapshot.blockStats.blocksSampled || 10} BLK
                </span>
              </div>

              <div className="mt-4 grid grid-cols-3 gap-2.5">
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Avg Interval</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-emerald-300 tabular-nums">
                    {snapshot.blockStats.avgBlockTimeSec}s
                  </div>
                </div>
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Avg Block</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-slate-100 tabular-nums">
                    {(snapshot.blockStats.avgBlockSizeBytes / 1024).toFixed(2)} KB
                  </div>
                </div>
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Relay Fee</div>
                  <div className="mt-1 font-mono text-sm font-semibold text-amber-300 tabular-nums">
                    {snapshot.mempool.relayFeeNexaPerKb}
                  </div>
                </div>
              </div>

              <div className="mt-4 space-y-1.5">
                {snapshot.recentBlocks.length > 0 ? (
                  snapshot.recentBlocks.slice(0, 8).map((blk) => {
                    const widthPct = Math.max(
                      6,
                      Math.round((blk.txCount / maxBlockTxs) * 100)
                    );
                    return (
                      <div
                        key={blk.height}
                        className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.05] bg-black/25 px-3 py-2 font-mono text-[11px]"
                      >
                        <a
                          href={`https://explorer.nexa.org/block/${blk.hash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="shrink-0 font-medium text-emerald-300 hover:underline"
                        >
                          #{blk.height.toLocaleString()}
                        </a>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                          <div
                            className="h-full rounded-full bg-amber-400/75"
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                        <span className="w-12 shrink-0 text-right text-slate-200 tabular-nums">
                          {blk.txCount} tx
                        </span>
                        <span className="w-14 shrink-0 text-right text-slate-500 tabular-nums">
                          {blk.sizeBytes} B
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <div className="surface-inset rounded-lg p-4 text-center text-xs text-slate-400">
                    Waiting for live Rostrum block headers.
                  </div>
                )}
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 font-mono text-[11px] text-slate-500">
              <span>Chainwork: {snapshot.blockStats.chainworkPrefix}…</span>
              <span>{snapshot.network.rostrumNode}</span>
            </div>
          </div>
        </section>

        {/* Analytical Grid 2: Native Token Scanner + Dynamic USD Pricing & Webhooks */}
        <section id="tokens-webhooks" className="grid gap-6 lg:grid-cols-12">
          {/* Native Nexa Token / Group Scanner */}
          <div className="surface-panel flex flex-col justify-between rounded-xl p-6 lg:col-span-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2.5">
                  <Coins className="h-5 w-5 text-sky-400" />
                  <div>
                    <h2 className="font-display text-base font-semibold tracking-tight text-slate-100">
                      Nexa Native Token &amp; Group Scanner
                    </h2>
                    <p className="text-xs text-slate-400">
                      Live OP_GROUP &amp; NFT transfers enriched via Rostrum{" "}
                      <code className="font-mono text-[11px] text-slate-300">
                        token.genesis.info
                      </code>
                    </p>
                  </div>
                </div>
                <span className="rounded bg-sky-500/12 px-2 py-0.5 font-mono text-[10px] font-medium text-sky-300">
                  {snapshot.tokens.activeTokenCount} ACTIVE
                </span>
              </div>

              {snapshot.tokens.items.length > 0 ? (
                <div className="mt-4 space-y-2">
                  {snapshot.tokens.items.slice(0, 6).map((tok, i) => (
                    <div
                      key={`${tok.txid}-${i}`}
                      className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/25 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                            {tok.ticker}
                          </span>
                          <span className="truncate font-medium text-slate-100">
                            {tok.name}
                          </span>
                          {tok.isAuthority && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                              AUTH
                            </span>
                          )}
                        </div>
                        <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
                          {tok.groupAddress}
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono tabular-nums">
                        <div className="text-slate-100">{tok.quantity}</div>
                        <a
                          href={`https://explorer.nexa.org/tx/${tok.txid}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[10px] text-emerald-400 hover:underline"
                        >
                          {tok.txid.slice(0, 8)}… ↗
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="surface-inset mt-4 rounded-lg p-5">
                  <div className="font-mono text-xs text-slate-200">
                    No native group/token outputs in the latest{" "}
                    {snapshot.tokens.scannedBlocks || 10} mainnet blocks
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                    NexaPulse scanned {snapshot.tokens.scannedTxs} live transactions
                    (mempool + recent blocks) directly on Rostrum looking for{" "}
                    <code className="font-mono text-slate-300">token_id_hex</code>{" "}
                    and <code className="font-mono text-slate-300">group</code>{" "}
                    outputs. As soon as any token mint, NFT transfer, or DEX swap
                    hits the chain, it appears here and in{" "}
                    <code className="font-mono text-emerald-300">
                      GET /api/v1/tokens
                    </code>
                    .
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2 font-mono text-[11px] text-slate-400">
                    <span className="rounded bg-white/[0.04] px-2 py-1">
                      Scanned Blocks: {snapshot.tokens.scannedBlocks}
                    </span>
                    <span className="rounded bg-white/[0.04] px-2 py-1">
                      Scanned Txs: {snapshot.tokens.scannedTxs}
                    </span>
                    <span className="rounded bg-white/[0.04] px-2 py-1">
                      Endpoint: /api/v1/tokens
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500">
              <span>Live token genesis metadata lookup enabled</span>
              <span className="font-mono">{snapshot.tokens.source}</span>
            </div>
          </div>

          {/* Dynamic USD Pricing Tiers & Custom Whale Alert Webhooks */}
          <div className="surface-panel flex flex-col justify-between rounded-xl p-6 lg:col-span-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-4">
                <div className="flex items-center gap-2.5">
                  <Bell className="h-5 w-5 text-emerald-400" />
                  <div>
                    <h2 className="font-display text-base font-semibold tracking-tight text-slate-100">
                      Dynamic USD Pricing &amp; Whale Webhooks
                    </h2>
                    <p className="text-xs text-slate-400">
                      USD-pegged x402 quote previews &amp; HTTPS alert subscriptions
                    </p>
                  </div>
                </div>
                <span className="rounded bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                  {gateway.activeWebhooks} ACTIVE HOOKS
                </span>
              </div>

              {/* Dynamic USD-pegged live quote tiers */}
              <div className="mt-4 grid grid-cols-3 gap-2.5 font-mono">
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[10px] text-slate-500">/pulse · $0.001</div>
                  <div className="mt-1 text-xs font-semibold text-slate-100 tabular-nums">
                    {gateway.invoice.dynamic_usd_preview_nexa.tier_pulse_001.toLocaleString()}{" "}
                    NEXA
                  </div>
                </div>
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[10px] text-slate-500">/data · $0.005</div>
                  <div className="mt-1 text-xs font-semibold text-emerald-300 tabular-nums">
                    {gateway.invoice.dynamic_usd_preview_nexa.tier_data_005.toLocaleString()}{" "}
                    NEXA
                  </div>
                </div>
                <div className="surface-inset rounded-lg p-3">
                  <div className="text-[10px] text-slate-500">/webhooks · $0.025</div>
                  <div className="mt-1 text-xs font-semibold text-amber-300 tabular-nums">
                    {gateway.invoice.dynamic_usd_preview_nexa.tier_webhook_025.toLocaleString()}{" "}
                    NEXA
                  </div>
                </div>
              </div>

              {/* Webhook Subscription Builder */}
              <div className="surface-inset mt-4 space-y-2.5 rounded-lg p-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-200">
                    Register Custom Whale Alert Webhook
                  </span>
                  <span className="font-mono text-[10px] text-amber-300">
                    POST /api/v1/webhooks
                  </span>
                </div>

                <input
                  type="url"
                  value={hookUrl}
                  onChange={(e) => setHookUrl(e.target.value)}
                  placeholder="https://your-server.example/nexa-webhook"
                  className="w-full rounded-lg border border-white/10 bg-[#070a0d] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
                />

                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="100"
                    value={hookMinNexa}
                    onChange={(e) => setHookMinNexa(e.target.value)}
                    placeholder="Min NEXA (e.g. 5000000)"
                    className="rounded-lg border border-white/10 bg-[#070a0d] px-3 py-2 font-mono text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
                  />
                  <select
                    value={hookEvent}
                    onChange={(e) =>
                      setHookEvent(
                        e.target.value as "whale_alert" | "token_activity" | "all"
                      )
                    }
                    className="rounded-lg border border-white/10 bg-[#070a0d] px-3 py-2 font-mono text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
                  >
                    <option value="all">Whales + Tokens</option>
                    <option value="whale_alert">Whales Only</option>
                    <option value="token_activity">Tokens Only</option>
                  </select>
                </div>

                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={hookTxid}
                    onChange={(e) => setHookTxid(e.target.value)}
                    placeholder="X-Payment-TxId (64-char hex)"
                    className="min-w-[180px] flex-1 rounded-lg border border-white/10 bg-[#070a0d] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={submittingHook}
                    onClick={registerWebhook}
                    className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-50"
                  >
                    {submittingHook ? "Activating..." : "Subscribe"}
                  </button>
                </div>

                {hookStatus && (
                  <p
                    className={`rounded-md px-2.5 py-1.5 font-mono text-[11px] ${
                      hookStatus.tone === "ok"
                        ? "bg-emerald-500/12 text-emerald-300"
                        : hookStatus.tone === "warn"
                          ? "bg-amber-500/12 text-amber-200"
                          : "bg-rose-500/12 text-rose-300"
                    }`}
                  >
                    {hookStatus.text}
                  </p>
                )}
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500">
              <span>SSRF-safe HTTPS-only delivery · auto-deduped by txid</span>
              <span className="font-mono">NEXA_PRICE_USD ready</span>
            </div>
          </div>
        </section>

        {/* Multi-Exchange Arbitrage Desk + AI Agent Power-Tools (/address & /extract) */}
        <PowerToolsSection
          arbitrage={snapshot.arbitrage}
          invoice={gateway.invoice}
        />

        {/* Interactive HTTP 402 Playground */}
        <MicropaymentPlayground
          invoice={gateway.invoice}
          allowDemoTxid={gateway.allowDemoTxid}
          onStepChange={setActiveStep}
          onPaymentSettled={() => refreshData(false)}
        />

        {/* Copy-Pasteable AI Agent & MCP Integration Code */}
        <AgentCodeSnippets invoice={gateway.invoice} />
      </main>

      {/* Footer */}
      <footer className="mt-10 border-t border-white/[0.07] py-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-medium text-slate-300">NexaPulse</span>
            <span>·</span>
            <span>Global Nexa Layer-1 Intelligence</span>
            <span>·</span>
            <span>Rostrum: {snapshot.network.rostrumNode}</span>
          </div>
          <div className="flex flex-wrap items-center gap-4 font-mono">
            <a href="/llms.txt" className="hover:text-slate-300">
              /llms.txt
            </a>
            <a href="/openapi.json" className="hover:text-slate-300">
              /openapi.json
            </a>
            <a href="/.well-known/ai-plugin.json" className="hover:text-slate-300">
              ai-plugin.json
            </a>
            <a href="/api/v1/webhooks" className="hover:text-slate-300">
              /api/v1/webhooks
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
