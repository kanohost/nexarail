"use client";

import { useState } from "react";
import { ArrowRightLeft, Globe, Loader2, Search, Wallet } from "lucide-react";
import type { ArbitrageSummary, PaymentInvoice } from "@/lib/types";

interface PowerToolsSectionProps {
  arbitrage?: ArbitrageSummary;
  invoice: PaymentInvoice;
}

function formatPrice(val: number): string {
  if (!val || val <= 0) return "—";
  if (val < 0.0001) return `$${val.toFixed(10).replace(/0+$/, "")}`;
  return `$${val.toFixed(6)}`;
}

function formatCompactUsd(amount: number): string {
  if (amount >= 1e6) return `$${(amount / 1e6).toFixed(2)}M`;
  if (amount >= 1e3) return `$${(amount / 1e3).toFixed(1)}K`;
  return `$${amount.toFixed(0)}`;
}

export function PowerToolsSection({
  arbitrage,
  invoice,
}: PowerToolsSectionProps) {
  const [toolTab, setToolTab] = useState<"address" | "extract">("address");
  const [cashaddr, setCashaddr] = useState(invoice.recipient_address);
  const [targetUrl, setTargetUrl] = useState("https://nexa.org");
  const [txid, setTxid] = useState("");
  const [loading, setLoading] = useState(false);
  const [output, setOutput] = useState<{
    status: number;
    latencyMs: number;
    endpoint: string;
    body: unknown;
  } | null>(null);

  const runPowerTool = async () => {
    setLoading(true);
    const start = performance.now();
    const endpoint =
      toolTab === "address"
        ? `/api/v1/address/${encodeURIComponent(cashaddr.trim())}`
        : `/api/v1/extract?url=${encodeURIComponent(targetUrl.trim())}`;
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (txid.trim()) headers["X-Payment-TxId"] = txid.trim();
      const res = await fetch(endpoint, { headers, cache: "no-store" });
      const body: unknown = await res.json().catch(() => ({ error: "non_json" }));
      setOutput({
        status: res.status,
        latencyMs: Math.round(performance.now() - start),
        endpoint,
        body,
      });
    } catch (err) {
      setOutput({
        status: 0,
        latencyMs: Math.round(performance.now() - start),
        endpoint,
        body: { error: err instanceof Error ? err.message : "Network error" },
      });
    } finally {
      setLoading(false);
    }
  };

  const venues = arbitrage?.venues ?? [];

  return (
    <section id="arbitrage-tools" className="grid gap-6 lg:grid-cols-12">
      {/* Left: Multi-Exchange Arbitrage Spreads */}
      <div className="surface-panel flex flex-col justify-between rounded-xl p-6 lg:col-span-7">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-4">
            <div className="flex items-center gap-2.5">
              <ArrowRightLeft className="h-5 w-5 text-emerald-400" />
              <div>
                <h2 className="font-display text-base font-semibold tracking-tight text-slate-100">
                  Multi-Exchange NEXA Arbitrage Desk
                </h2>
                <p className="text-xs text-slate-400">
                  Live order-book bid/ask comparison across global spot venues (
                  <code className="font-mono text-[11px] text-emerald-300">
                    /api/v1/arbitrage
                  </code>
                  )
                </p>
              </div>
            </div>
            <span
              className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium ${
                arbitrage?.executable
                  ? "bg-emerald-500/15 text-emerald-300"
                  : "bg-slate-700/60 text-slate-300"
              }`}
            >
              {arbitrage?.executable
                ? `+${arbitrage.grossSpreadPct.toFixed(2)}% SPREAD`
                : "TIGHT SPREAD"}
            </span>
          </div>

          {arbitrage?.bestBuy && arbitrage?.bestSell && (
            <div className="mt-4 grid gap-2.5 sm:grid-cols-3">
              <div className="surface-inset rounded-lg p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500">
                  Lowest Ask (Buy)
                </div>
                <div className="mt-1 font-mono text-xs font-semibold text-emerald-300">
                  {arbitrage.bestBuy.exchange}
                </div>
                <div className="font-mono text-[11px] text-slate-300 tabular-nums">
                  {formatPrice(arbitrage.bestBuy.ask)}
                </div>
              </div>
              <div className="surface-inset rounded-lg p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500">
                  Highest Bid (Sell)
                </div>
                <div className="mt-1 font-mono text-xs font-semibold text-amber-300">
                  {arbitrage.bestSell.exchange}
                </div>
                <div className="font-mono text-[11px] text-slate-300 tabular-nums">
                  {formatPrice(arbitrage.bestSell.bid)}
                </div>
              </div>
              <div className="surface-inset rounded-lg p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500">
                  Gross Est. / $1,000
                </div>
                <div
                  className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                    arbitrage.profitPer1000Usd > 0
                      ? "text-emerald-300"
                      : "text-slate-300"
                  }`}
                >
                  {arbitrage.profitPer1000Usd >= 0 ? "+" : ""}$
                  {arbitrage.profitPer1000Usd.toFixed(2)}
                </div>
                <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {arbitrage.grossSpreadPct >= 0 ? "+" : ""}
                  {arbitrage.grossSpreadPct.toFixed(2)}% gross
                </div>
              </div>
            </div>
          )}

          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[460px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.06] text-[10.5px] uppercase tracking-wider text-slate-500">
                  <th className="pb-2 font-medium">Exchange</th>
                  <th className="pb-2 font-medium">Best Bid</th>
                  <th className="pb-2 font-medium">Best Ask</th>
                  <th className="pb-2 font-medium">Book Spread</th>
                  <th className="pb-2 text-right font-medium">24h Volume</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05] font-mono tabular-nums">
                {venues.length > 0 ? (
                  venues.map((v) => (
                    <tr key={`${v.exchange}-${v.pair}`} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 pr-3">
                        <div className="font-sans font-medium text-slate-100">
                          {v.exchange}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {v.pair} · {v.source}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 text-emerald-300">
                        {formatPrice(v.bid)}
                      </td>
                      <td className="py-2.5 pr-3 text-amber-200">
                        {formatPrice(v.ask)}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-300">
                        {v.spreadPct.toFixed(2)}%
                      </td>
                      <td className="py-2.5 text-right text-slate-200">
                        {formatCompactUsd(v.volume24hUsd)}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5} className="py-4 text-center font-sans text-slate-400">
                      Loading live exchange order books...
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 font-mono text-[11px] text-slate-500">
          <span>Direct L1 orderbooks: MEXC · NonKYC · CoinPaprika</span>
          <span>GET /api/v1/arbitrage</span>
        </div>
      </div>

      {/* Right: AI Agent Power-Tools Sandbox (Address Lookup + Web-to-Markdown) */}
      <div className="surface-panel flex flex-col justify-between rounded-xl p-6 lg:col-span-5">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-4">
            <div className="flex items-center gap-2">
              {toolTab === "address" ? (
                <Wallet className="h-5 w-5 text-sky-400" />
              ) : (
                <Globe className="h-5 w-5 text-emerald-400" />
              )}
              <div>
                <h2 className="font-display text-base font-semibold tracking-tight text-slate-100">
                  AI Agent Power-Tools
                </h2>
                <p className="text-xs text-slate-400">
                  Rostrum address lookup &amp; Web-to-Markdown AI reader
                </p>
              </div>
            </div>
            <div className="inline-flex rounded-lg border border-white/10 bg-[#070b10] p-0.5 font-mono text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setToolTab("address");
                  setOutput(null);
                }}
                className={`rounded-md px-2 py-1 ${
                  toolTab === "address"
                    ? "bg-white/12 text-slate-100"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                /address
              </button>
              <button
                type="button"
                onClick={() => {
                  setToolTab("extract");
                  setOutput(null);
                }}
                className={`rounded-md px-2 py-1 ${
                  toolTab === "extract"
                    ? "bg-white/12 text-slate-100"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                /extract
              </button>
            </div>
          </div>

          <div className="surface-inset mt-4 space-y-2.5 rounded-lg p-4">
            {toolTab === "address" ? (
              <>
                <label className="block text-xs font-medium text-slate-300">
                  Nexa Mainnet CashAddr (Balance, UTXOs, Tokens &amp; History)
                </label>
                <input
                  type="text"
                  value={cashaddr}
                  onChange={(e) => setCashaddr(e.target.value)}
                  placeholder="nexa:nqtsq5g5..."
                  className="w-full rounded-lg border border-white/10 bg-[#06090d] px-3 py-2 font-mono text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
                />
              </>
            ) : (
              <>
                <label className="block text-xs font-medium text-slate-300">
                  Public HTTPS URL (Clean LLM-Ready Markdown Reader)
                </label>
                <input
                  type="url"
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="https://nexa.org"
                  className="w-full rounded-lg border border-white/10 bg-[#06090d] px-3 py-2 font-mono text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
                />
              </>
            )}

            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={txid}
                onChange={(e) => setTxid(e.target.value)}
                placeholder="Optional X-Payment-TxId (omit for 402 invoice)"
                className="min-w-[160px] flex-1 rounded-lg border border-white/10 bg-[#06090d] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
              />
              <button
                type="button"
                disabled={loading}
                onClick={runPowerTool}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-50"
              >
                {loading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                {toolTab === "address" ? "Lookup" : "Extract"}
              </button>
            </div>

            {output && (
              <div className="mt-2 rounded-lg border border-white/[0.07] bg-black/45 p-3">
                <div className="mb-1.5 flex items-center justify-between font-mono text-[10.5px]">
                  <span className="truncate text-slate-400">{output.endpoint}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 ${
                      output.status === 200
                        ? "bg-emerald-500/15 text-emerald-300"
                        : output.status === 402
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-rose-500/15 text-rose-300"
                    }`}
                  >
                    HTTP {output.status} · {output.latencyMs}ms
                  </span>
                </div>
                <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-slate-200">
                  {JSON.stringify(output.body, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 font-mono text-[11px] text-slate-500">
          <span>{toolTab === "address" ? "4 Rostrum RPCs batched" : "SSRF-safe · 16K Markdown"}</span>
          <span>x402-nexa-0conf</span>
        </div>
      </div>
    </section>
  );
}
