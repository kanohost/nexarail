"use client";

import { useCallback, useMemo, useState } from "react";
import {
  Activity,
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  Cpu,
  ExternalLink,
  FileCode2,
  Landmark,
  RefreshCw,
  Shield,
  TrendingDown,
  TrendingUp,
  Waves,
  Zap,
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

function formatUsdPrice(val: number): string {
  if (val < 0.0001) return `$${val.toFixed(9)}`;
  if (val < 1) return `$${val.toFixed(6)}`;
  return `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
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
        label: "Exchange Outflow",
        cls: "bg-emerald-500/12 text-emerald-300",
        Icon: ArrowUpRight,
      };
    case "exchange_inflow":
      return {
        label: "Exchange Inflow",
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
        label: "Whale Transfer",
        cls: "bg-sky-500/12 text-sky-300",
        Icon: ArrowRightLeft,
      };
  }
}

export function NexaPulseDashboard({
  initialSnapshot,
  initialGateway,
}: NexaPulseDashboardProps) {
  const [snapshot, setSnapshot] = useState<NexaPulseSnapshot>(initialSnapshot);
  const [gateway, setGateway] = useState<GatewaySummary>(initialGateway);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Interactive P2P FX converter state
  const [fxAmount, setFxAmount] = useState("100");
  const [fxCurrency, setFxCurrency] = useState<"USD" | "NGN">("USD");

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

  const isPositiveChange = snapshot.market.change24hPct >= 0;

  return (
    <div className="min-h-screen">
      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#070a0d]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
              <Zap className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-display text-base font-semibold tracking-tight text-slate-100">
                  NexaPulse
                </span>
                <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-slate-300">
                  x402 Gateway
                </span>
              </div>
              <p className="hidden text-[11px] text-slate-400 sm:block">
                Nexa Layer-1 Telemetry &amp; AI Micropayment API
              </p>
            </div>
          </div>

          <nav
            aria-label="Primary discovery links"
            className="hidden items-center gap-5 text-xs text-slate-400 md:flex"
          >
            <a href="#whale-alerts" className="transition-colors hover:text-slate-100">
              Whale Alerts
            </a>
            <a href="#p2p-fx-desk" className="transition-colors hover:text-slate-100">
              USD/NGN P2P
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
              Agent SDK
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            <a
              href="/llms.txt"
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11px] text-slate-300 transition-colors hover:bg-white/[0.08] sm:inline-flex"
            >
              <FileCode2 className="h-3.5 w-3.5 text-emerald-400" />
              llms.txt
            </a>
            <a
              href="/openapi.json"
              target="_blank"
              rel="noreferrer"
              className="hidden items-center gap-1 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11px] text-slate-300 transition-colors hover:bg-white/[0.08] lg:inline-flex"
            >
              openapi.json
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
        {/* Hero Header */}
        <section className="flex flex-col gap-4 border-b border-white/[0.07] pb-6 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100 sm:text-3xl">
              Nexa Market Telemetry &amp; 0-Conf AI Micropayment Gateway
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              Free human market dashboard for NEXA spot pricing, whale flows, and
              Nigerian USD/NGN P2P benchmarks — backed by a 5-minute edge cache
              and an HTTP 402 NEXA API for autonomous AI Agents.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="surface-inset flex items-center gap-2 rounded-lg px-3 py-2 font-mono">
              <span
                className={`h-2 w-2 rounded-full ${
                  snapshot.cache.mode === "live"
                    ? "bg-emerald-400"
                    : snapshot.cache.mode === "degraded"
                      ? "bg-amber-400"
                      : "bg-slate-400"
                }`}
              />
              <span className="text-slate-400">Feed:</span>
              <span className="uppercase text-slate-200">{snapshot.cache.mode}</span>
            </div>
            <div className="surface-inset rounded-lg px-3 py-2 font-mono text-slate-300 tabular-nums">
              TTL 5m · Age {snapshot.cache.ageSeconds}s
              {snapshot.cache.responseLatencyMs !== undefined && (
                <span className="text-slate-500">
                  {" "}
                  · {snapshot.cache.responseLatencyMs}ms
                </span>
              )}
            </div>
          </div>
        </section>

        {/* Merchant Config Reminder (shown only when using default .env example address) */}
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

        {/* Analytical Workspace: Whale Alerts + P2P FX Desk */}
        <section className="grid gap-6 lg:grid-cols-12">
          {/* Whale Transaction Alerts */}
          <div
            id="whale-alerts"
            className="surface-panel flex flex-col rounded-xl p-6 lg:col-span-7"
          >
            <div className="flex items-center justify-between border-b border-white/[0.07] pb-4">
              <div className="flex items-center gap-2.5">
                <Waves className="h-5 w-5 text-emerald-400" />
                <div>
                  <h2 className="font-display text-base font-semibold tracking-tight text-slate-100">
                    Nexa Whale Transaction Alerts
                  </h2>
                  <p className="text-xs text-slate-400">
                    Large UTXO movements &amp; mining payouts tracked across Rostrum
                  </p>
                </div>
              </div>
              <span className="font-mono text-[11px] text-emerald-400">
                {snapshot.whales.some((w) => w.isLiveOnChain)
                  ? "Live On-Chain (Last 8 Blocks + Mempool)"
                  : "Benchmark Feed"}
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
                          {formatCompactNexa(whale.amountNexa)}
                        </td>

                        <td className="py-3.5 pr-3 font-mono tabular-nums">
                          <div className="text-slate-200">
                            ${whale.amountUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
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
                    USD / NGN P2P FX Desk
                  </h2>
                  <p className="text-xs text-slate-400">
                    Nigerian Naira P2P liquidity spread &amp; instant NEXA quote
                  </p>
                </div>
                <span className="rounded bg-amber-500/12 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-300">
                  NGN BENCHMARK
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

              {/* Interactive Converter */}
              <div className="surface-inset mt-4 rounded-lg p-4">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="fx-converter-input"
                    className="text-xs font-medium text-slate-300"
                  >
                    Instant Naira / Dollar / NEXA Quote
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

                <div className="mt-3 space-y-2 border-t border-white/[0.06] pt-3 font-mono text-xs tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">USD Equivalent</span>
                    <span className="text-slate-200">
                      ${conversion.usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">NGN P2P Equivalent</span>
                    <span className="text-amber-300">
                      {formatNgn(conversion.ngn)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">NEXA Purchasing Power</span>
                    <span className="font-semibold text-emerald-300">
                      {Math.round(conversion.nexa).toLocaleString()} NEXA
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px] text-slate-500">
              <span>₦1,000 ≈ {snapshot.p2p_rates.nexaPer1000Ngn.toLocaleString()} NEXA</span>
              <span className="truncate font-mono">{snapshot.p2p_rates.source}</span>
            </div>
          </div>
        </section>

        {/* Interactive HTTP 402 Micropayment Testing Widget */}
        <MicropaymentPlayground
          invoice={gateway.invoice}
          allowDemoTxid={gateway.allowDemoTxid}
          onPaymentSettled={() => refreshData(false)}
        />

        {/* Copy-Pasteable AI Agent Integration Code */}
        <AgentCodeSnippets invoice={gateway.invoice} />
      </main>

      {/* Footer */}
      <footer className="mt-10 border-t border-white/[0.07] py-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-medium text-slate-300">NexaPulse</span>
            <span>·</span>
            <span>Rostrum: {snapshot.network.rostrumNode}</span>
            <span>·</span>
            <span>Bunny.net Magic Containers Ready</span>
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
