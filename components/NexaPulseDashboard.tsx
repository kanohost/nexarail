"use client";

import { Fragment, useCallback, useMemo, useState } from "react";
import type { NexaPulseSnapshot, PaymentInvoice, WhaleAlert } from "@/lib/types";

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

type WorkspaceTab = "whales" | "arbitrage" | "tools" | "tokens" | "sdk";
type PaidEndpoint =
  | "/api/v1/data"
  | "/api/v1/pulse"
  | "/api/v1/mempool"
  | "/api/v1/tokens"
  | "/api/v1/arbitrage";
type SdkTab = "libnexa" | "curl" | "webhook" | "mcp";

const PAID_ENDPOINTS: PaidEndpoint[] = [
  "/api/v1/data",
  "/api/v1/pulse",
  "/api/v1/mempool",
  "/api/v1/tokens",
  "/api/v1/arbitrage",
];

const JSON_TOKEN_REGEX =
  /("(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;

function renderHighlightedJson(data: unknown) {
  const pretty = JSON.stringify(data, null, 2);
  const parts: Array<{ text: string; cls?: string }> = [];
  let lastIndex = 0;

  for (const match of pretty.matchAll(JSON_TOKEN_REGEX)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) parts.push({ text: pretty.slice(lastIndex, idx) });
    const token = match[0];
    let cls = "text-[#7DD3FC]";
    if (token.startsWith('"')) {
      cls = token.endsWith(":") ? "text-[#30D598]" : "text-[#F0B956]";
    } else if (token === "true" || token === "false") {
      cls = "text-[#FF785A]";
    } else if (token === "null") {
      cls = "text-[#98958D]";
    }
    parts.push({ text: token, cls });
    lastIndex = idx + token.length;
  }
  if (lastIndex < pretty.length) parts.push({ text: pretty.slice(lastIndex) });

  return parts.map((p, i) =>
    p.cls ? (
      <span key={i} className={p.cls}>
        {p.text}
      </span>
    ) : (
      <Fragment key={i}>{p.text}</Fragment>
    )
  );
}

function formatUsdPrice(val: number): string {
  if (!val || val <= 0) return "$0.000000000";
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

function formatRelativeAge(iso: string): string {
  const diffSec = Math.max(
    0,
    Math.round((Date.now() - new Date(iso).getTime()) / 1000)
  );
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  return `${Math.round(diffMin / 60)}h ago`;
}

function whaleKindLabel(dir: WhaleAlert["direction"]) {
  switch (dir) {
    case "consolidation":
      return { text: "CONSOL", tone: "var(--nr-pine)" };
    case "mempool_0conf":
      return { text: "0-CONF", tone: "var(--nr-signal)" };
    case "mining_payout":
      return { text: "MINER", tone: "var(--nr-amber)" };
    default:
      return { text: "WHALE", tone: "var(--nr-ink)" };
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
    const val =
      i === count - 1
        ? priceUsd
        : Math.max(priceUsd * 0.4, linear * (1 + wave * Math.sin(t * Math.PI)));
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
  const height = 155;
  const padTop = 14;
  const padBottom = 14;

  const points: ChartPoint[] = raw.map((p, idx) => {
    const x = (idx / (count - 1)) * width;
    const norm = (p.priceUsd - minVal) / span;
    const y = height - padBottom - norm * (height - padTop - padBottom);
    return { ...p, x, y };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${width},${height} L0,${height} Z`;
  return { points, linePath, areaPath, width, height };
}

function NexaRailMark({ size = 34 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="1" y="1" width="62" height="62" rx="6" fill="#18181C" stroke="#34343B" strokeWidth="2" />
      <path
        d="M12.5 50V29.5C12.5 16.5 26 14 32.5 23L41 34.8C43.2 37.8 45.5 36.8 45.5 33.2V19"
        stroke="#F4F2EC"
        strokeWidth="4.6"
        strokeLinecap="butt"
        strokeLinejoin="round"
      />
      <path
        d="M20.5 50V30.5C20.5 24.5 25 23.8 28 28L37 40.5C42.5 48.2 53 45.8 53 34.5V23.5"
        stroke="#F4F2EC"
        strokeWidth="4.6"
        strokeLinecap="butt"
        strokeLinejoin="round"
      />
      <circle cx="53" cy="14.5" r="4.2" fill="#D9381E" />
    </svg>
  );
}

export function NexaPulseDashboard({
  initialSnapshot,
  initialGateway,
}: NexaPulseDashboardProps) {
  const [snapshot, setSnapshot] = useState<NexaPulseSnapshot>(initialSnapshot);
  const [gateway, setGateway] = useState<GatewaySummary>(initialGateway);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("whales");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [showQr, setShowQr] = useState(false);

  // Above-the-fold 402 Clearing Terminal state
  const [endpoint, setEndpoint] = useState<PaidEndpoint>("/api/v1/data");
  const [txid, setTxid] = useState("");
  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(1);
  const [termLoading, setTermLoading] = useState(false);
  const [termRes, setTermRes] = useState<{
    status: number;
    statusText: string;
    latencyMs: number;
    endpoint: string;
    headers: Record<string, string>;
    body: unknown;
  } | null>(null);

  // Power-Tools state (/address & /extract)
  const [addrInput, setAddrInput] = useState(initialGateway.invoice.recipient_address);
  const [addrTxid, setAddrTxid] = useState("");
  const [addrLoading, setAddrLoading] = useState(false);
  const [addrRes, setAddrRes] = useState<{
    status: number;
    latencyMs: number;
    body: unknown;
  } | null>(null);

  const [extractUrl, setExtractUrl] = useState("https://nexa.org");
  const [extractTxid, setExtractTxid] = useState("");
  const [extractLoading, setExtractLoading] = useState(false);
  const [extractRes, setExtractRes] = useState<{
    status: number;
    latencyMs: number;
    body: unknown;
  } | null>(null);

  // Webhook subscription state
  const [hookUrl, setHookUrl] = useState("https://your-bot.example/nexarail-alerts");
  const [hookMinNexa, setHookMinNexa] = useState("5000000");
  const [hookEvent, setHookEvent] = useState<"all" | "whale_alert" | "token_activity">("all");
  const [hookTxid, setHookTxid] = useState("");
  const [hookLoading, setHookLoading] = useState(false);
  const [hookMsg, setHookMsg] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);

  // SDK tabs state
  const [sdkTab, setSdkTab] = useState<SdkTab>("libnexa");
  const [copiedCode, setCopiedCode] = useState(false);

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

  const copyMerchantAddr = async () => {
    try {
      await navigator.clipboard.writeText(gateway.invoice.recipient_address);
      setCopiedAddr(true);
      setTimeout(() => setCopiedAddr(false), 1600);
    } catch {}
  };

  const attachPayHeader = (headers: Record<string, string>, cred: string) => {
    const clean = cred.trim();
    if (!clean) return;
    if (clean.startsWith("nr_sess_")) {
      headers["X-NexaRail-Session"] = clean;
    } else {
      headers["X-Payment-TxId"] = clean;
    }
  };

  const runTerminal = async (mode: "challenge" | "verify") => {
    setTermLoading(true);
    setActiveStep(mode === "verify" ? 2 : 1);
    const t0 = performance.now();
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (mode === "verify" && txid.trim()) {
        attachPayHeader(headers, txid);
      }
      const res = await fetch(endpoint, { headers, cache: "no-store" });
      const body: unknown = await res.json().catch(() => ({ error: "non_json" }));
      const hdrs: Record<string, string> = {};
      for (const k of [
        "payment-required",
        "payment-response",
        "x-payment-mode",
        "x-session-credits-remaining",
        "x-payment-protocol",
        "x-payment-amount-nexa",
        "x-payment-verified",
      ]) {
        const v = res.headers.get(k);
        if (v) hdrs[k] = v;
      }
      setTermRes({
        status: res.status,
        statusText: res.status === 402 ? "Payment Required" : res.status === 200 ? "OK" : res.statusText,
        latencyMs: Math.round(performance.now() - t0),
        endpoint,
        headers: hdrs,
        body,
      });
      if (res.status === 200) {
        setActiveStep(3);
        void refreshData(false);
      } else if (res.status === 402) {
        setActiveStep(1);
      }
    } finally {
      setTermLoading(false);
    }
  };

  const runAddressLookup = async () => {
    setAddrLoading(true);
    const t0 = performance.now();
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      attachPayHeader(headers, addrTxid);
      const res = await fetch(
        `/api/v1/address/${encodeURIComponent(addrInput.trim())}`,
        { headers, cache: "no-store" }
      );
      const body: unknown = await res.json().catch(() => ({ error: "non_json" }));
      setAddrRes({ status: res.status, latencyMs: Math.round(performance.now() - t0), body });
    } finally {
      setAddrLoading(false);
    }
  };

  const runWebExtract = async () => {
    setExtractLoading(true);
    const t0 = performance.now();
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      attachPayHeader(headers, extractTxid);
      const res = await fetch(
        `/api/v1/extract?url=${encodeURIComponent(extractUrl.trim())}`,
        { headers, cache: "no-store" }
      );
      const body: unknown = await res.json().catch(() => ({ error: "non_json" }));
      setExtractRes({ status: res.status, latencyMs: Math.round(performance.now() - t0), body });
    } finally {
      setExtractLoading(false);
    }
  };

  const submitWebhook = async () => {
    setHookLoading(true);
    setHookMsg(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      attachPayHeader(headers, hookTxid);
      const res = await fetch("/api/v1/webhooks", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: hookUrl.trim(),
          label: "NexaRail Hook",
          min_amount_nexa: Number(hookMinNexa) || 1_000_000,
          event_type: hookEvent,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        message?: string;
        subscription?: { id: string };
      };
      if (res.status === 201 && json.subscription) {
        setHookMsg({ tone: "ok", text: `Subscribed (${json.subscription.id}). Alerts active.` });
        void refreshData(false);
      } else if (res.status === 402) {
        setHookMsg({ tone: "warn", text: json.message || "Payment required to subscribe." });
      } else {
        setHookMsg({ tone: "err", text: json.message || `HTTP ${res.status} error` });
      }
    } finally {
      setHookLoading(false);
    }
  };

  const chart = useMemo(
    () =>
      build24hCurve(
        snapshot.market.priceUsd,
        snapshot.market.priceBtc,
        snapshot.market.change24hPct
      ),
    [snapshot.market.priceUsd, snapshot.market.priceBtc, snapshot.market.change24hPct]
  );

  const maxWhale = useMemo(
    () => Math.max(...snapshot.whales.map((w) => w.amountNexa), 1),
    [snapshot.whales]
  );
  const maxBlockTx = useMemo(
    () => Math.max(...snapshot.recentBlocks.map((b) => b.txCount), 1),
    [snapshot.recentBlocks]
  );

  const isPos = snapshot.market.change24hPct >= 0;
  const hovered = hoverIdx !== null ? chart.points[hoverIdx] ?? null : null;
  const arb = snapshot.arbitrage;
  const inv = gateway.invoice;

  const sdkCode: Record<SdkTab, { label: string; code: string }> = {
    libnexa: {
      label: "libnexa-ts Agent",
      code: `import { PrivateKey, TransactionBuilder, UnitUtils } from "libnexa-ts";
import WebSocket from "ws";

const RAIL_URL = "https://nexarail.kanohost.uk/api/v1/arbitrage";
const ROSTRUM_WSS = "wss://electrum.nexa.org:20004";

async function broadcast(rawHex: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(ROSTRUM_WSS);
    ws.on("open", () => ws.send(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "blockchain.transaction.broadcast", params: [rawHex]
    })));
    ws.on("message", (m) => {
      const j = JSON.parse(m.toString()); ws.close();
      j.error ? reject(new Error(j.error.message)) : resolve(j.result as string);
    });
    ws.on("error", reject);
  });
}

export async function callNexaRail(agentWif: string, utxo: { outpoint: string; satoshis: number; address: string }) {
  const probe = await fetch(RAIL_URL);
  if (probe.status !== 402) return probe.json();
  const { payment } = await probe.json();
  const tx = new TransactionBuilder()
    .from(utxo)
    .to(payment.recipient_address, UnitUtils.parseNEXA(payment.amount_nexa))
    .change(utxo.address)
    .feePerByte(3)
    .sign(PrivateKey.fromWIF(agentWif))
    .build();
  const txid = await broadcast(tx.checkedSerialize());
  const paid = await fetch(RAIL_URL, { headers: { "X-Payment-TxId": txid } });
  return paid.json();
}`,
    },
    curl: {
      label: "cURL x402 v2",
      code: `# 1. Probe any NexaRail endpoint for x402 v2 PAYMENT-REQUIRED + WWW-Authenticate
curl -i https://nexarail.kanohost.uk/api/v1/arbitrage

# 2. Pay-per-call (${inv.amount_nexa} NEXA to ${inv.recipient_address}) via X-Payment-TxId or x402 v2 PAYMENT-SIGNATURE:
curl -s "https://nexarail.kanohost.uk/api/v1/extract?url=https://nexa.org" \\
  -H "X-Payment-TxId: <64_CHAR_TXID_OR_TXIDEM>" | jq .

# 3. Or mint a Prepaid Session Pass once (e.g. 1,000 NEXA = 10 calls, <20ms each):
curl -s -X POST https://nexarail.kanohost.uk/api/v1/sessions \\
  -H "X-Payment-TxId: <64_CHAR_TXID_OR_TXIDEM>" | jq .

curl -s https://nexarail.kanohost.uk/api/v1/pulse \\
  -H "X-NexaRail-Session: nr_sess_..." | jq .`,
    },
    webhook: {
      label: "Webhook POST",
      code: `curl -X POST https://nexarail.kanohost.uk/api/v1/webhooks \\
  -H "Content-Type: application/json" \\
  -H "X-Payment-TxId: <64_CHAR_TXID_OR_TXIDEM>" \\
  -d '{
    "url": "https://your-bot.example/nexarail-alerts",
    "label": "Mainnet Whale Monitor",
    "min_amount_nexa": 5000000,
    "event_type": "all"
  }' | jq .`,
    },
    mcp: {
      label: "MCP Server (9 Tools)",
      code: `{
  "mcpServers": {
    "nexarail": {
      "command": "npx",
      "args": ["-y", "nexarail-mcp"],
      "env": {
        "NEXARAIL_URL": "https://nexarail.kanohost.uk",
        "NEXARAIL_SESSION": "nr_sess_optional_prepaid_pass"
      }
    }
  }
}`,
    },
  };

  return (
    <div
      className="min-h-screen"
      style={{ background: "var(--nr-canvas)", color: "var(--nr-ink)" }}
    >
      {/* Top Structural Masthead */}
      <header
        className="sticky top-0 z-30 border-b"
        style={{
          background: "var(--nr-canvas)",
          borderColor: "var(--nr-rule-strong)",
        }}
      >
        <div className="mx-auto flex max-w-[1380px] items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <NexaRailMark size={34} />
            <div>
              <div className="flex items-center gap-2">
                <span className="font-display text-lg font-bold tracking-[-0.03em]">
                  NEXARAIL
                </span>
                <span
                  className="px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-widest"
                  style={{
                    background: "var(--nr-signal-soft)",
                    color: "var(--nr-signal)",
                  }}
                >
                  x402
                </span>
              </div>
              <div
                className="font-mono text-[10px] uppercase tracking-[0.14em]"
                style={{ color: "var(--nr-ink-3)" }}
              >
                nexarail.com · mainnet
              </div>
            </div>
          </div>

          {/* Live Swiss Station Departure Telemetry */}
          <div
            className="hidden items-center gap-5 font-mono text-[11px] tabular-nums xl:flex"
            style={{ color: "var(--nr-ink-2)" }}
          >
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-2 w-2 rounded-full"
                style={{
                  background:
                    snapshot.cache.mode === "live"
                      ? "var(--nr-pine)"
                      : "var(--nr-signal)",
                }}
              />
              <strong style={{ color: "var(--nr-ink)" }}>
                BLK #{snapshot.network.blockHeight.toLocaleString()}
              </strong>
            </span>
            <span>
              SPOT{" "}
              <strong style={{ color: "var(--nr-ink)" }}>
                {formatUsdPrice(snapshot.market.priceUsd)}
              </strong>
            </span>
            {arb?.bestBuy && arb?.bestSell && (
              <span>
                ARB{" "}
                <strong style={{ color: "var(--nr-pine)" }}>
                  {arb.grossSpreadPct >= 0 ? "+" : ""}
                  {arb.grossSpreadPct.toFixed(2)}%
                </strong>
              </span>
            )}
            <span>
              MEMPOOL{" "}
              <strong style={{ color: "var(--nr-ink)" }}>
                {snapshot.mempool.txCount} TXS
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <a
              href="/llms.txt"
              target="_blank"
              rel="noreferrer"
              className="nr-btn-outline hidden px-2.5 py-1.5 font-mono text-[11px] sm:inline-flex"
            >
              /llms.txt
            </a>

            <button
              type="button"
              id="refresh-cache-btn"
              onClick={() => refreshData(true)}
              disabled={isRefreshing}
              className="nr-btn-primary px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider disabled:opacity-50"
            >
              {isRefreshing ? "SYNC..." : "SYNC"}
            </button>
          </div>
        </div>
      </header>

      {/* Main Architectural Perimeter Frame */}
      <main className="mx-auto max-w-[1380px] px-3 py-3 sm:px-6 sm:py-5">
        <div
          className="border"
          style={{
            borderColor: "var(--nr-rule-strong)",
            background: "var(--nr-surface)",
          }}
        >
          {/* Band 1: Flush 4-Cell Clearinghouse Ledger Strip */}
          <section
            aria-label="Key Network Metrics"
            className="grid border-b sm:grid-cols-2 lg:grid-cols-4"
            style={{ borderColor: "var(--nr-rule-strong)" }}
          >
            {/* Cell 01 */}
            <div
              className="border-b p-4 sm:border-r lg:border-b-0"
              style={{ borderColor: "var(--nr-rule)" }}
            >
              <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em]">
                <span style={{ color: "var(--nr-ink-3)" }}>01 // NEXA SPOT</span>
                <span
                  className="px-1.5 py-0.5 font-semibold tabular-nums"
                  style={
                    isPos
                      ? { background: "var(--nr-pine-soft)", color: "var(--nr-pine)" }
                      : { background: "var(--nr-signal-soft)", color: "var(--nr-signal)" }
                  }
                >
                  {isPos ? "+" : ""}
                  {snapshot.market.change24hPct.toFixed(2)}%
                </span>
              </div>
              <div className="mt-2.5 font-mono text-xl font-semibold tracking-tight tabular-nums">
                {formatUsdPrice(snapshot.market.priceUsd)}
              </div>
              <div
                className="mt-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums"
                style={{ color: "var(--nr-ink-2)" }}
              >
                <span>VOL {formatCompactUsd(snapshot.market.volume24hUsd)}</span>
                <span>MCAP {formatCompactUsd(snapshot.market.marketCapUsd)}</span>
              </div>
            </div>

            {/* Cell 02 */}
            <div
              className="border-b p-4 lg:border-b-0 lg:border-r"
              style={{ borderColor: "var(--nr-rule)" }}
            >
              <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em]">
                <span style={{ color: "var(--nr-ink-3)" }}>02 // LIVE ARB SPREAD</span>
                <span
                  className="px-1.5 py-0.5 font-semibold"
                  style={{
                    background: "var(--nr-pine-soft)",
                    color: "var(--nr-pine)",
                  }}
                >
                  {arb?.executable ? "OPEN" : "FLAT"}
                </span>
              </div>
              <div
                className="mt-2.5 font-mono text-xl font-semibold tracking-tight tabular-nums"
                style={{ color: arb?.grossSpreadPct > 0 ? "var(--nr-pine)" : "var(--nr-ink)" }}
              >
                {arb?.bestBuy && arb?.bestSell
                  ? `${arb.grossSpreadPct >= 0 ? "+" : ""}${arb.grossSpreadPct.toFixed(2)}%`
                  : "—"}
              </div>
              <div
                className="mt-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums"
                style={{ color: "var(--nr-ink-2)" }}
              >
                <span>
                  {arb?.bestBuy && arb?.bestSell
                    ? `${arb.bestBuy.exchange} → ${arb.bestSell.exchange}`
                    : "Scanning books"}
                </span>
                <span>
                  {arb?.bestBuy ? `+$${arb.profitPer1000Usd.toFixed(2)}/$1k` : ""}
                </span>
              </div>
            </div>

            {/* Cell 03 */}
            <div
              className="border-b p-4 sm:border-b-0 sm:border-r"
              style={{ borderColor: "var(--nr-rule)" }}
            >
              <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em]">
                <span style={{ color: "var(--nr-ink-3)" }}>03 // CHAIN &amp; MEMPOOL</span>
                <span className="font-semibold" style={{ color: "var(--nr-ink-2)" }}>
                  {snapshot.blockStats.avgBlockTimeSec}s AVG
                </span>
              </div>
              <div className="mt-2.5 font-mono text-xl font-semibold tracking-tight tabular-nums">
                #{snapshot.network.blockHeight.toLocaleString()}
              </div>
              <div
                className="mt-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums"
                style={{ color: "var(--nr-ink-2)" }}
              >
                <span>{snapshot.mempool.txCount} pending txs</span>
                <span>{snapshot.network.hashrateThs.toFixed(2)} TH/s</span>
              </div>
            </div>

            {/* Cell 04 */}
            <div className="p-4">
              <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em]">
                <span style={{ color: "var(--nr-ink-3)" }}>04 // X402 CLEARING</span>
                <span
                  className="px-1.5 py-0.5 font-semibold"
                  style={{
                    background: "var(--nr-signal-soft)",
                    color: "var(--nr-signal)",
                  }}
                >
                  0-CONF &lt;1S
                </span>
              </div>
              <div className="mt-2.5 font-mono text-xl font-semibold tracking-tight tabular-nums">
                {Number(inv.amount_nexa).toLocaleString()} NEXA
              </div>
              <div
                className="mt-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums"
                style={{ color: "var(--nr-ink-2)" }}
              >
                <span>{gateway.settledPayments} settled</span>
                <span>{gateway.totalNexaEarned.toLocaleString()} NEXA · {gateway.activeWebhooks} hooks</span>
              </div>
            </div>
          </section>

          {/* Band 2: Asymmetric Command Split (Left Editorial + Chart | Right Live Matte-Graphite 402 Terminal) */}
          <section
            className="grid border-b lg:grid-cols-12"
            style={{ borderColor: "var(--nr-rule-strong)" }}
          >
            {/* Left Desk (7 cols) */}
            <div
              className="flex flex-col justify-between border-b lg:col-span-7 lg:border-b-0 lg:border-r"
              style={{ borderColor: "var(--nr-rule-strong)" }}
            >
              <div className="p-6 sm:p-8">
                <div
                  className="font-mono text-[11px] uppercase tracking-[0.14em]"
                  style={{ color: "var(--nr-signal)" }}
                >
                  PROTOCOL // X402-NEXA-0CONF · ROSTRUM VERIFIED
                </div>
                <h1 className="mt-3 font-display text-3xl font-bold leading-[1.08] tracking-[-0.03em] sm:text-4xl">
                  Zero-Confirmation Payment Rails for Autonomous AI Agents.
                </h1>
                <p
                  className="mt-3.5 max-w-xl text-sm leading-relaxed"
                  style={{ color: "var(--nr-ink-2)" }}
                >
                  Machine-native HTTP 402 endpoints on Nexa Layer-1. Query real-time
                  whales, mempool velocity, native tokens, cross-exchange arbitrage,
                  Rostrum address UTXOs, and Web-to-Markdown extraction — settled in
                  under one second with no API keys, no credit cards, and no KYC.
                </p>

                <div className="mt-5 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => runTerminal("challenge")}
                    className="nr-btn-primary px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider"
                  >
                    Request 402 Invoice →
                  </button>
                  <button
                    type="button"
                    onClick={copyMerchantAddr}
                    className="nr-btn-outline px-4 py-2.5 font-mono text-xs font-medium uppercase tracking-wider"
                  >
                    {copiedAddr ? "CashAddr Copied ✓" : "Copy Merchant CashAddr"}
                  </button>
                  <a
                    href="https://github.com/kanohost/nexarail"
                    target="_blank"
                    rel="noreferrer"
                    className="nr-btn-outline px-3.5 py-2.5 font-mono text-xs font-medium uppercase tracking-wider"
                  >
                    GitHub ↗
                  </a>
                </div>
              </div>

              {/* Embedded 24h Clearing Tape SVG Chart */}
              <div
                className="border-t px-6 py-4 sm:px-8"
                style={{ borderColor: "var(--nr-rule)" }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                  <span
                    className="uppercase tracking-[0.12em]"
                    style={{ color: "var(--nr-ink-3)" }}
                  >
                    NEXA / USD · 24H CLEARING TAPE ({snapshot.market.source})
                  </span>
                  <span className="font-semibold tabular-nums">
                    {hovered
                      ? `${hovered.hourOffset === 0 ? "NOW" : `${hovered.hourOffset}H`} · ${formatUsdPrice(hovered.priceUsd)}`
                      : `SPOT ${formatUsdPrice(snapshot.market.priceUsd)} · HOVER TO INSPECT`}
                  </span>
                </div>

                <div className="mt-3">
                  <svg
                    viewBox={`0 0 ${chart.width} ${chart.height}`}
                    preserveAspectRatio="none"
                    className="h-[145px] w-full cursor-crosshair"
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
                    aria-label="24-hour NEXA to USD price tape"
                  >
                    <defs>
                      <linearGradient id="nrTapeGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop
                          offset="0%"
                          stopColor={isPos ? "#0B7A53" : "#D9381E"}
                          stopOpacity="0.22"
                        />
                        <stop
                          offset="100%"
                          stopColor={isPos ? "#0B7A53" : "#D9381E"}
                          stopOpacity="0.01"
                        />
                      </linearGradient>
                    </defs>
                    <path d={chart.areaPath} fill="url(#nrTapeGrad)" />
                    <path
                      d={chart.linePath}
                      fill="none"
                      stroke={isPos ? "#0B7A53" : "#D9381E"}
                      strokeWidth="2.2"
                      vectorEffect="non-scaling-stroke"
                    />
                    {hovered && (
                      <line
                        x1={hovered.x}
                        y1={0}
                        x2={hovered.x}
                        y2={chart.height}
                        stroke="currentColor"
                        strokeOpacity="0.35"
                        strokeDasharray="3 3"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </svg>
                  <div
                    className="mt-1 flex justify-between font-mono text-[10px] uppercase tracking-wider"
                    style={{ color: "var(--nr-ink-3)" }}
                  >
                    <span>-24H</span>
                    <span>-18H</span>
                    <span>-12H</span>
                    <span>-6H</span>
                    <span style={{ color: isPos ? "var(--nr-pine)" : "var(--nr-signal)" }}>
                      LIVE SPOT
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Right Desk (5 cols): Matte-Graphite Live HTTP 402 Clearing Terminal */}
            <div className="nr-term flex flex-col justify-between lg:col-span-5">
              <div>
                {/* Terminal Bar */}
                <div
                  className="flex items-center justify-between border-b px-4 py-3 font-mono text-[11px]"
                  style={{ borderColor: "var(--nr-term-rule)" }}
                >
                  <span className="font-semibold uppercase tracking-[0.12em] text-[#EDEAE2]">
                    402 CLEARING TERMINAL
                  </span>
                  <span
                    className="px-1.5 py-0.5 text-[10px] font-semibold"
                    style={
                      !termRes
                        ? { background: "#26262B", color: "#A1A1AA" }
                        : termRes.status === 200
                          ? { background: "rgba(48,213,152,0.16)", color: "#30D598" }
                          : termRes.status === 402
                            ? { background: "rgba(240,185,86,0.16)", color: "#F0B956" }
                            : { background: "rgba(255,82,50,0.18)", color: "#FF785A" }
                    }
                  >
                    {termRes
                      ? `HTTP ${termRes.status} · ${termRes.latencyMs}ms`
                      : "STANDBY"}
                  </span>
                </div>

                {/* 3-Station Railway Clearing Track */}
                <div
                  className="grid grid-cols-3 border-b font-mono text-[10px]"
                  style={{ borderColor: "var(--nr-term-rule)" }}
                >
                  {[
                    { n: 1 as const, label: "01 INVOICE" },
                    { n: 2 as const, label: "02 0-CONF" },
                    { n: 3 as const, label: "03 SETTLED" },
                  ].map((st) => {
                    const done = st.n < activeStep;
                    const active = st.n === activeStep;
                    return (
                      <div
                        key={st.n}
                        className="flex items-center gap-2 border-r px-3 py-2 last:border-r-0"
                        style={{
                          borderColor: "var(--nr-term-rule)",
                          background: active
                            ? "rgba(217,56,30,0.14)"
                            : done
                              ? "rgba(48,213,152,0.10)"
                              : "transparent",
                          color: active
                            ? "#FF785A"
                            : done
                              ? "#30D598"
                              : "#8E8B84",
                        }}
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{
                            background: active
                              ? "#D9381E"
                              : done
                                ? "#30D598"
                                : "#3F3F46",
                          }}
                        />
                        {st.label}
                      </div>
                    );
                  })}
                </div>

                {/* Endpoint Switcher */}
                <div
                  className="flex flex-wrap gap-1 border-b px-4 py-2.5 font-mono text-[11px]"
                  style={{ borderColor: "var(--nr-term-rule)" }}
                >
                  {PAID_ENDPOINTS.map((ep) => (
                    <button
                      key={ep}
                      type="button"
                      onClick={() => setEndpoint(ep)}
                      className="px-2 py-1 transition-colors"
                      style={
                        endpoint === ep
                          ? { background: "#EDEAE2", color: "#111113", fontWeight: 600 }
                          : { background: "#1F1F24", color: "#98958D" }
                      }
                    >
                      {ep.replace("/api/v1", "")}
                    </button>
                  ))}
                </div>

                {/* Invoice Terms + Wally QR + TxId Input */}
                <div
                  className="space-y-3 border-b p-4"
                  style={{ borderColor: "var(--nr-term-rule)" }}
                >
                  {(() => {
                    const isProEp = endpoint === "/api/v1/data" || endpoint === "/api/v1/arbitrage";
                    const epAmt =
                      inv.pricing_mode === "dynamic_usd"
                        ? isProEp
                          ? (inv.dynamic_usd_preview_nexa.tier_pro_0015 ?? inv.dynamic_usd_preview_nexa.tier_data_005)
                          : (inv.dynamic_usd_preview_nexa.tier_light_0005 ?? inv.dynamic_usd_preview_nexa.tier_pulse_001)
                        : Number(inv.amount_nexa);
                    const epUsd = inv.pricing_mode === "dynamic_usd" ? (isProEp ? 0.0015 : 0.0005) : inv.amount_usd_estimate;
                    const wallyUri = `${inv.recipient_address}?amount=${epAmt}&label=NexaRail`;
                    return (
                      <>
                        <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                          <span className="text-[#98958D]">
                            PAY{" "}
                            <strong className="text-[#EDEAE2]">
                              {Number(epAmt).toLocaleString()} NEXA
                            </strong>{" "}
                            (~${epUsd.toFixed(4)})
                          </span>
                          <span className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => setShowQr((v) => !v)}
                              className="font-semibold text-[#30D598] hover:underline"
                            >
                              {showQr ? "HIDE QR" : "WALLY QR"}
                            </button>
                            <button
                              type="button"
                              onClick={copyMerchantAddr}
                              className="text-[#FF785A] hover:underline"
                            >
                              {copiedAddr ? "COPIED" : "COPY ADDR"}
                            </button>
                          </span>
                        </div>
                        <div
                          className="select-all break-all px-2.5 py-2 font-mono text-[11px] text-[#D4D1C8]"
                          style={{ background: "#0B0B0D", border: "1px solid var(--nr-term-rule)" }}
                        >
                          {inv.recipient_address}
                        </div>
                        {showQr && (
                          <div
                            className="flex flex-wrap items-center gap-3 p-3"
                            style={{ background: "#0F0F12", border: "1px solid var(--nr-term-rule)" }}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={`/api/qr?uri=${encodeURIComponent(wallyUri)}`}
                              alt="Wally Wallet Nexa Payment QR"
                              width={124}
                              height={124}
                              className="h-[124px] w-[124px] shrink-0 rounded-[2px] bg-[#FAF9F5] p-1"
                            />
                            <div className="min-w-[150px] flex-1">
                              <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-[#30D598]">
                                WALLY / OTOPLO 0-CONF
                              </div>
                              <div className="mt-1 break-all font-mono text-[10px] leading-snug text-[#98958D]">
                                {wallyUri}
                              </div>
                              <a
                                href={wallyUri}
                                className="nr-term-btn-primary mt-2 inline-flex px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider"
                              >
                                OPEN IN WALLY ↗
                              </a>
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                  <input
                    id="nexa-txid-input"
                    type="text"
                    value={txid}
                    onChange={(e) => setTxid(e.target.value)}
                    placeholder="Paste 64-char Nexa txid or nr_sess_... session pass"
                    spellCheck={false}
                    autoComplete="off"
                    className="w-full px-3 py-2 font-mono text-xs text-[#EDEAE2] placeholder:text-[#6E6B64] focus:outline-none"
                    style={{ background: "#0B0B0D", border: "1px solid var(--nr-term-rule)" }}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      id="trigger-402-challenge-btn"
                      disabled={termLoading}
                      onClick={() => runTerminal("challenge")}
                      className="nr-term-btn-ghost px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-wider disabled:opacity-50"
                    >
                      1. Request 402
                    </button>
                    <button
                      type="button"
                      id="verify-nexa-txid-btn"
                      disabled={termLoading || !txid.trim()}
                      onClick={() => runTerminal("verify")}
                      className="nr-term-btn-primary px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-wider disabled:opacity-45"
                    >
                      2. Verify 0-Conf
                    </button>
                  </div>
                </div>
              </div>

              {/* Response Console */}
              <div className="nr-scroll max-h-[250px] flex-1 overflow-auto p-4 font-mono text-[11px] leading-relaxed">
                {termRes ? (
                  <>
                    {Object.keys(termRes.headers).length > 0 && (
                      <div
                        className="mb-3 border-b pb-2.5 text-[10.5px]"
                        style={{ borderColor: "var(--nr-term-rule)" }}
                      >
                        {Object.entries(termRes.headers).map(([k, v]) => (
                          <div key={k} className="break-all">
                            <span className="text-[#30D598]">{k}:</span>{" "}
                            <span className="text-[#F0B956]">{v}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    <pre className="whitespace-pre-wrap break-words text-[#EDEAE2]">
                      {renderHighlightedJson(termRes.body)}
                    </pre>
                  </>
                ) : (
                  <div className="py-6 text-[#8E8B84]">
                    <div>$ curl -i https://nexarail.com{endpoint}</div>
                    <div className="mt-2">
                      Click <span className="text-[#EDEAE2]">1. REQUEST 402</span> to
                      inspect live payment headers, or paste a broadcast Nexa txid to
                      settle in &lt;1s.
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Band 3: Numbered 5-Tab Architectural Workspace */}
          <section aria-label="NexaRail Clearing Workspace">
            <div
              role="tablist"
              className="nr-scroll grid grid-cols-2 border-b font-mono text-[10px] font-semibold uppercase tracking-wider sm:flex sm:overflow-x-auto sm:text-[11px]"
              style={{
                borderColor: "var(--nr-rule-strong)",
                background: "var(--nr-surface-alt)",
              }}
            >
              {(
                [
                  { id: "whales", label: "01 // Whales & Blocks" },
                  { id: "arbitrage", label: "02 // Arbitrage Desk" },
                  { id: "tools", label: "03 // Address & Reader" },
                  { id: "tokens", label: "04 // Tokens & Hooks" },
                  { id: "sdk", label: "05 // Agent SDK & MCP" },
                ] as const
              ).map((tab, idx) => {
                const isAct = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`tab-${tab.id}`}
                    aria-selected={isAct}
                    onClick={() => setActiveTab(tab.id)}
                    className={`truncate border-b border-r px-3 py-2.5 text-left transition-colors sm:shrink-0 sm:border-b-0 sm:px-4 sm:py-3 ${
                      idx === 4 ? "col-span-2 border-b-0 border-r-0 sm:col-span-1 sm:border-r" : ""
                    }`}
                    style={{
                      borderColor: "var(--nr-rule)",
                      background: isAct ? "var(--nr-surface)" : "transparent",
                      color: isAct ? "var(--nr-ink)" : "var(--nr-ink-2)",
                      boxShadow: isAct ? "inset 0 -3px 0 0 var(--nr-signal)" : "none",
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* TAB 01: Whales & Recent Blocks */}
            {activeTab === "whales" && (
              <div className="grid lg:grid-cols-12">
                <div
                  className="min-w-0 border-b p-4 sm:p-5 lg:col-span-7 lg:border-b-0 lg:border-r"
                  style={{ borderColor: "var(--nr-rule)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4">
                    <div>
                      <h2 className="font-display text-base font-bold tracking-tight">
                        Live On-Chain Whale Ledger
                      </h2>
                      <p className="text-xs" style={{ color: "var(--nr-ink-2)" }}>
                        Highest-value Nexa mainnet UTXO flows scanned across Rostrum blocks &amp; mempool.
                      </p>
                    </div>
                    <span
                      className="shrink-0 whitespace-nowrap px-2 py-0.5 font-mono text-[10px] font-semibold uppercase"
                      style={{
                        background: "var(--nr-pine-soft)",
                        color: "var(--nr-pine)",
                      }}
                    >
                      {snapshot.whales.some((w) => w.isLiveOnChain)
                        ? `LIVE · ${snapshot.blockStats.blocksSampled || 10} BLKS`
                        : "BENCHMARK"}
                    </span>
                  </div>

                  <div className="nr-scroll overflow-x-auto">
                    <table className="w-full min-w-[460px] border-collapse text-left text-xs">
                      <thead>
                        <tr
                          className="border-y font-mono text-[10px] uppercase tracking-wider"
                          style={{
                            borderColor: "var(--nr-rule)",
                            color: "var(--nr-ink-3)",
                          }}
                        >
                          <th className="py-2 pr-3 font-medium">Type / Route</th>
                          <th className="py-2 pr-3 font-medium">Volume</th>
                          <th className="py-2 pr-3 font-medium">USD Value</th>
                          <th className="py-2 text-right font-medium">Conf</th>
                        </tr>
                      </thead>
                      <tbody>
                        {snapshot.whales.map((w) => {
                          const kind = whaleKindLabel(w.direction);
                          const pct = Math.max(8, Math.round((w.amountNexa / maxWhale) * 100));
                          return (
                            <tr
                              key={w.txid}
                              className="border-b"
                              style={{ borderColor: "var(--nr-rule)" }}
                            >
                              <td className="py-3 pr-3">
                                <div className="flex items-center gap-2 font-mono text-[10.5px]">
                                  <span className="font-semibold" style={{ color: kind.tone }}>
                                    [{kind.text}]
                                  </span>
                                  <a
                                    href={`https://explorer.nexa.org/tx/${w.txid}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="hover:underline"
                                    style={{ color: "var(--nr-ink-2)" }}
                                  >
                                    {w.txid.slice(0, 10)}… ↗
                                  </a>
                                </div>
                                <div
                                  className="mt-1 font-mono text-[11px]"
                                  style={{ color: "var(--nr-ink-3)" }}
                                >
                                  {w.fromLabel} →{" "}
                                  <span style={{ color: "var(--nr-ink)" }}>{w.toLabel}</span>
                                </div>
                              </td>
                              <td className="py-3 pr-3 font-mono font-semibold tabular-nums">
                                <div>{formatCompactNexa(w.amountNexa)}</div>
                                <div
                                  className="mt-1.5 h-1.5 w-24"
                                  style={{ background: "var(--nr-surface-alt)" }}
                                >
                                  <div
                                    className="h-full"
                                    style={{
                                      width: `${pct}%`,
                                      background: "var(--nr-signal)",
                                    }}
                                  />
                                </div>
                              </td>
                              <td className="py-3 pr-3 font-mono tabular-nums">
                                <div>
                                  $
                                  {w.amountUsd.toLocaleString("en-US", {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}
                                </div>
                                <div
                                  className="text-[10.5px]"
                                  style={{ color: "var(--nr-ink-3)" }}
                                >
                                  {w.sizeBytes ? `${w.sizeBytes} B` : "on-chain"}
                                </div>
                              </td>
                              <td className="py-3 text-right font-mono tabular-nums">
                                <div
                                  style={{
                                    color:
                                      w.confirmations === 0
                                        ? "var(--nr-pine)"
                                        : "var(--nr-ink)",
                                  }}
                                >
                                  {w.confirmations === 0
                                    ? "0-conf"
                                    : w.confirmations === 1
                                      ? "1 conf"
                                      : `${w.confirmations} confs`}
                                </div>
                                <div
                                  className="text-[10.5px]"
                                  style={{ color: "var(--nr-ink-3)" }}
                                >
                                  {formatRelativeAge(w.timestampIso)}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Recent Blocks Tape */}
                <div className="min-w-0 p-4 sm:p-5 lg:col-span-5">
                  <div className="flex items-center justify-between pb-4">
                    <div>
                      <h2 className="font-display text-base font-bold tracking-tight">
                        Block Throughput &amp; Mempool Tape
                      </h2>
                      <p className="text-xs" style={{ color: "var(--nr-ink-2)" }}>
                        {snapshot.blockStats.txsInWindow} txs across last{" "}
                        {snapshot.blockStats.blocksSampled || 10} blocks · relay fee{" "}
                        {snapshot.mempool.relayFeeNexaPerKb} NEXA/KB
                      </p>
                    </div>
                  </div>

                  <div className="space-y-1.5 font-mono text-[11px]">
                    {snapshot.recentBlocks.slice(0, 9).map((b) => {
                      const pct = Math.max(6, Math.round((b.txCount / maxBlockTx) * 100));
                      return (
                        <div
                          key={b.height}
                          className="flex items-center gap-2 border px-2.5 py-2 sm:gap-3 sm:px-3"
                          style={{
                            borderColor: "var(--nr-rule)",
                            background: "var(--nr-canvas)",
                          }}
                        >
                          <a
                            href={`https://explorer.nexa.org/block/${b.hash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="shrink-0 font-semibold hover:underline"
                            style={{ color: "var(--nr-signal)" }}
                          >
                            #{b.height.toLocaleString()}
                          </a>
                          <div
                            className="h-1.5 min-w-[32px] flex-1"
                            style={{ background: "var(--nr-surface-alt)" }}
                          >
                            <div
                              className="h-full"
                              style={{
                                width: `${pct}%`,
                                background: "var(--nr-ink)",
                              }}
                            />
                          </div>
                          <span className="shrink-0 text-right font-semibold tabular-nums sm:w-12">
                            {b.txCount} tx
                          </span>
                          <span
                            className="shrink-0 text-right tabular-nums sm:w-14"
                            style={{ color: "var(--nr-ink-3)" }}
                          >
                            {b.sizeBytes} B
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 02: Multi-Exchange Arbitrage Desk */}
            {activeTab === "arbitrage" && (
              <div className="min-w-0 p-4 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-4 pb-5">
                  <div>
                    <h2 className="font-display text-lg font-bold tracking-tight">
                      Multi-Exchange NEXA/USDT Arbitrage Desk
                    </h2>
                    <p className="text-xs" style={{ color: "var(--nr-ink-2)" }}>
                      Direct L1 order-book quotes (MEXC, NonKYC, CoinPaprika) served via{" "}
                      <code className="font-mono font-semibold">GET /api/v1/arbitrage</code>
                    </p>
                  </div>
                  {arb?.bestBuy && arb?.bestSell && (
                    <div
                      className="flex flex-wrap gap-x-5 gap-y-1.5 border px-3 py-2 font-mono text-xs tabular-nums sm:px-4 sm:py-2.5"
                      style={{
                        borderColor: "var(--nr-rule-strong)",
                        background: "var(--nr-canvas)",
                      }}
                    >
                      <div>
                        <span style={{ color: "var(--nr-ink-3)" }}>BUY </span>
                        <strong style={{ color: "var(--nr-pine)" }}>
                          {arb.bestBuy.exchange} {formatUsdPrice(arb.bestBuy.ask)}
                        </strong>
                      </div>
                      <div>
                        <span style={{ color: "var(--nr-ink-3)" }}>SELL </span>
                        <strong style={{ color: "var(--nr-signal)" }}>
                          {arb.bestSell.exchange} {formatUsdPrice(arb.bestSell.bid)}
                        </strong>
                      </div>
                      <div>
                        <span style={{ color: "var(--nr-ink-3)" }}>GROSS </span>
                        <strong style={{ color: "var(--nr-pine)" }}>
                          +{arb.grossSpreadPct.toFixed(2)}% (+${arb.profitPer1000Usd.toFixed(2)}/$1k)
                        </strong>
                      </div>
                    </div>
                  )}
                </div>

                <div className="nr-scroll overflow-x-auto">
                  <table className="w-full min-w-[460px] border-collapse text-left text-xs">
                    <thead>
                      <tr
                        className="border-y font-mono text-[10px] uppercase tracking-wider"
                        style={{
                          borderColor: "var(--nr-rule-strong)",
                          color: "var(--nr-ink-3)",
                        }}
                      >
                        <th className="py-2.5 pr-4">Venue</th>
                        <th className="py-2.5 pr-4">Pair / Source</th>
                        <th className="py-2.5 pr-4">Best Bid</th>
                        <th className="py-2.5 pr-4">Best Ask</th>
                        <th className="py-2.5 pr-4">Book Spread</th>
                        <th className="py-2.5 text-right">24h Volume</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono tabular-nums">
                      {(arb?.venues ?? []).map((v) => (
                        <tr
                          key={`${v.exchange}-${v.pair}`}
                          className="border-b"
                          style={{ borderColor: "var(--nr-rule)" }}
                        >
                          <td className="py-3 pr-4 font-sans text-sm font-semibold">
                            {v.exchange}
                          </td>
                          <td className="py-3 pr-4" style={{ color: "var(--nr-ink-2)" }}>
                            {v.pair} · {v.source}
                          </td>
                          <td className="py-3 pr-4 font-semibold" style={{ color: "var(--nr-pine)" }}>
                            {formatUsdPrice(v.bid)}
                          </td>
                          <td className="py-3 pr-4 font-semibold" style={{ color: "var(--nr-signal)" }}>
                            {formatUsdPrice(v.ask)}
                          </td>
                          <td className="py-3 pr-4">{v.spreadPct.toFixed(3)}%</td>
                          <td className="py-3 text-right font-semibold">
                            {formatCompactUsd(v.volume24hUsd)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 03: Address Lookup & Web-to-Markdown Reader */}
            {activeTab === "tools" && (
              <div className="grid lg:grid-cols-2">
                {/* Address Lookup */}
                <div
                  className="min-w-0 border-b p-4 sm:p-6 lg:border-b-0 lg:border-r"
                  style={{ borderColor: "var(--nr-rule)" }}
                >
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em]" style={{ color: "var(--nr-signal)" }}>
                    GET /API/V1/ADDRESS/&#123;CASHADDR&#125;
                  </div>
                  <h2 className="mt-1 font-display text-base font-bold">
                    Rostrum Address, UTXO &amp; Token Lookup
                  </h2>
                  <p className="mt-1 text-xs" style={{ color: "var(--nr-ink-2)" }}>
                    Batches 4 Rostrum RPCs (`get_balance`, `listunspent`, `get_history`, `token.address.get_balance`).
                  </p>
                  <div className="mt-4 space-y-2.5">
                    <input
                      type="text"
                      value={addrInput}
                      onChange={(e) => setAddrInput(e.target.value)}
                      className="w-full border px-3 py-2 font-mono text-xs focus:outline-none"
                      style={{
                        borderColor: "var(--nr-rule-strong)",
                        background: "var(--nr-canvas)",
                      }}
                    />
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        value={addrTxid}
                        onChange={(e) => setAddrTxid(e.target.value)}
                        placeholder="Optional X-Payment-TxId (omit for 402 invoice)"
                        className="w-full flex-1 border px-3 py-2 font-mono text-xs focus:outline-none"
                        style={{
                          borderColor: "var(--nr-rule)",
                          background: "var(--nr-canvas)",
                        }}
                      />
                      <button
                        type="button"
                        disabled={addrLoading}
                        onClick={runAddressLookup}
                        className="nr-btn-primary px-4 py-2 font-mono text-xs font-semibold uppercase"
                      >
                        {addrLoading ? "..." : "LOOKUP"}
                      </button>
                    </div>
                    {addrRes && (
                      <pre className="nr-term nr-scroll max-h-60 overflow-auto whitespace-pre-wrap break-words border p-3 font-mono text-[11px]">
                        {`HTTP ${addrRes.status} (${addrRes.latencyMs}ms)\n`}
                        {JSON.stringify(addrRes.body, null, 2)}
                      </pre>
                    )}
                  </div>
                </div>

                {/* Web-to-Markdown Reader */}
                <div className="min-w-0 p-4 sm:p-6">
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em]" style={{ color: "var(--nr-pine)" }}>
                    GET /API/V1/EXTRACT?URL=HTTPS://...
                  </div>
                  <h2 className="mt-1 font-display text-base font-bold">
                    SSRF-Safe Web-to-Markdown AI Reader
                  </h2>
                  <p className="mt-1 text-xs" style={{ color: "var(--nr-ink-2)" }}>
                    Converts any public HTTPS webpage into clean LLM-ready Markdown, metadata, and outbound links.
                  </p>
                  <div className="mt-4 space-y-2.5">
                    <input
                      type="url"
                      value={extractUrl}
                      onChange={(e) => setExtractUrl(e.target.value)}
                      className="w-full border px-3 py-2 font-mono text-xs focus:outline-none"
                      style={{
                        borderColor: "var(--nr-rule-strong)",
                        background: "var(--nr-canvas)",
                      }}
                    />
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        value={extractTxid}
                        onChange={(e) => setExtractTxid(e.target.value)}
                        placeholder="Optional X-Payment-TxId (omit for 402 invoice)"
                        className="w-full flex-1 border px-3 py-2 font-mono text-xs focus:outline-none"
                        style={{
                          borderColor: "var(--nr-rule)",
                          background: "var(--nr-canvas)",
                        }}
                      />
                      <button
                        type="button"
                        disabled={extractLoading}
                        onClick={runWebExtract}
                        className="nr-btn-primary px-4 py-2 font-mono text-xs font-semibold uppercase"
                      >
                        {extractLoading ? "..." : "EXTRACT"}
                      </button>
                    </div>
                    {extractRes && (
                      <pre className="nr-term nr-scroll max-h-60 overflow-auto whitespace-pre-wrap break-words border p-3 font-mono text-[11px]">
                        {`HTTP ${extractRes.status} (${extractRes.latencyMs}ms)\n`}
                        {JSON.stringify(extractRes.body, null, 2)}
                      </pre>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 04: Native Token Scanner & Custom Whale Webhooks */}
            {activeTab === "tokens" && (
              <div className="grid lg:grid-cols-2">
                <div
                  className="min-w-0 border-b p-4 sm:p-6 lg:border-b-0 lg:border-r"
                  style={{ borderColor: "var(--nr-rule)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="font-display text-base font-bold">
                      Native OP_GROUP &amp; NFT Scanner
                    </h2>
                    <span className="shrink-0 whitespace-nowrap font-mono text-[11px] font-semibold" style={{ color: "var(--nr-pine)" }}>
                      {snapshot.tokens.activeTokenCount} ACTIVE
                    </span>
                  </div>
                  <p className="mt-1 text-xs" style={{ color: "var(--nr-ink-2)" }}>
                    Scanned {snapshot.tokens.scannedTxs} txs across {snapshot.tokens.scannedBlocks || 10} mainnet blocks via Rostrum.
                  </p>

                  <div className="mt-4 space-y-2">
                    {snapshot.tokens.items.length > 0 ? (
                      snapshot.tokens.items.slice(0, 6).map((tok, idx) => (
                        <div
                          key={`${tok.txid}-${idx}`}
                          className="flex items-center justify-between border px-3 py-2.5 font-mono text-xs"
                          style={{ borderColor: "var(--nr-rule)", background: "var(--nr-canvas)" }}
                        >
                          <div>
                            <strong>{tok.ticker}</strong> · {tok.name}
                          </div>
                          <div>{tok.quantity}</div>
                        </div>
                      ))
                    ) : (
                      <div
                        className="border p-4 font-mono text-xs leading-relaxed"
                        style={{
                          borderColor: "var(--nr-rule)",
                          background: "var(--nr-canvas)",
                          color: "var(--nr-ink-2)",
                        }}
                      >
                        No OP_GROUP token transfers in the latest {snapshot.tokens.scannedBlocks || 10} blocks ({snapshot.tokens.scannedTxs} transactions inspected). Live mints, NFTs, and group swaps surface automatically here and via <strong>GET /api/v1/tokens</strong>.
                      </div>
                    )}
                  </div>
                </div>

                {/* Dynamic USD Tiers & Whale Alert Webhook */}
                <div className="min-w-0 p-4 sm:p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="font-display text-base font-bold">
                      Dynamic USD Tiers &amp; Whale Webhooks
                    </h2>
                    <span className="shrink-0 whitespace-nowrap font-mono text-[11px] font-semibold" style={{ color: "var(--nr-signal)" }}>
                      {gateway.activeWebhooks} ACTIVE HOOKS
                    </span>
                  </div>

                  <div
                    className="mt-3 grid grid-cols-1 border font-mono text-xs tabular-nums sm:grid-cols-3"
                    style={{ borderColor: "var(--nr-rule)", background: "var(--nr-canvas)" }}
                  >
                    <div className="flex items-center justify-between border-b p-2.5 sm:block sm:border-b-0 sm:border-r" style={{ borderColor: "var(--nr-rule)" }}>
                      <div className="text-[10px]" style={{ color: "var(--nr-ink-3)" }}>Light · $0.0005</div>
                      <div className="font-semibold sm:mt-1">
                        {inv.dynamic_usd_preview_nexa.tier_pulse_001.toLocaleString()} NEXA
                      </div>
                    </div>
                    <div className="flex items-center justify-between border-b p-2.5 sm:block sm:border-b-0 sm:border-r" style={{ borderColor: "var(--nr-rule)" }}>
                      <div className="text-[10px]" style={{ color: "var(--nr-ink-3)" }}>Pro · $0.0015</div>
                      <div className="font-semibold sm:mt-1" style={{ color: "var(--nr-pine)" }}>
                        {inv.dynamic_usd_preview_nexa.tier_data_005.toLocaleString()} NEXA
                      </div>
                    </div>
                    <div className="flex items-center justify-between p-2.5 sm:block">
                      <div className="text-[10px]" style={{ color: "var(--nr-ink-3)" }}>List/Hook · $0.01</div>
                      <div className="font-semibold sm:mt-1" style={{ color: "var(--nr-signal)" }}>
                        {inv.dynamic_usd_preview_nexa.tier_webhook_025.toLocaleString()} NEXA
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 space-y-2.5">
                    <input
                      type="url"
                      value={hookUrl}
                      onChange={(e) => setHookUrl(e.target.value)}
                      className="w-full border px-3 py-2 font-mono text-xs focus:outline-none"
                      style={{ borderColor: "var(--nr-rule-strong)", background: "var(--nr-canvas)" }}
                    />
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="number"
                        value={hookMinNexa}
                        onChange={(e) => setHookMinNexa(e.target.value)}
                        className="w-full border px-3 py-2 font-mono text-xs focus:outline-none"
                        style={{ borderColor: "var(--nr-rule)", background: "var(--nr-canvas)" }}
                      />
                      <select
                        value={hookEvent}
                        onChange={(e) =>
                          setHookEvent(e.target.value as "all" | "whale_alert" | "token_activity")
                        }
                        className="w-full border px-3 py-2 font-mono text-xs focus:outline-none"
                        style={{ borderColor: "var(--nr-rule)", background: "var(--nr-canvas)" }}
                      >
                        <option value="all">Whales + Tokens</option>
                        <option value="whale_alert">Whales Only</option>
                        <option value="token_activity">Tokens Only</option>
                      </select>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        value={hookTxid}
                        onChange={(e) => setHookTxid(e.target.value)}
                        placeholder="X-Payment-TxId (64-char hex)"
                        className="w-full flex-1 border px-3 py-2 font-mono text-xs focus:outline-none"
                        style={{ borderColor: "var(--nr-rule)", background: "var(--nr-canvas)" }}
                      />
                      <button
                        type="button"
                        disabled={hookLoading}
                        onClick={submitWebhook}
                        className="nr-btn-primary px-4 py-2 font-mono text-xs font-semibold uppercase"
                      >
                        {hookLoading ? "..." : "SUBSCRIBE"}
                      </button>
                    </div>
                    {hookMsg && (
                      <div
                        className="border px-3 py-2 font-mono text-[11px]"
                        style={{
                          borderColor: "var(--nr-rule-strong)",
                          color:
                            hookMsg.tone === "ok"
                              ? "var(--nr-pine)"
                              : hookMsg.tone === "warn"
                                ? "var(--nr-amber)"
                                : "var(--nr-signal)",
                        }}
                      >
                        {hookMsg.text}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 05: Autonomous AI Agent SDK & 7-Tool MCP */}
            {activeTab === "sdk" && (
              <div className="p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
                  <div className="flex flex-wrap gap-1.5 font-mono text-xs">
                    {(Object.keys(sdkCode) as SdkTab[]).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setSdkTab(k);
                          setCopiedCode(false);
                        }}
                        className="border px-3 py-1.5 font-medium transition-colors"
                        style={
                          sdkTab === k
                            ? {
                                background: "var(--nr-ink)",
                                color: "var(--nr-canvas)",
                                borderColor: "var(--nr-ink)",
                              }
                            : {
                                background: "transparent",
                                color: "var(--nr-ink-2)",
                                borderColor: "var(--nr-rule)",
                              }
                        }
                      >
                        {sdkCode[k].label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(sdkCode[sdkTab].code).catch(() => {});
                      setCopiedCode(true);
                      setTimeout(() => setCopiedCode(false), 1600);
                    }}
                    className="nr-btn-outline px-3 py-1.5 font-mono text-xs uppercase"
                  >
                    {copiedCode ? "COPIED ✓" : "COPY SNIPPET"}
                  </button>
                </div>
                <pre className="nr-term nr-scroll overflow-x-auto border p-4 font-mono text-xs leading-relaxed">
                  <code>{sdkCode[sdkTab].code}</code>
                </pre>
              </div>
            )}
          </section>
        </div>

        {/* Architectural Colophon Footer */}
        <footer
          className="mt-4 flex flex-col gap-2 py-3 font-mono text-[11px] sm:flex-row sm:items-center sm:justify-between"
          style={{ color: "var(--nr-ink-3)" }}
        >
          <div>
            <strong style={{ color: "var(--nr-ink)" }}>NEXARAIL</strong> · nexarail.com ·
            Rostrum {snapshot.network.rostrumNode}
          </div>
          <div className="flex flex-wrap gap-4">
            <a href="/llms.txt" className="hover:underline">/llms.txt</a>
            <a href="/openapi.json" className="hover:underline">/openapi.json</a>
            <a href="/.well-known/ai-plugin.json" className="hover:underline">ai-plugin.json</a>
            <a href="/api/v1/webhooks" className="hover:underline">/api/v1/webhooks</a>
            <a href="/api/health" className="hover:underline">/api/health</a>
          </div>
        </footer>
      </main>
    </div>
  );
}
