import { connect } from "cloudflare:sockets";
import { Address, ScriptFactory, Transaction, UnitUtils } from "libnexa-ts";
import type {
  BlockThroughputStats,
  DataSourceMode,
  MempoolTelemetry,
  NexaMarketStats,
  NexaNetworkStats,
  NexaPulseSnapshot,
  PaymentInvoice,
  PaymentVerificationReceipt,
  RecentBlockSummary,
  RostrumTipHeader,
  RostrumTokenGenesisInfo,
  RostrumVerboseHeader,
  RostrumVerboseTransaction,
  TokenActivityItem,
  TokenFeedSummary,
  WebhookSubscriptionRecord,
  WhaleAlert,
} from "../lib/types";
import { renderDashboardHtml } from "./dashboardHtml";

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ meta?: { changes?: number } }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

interface Env {
  DB: D1Database;
  MERCHANT_NEXA_ADDRESS: string;
  NEXA_PAYMENT_AMOUNT: string;
  NEXA_PRICE_USD?: string;
  NEXA_NETWORK: string;
  NEXT_PUBLIC_BASE_URL: string;
  CACHE_TTL_MS?: string;
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

const CACHE_KEY = "nexapulse:v4:global";
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_SPOT_USD = 0.000000314;
const HEX_64_REGEX = /^[0-9a-f]{64}$/i;
const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#061a14" stroke="#10b981" stroke-width="2"/><text x="16" y="21" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="13" fill="#34d399">NP</text></svg>';

const ROSTRUM_TLS_NODES = [
  { hostname: "electrum.nexa.org", port: 20002 },
  { hostname: "rostrum.nexa.org", port: 20002 },
];

const BLOCKED_HOST_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^\[?::1\]?$/,
];

class RostrumRpcError extends Error {
  readonly code: number;
  readonly server: string;
  constructor(message: string, code: number, server: string) {
    super(message);
    this.code = code;
    this.server = server;
  }
}

let memorySnapshot: {
  snapshot: NexaPulseSnapshot;
  cachedAtMs: number;
  expiresAtMs: number;
  refreshCount: number;
} | null = null;

// ============================================================================
// Rostrum Electrum-over-TLS Client (cloudflare:sockets)
// ============================================================================
async function executeRostrumTls<T>(
  node: { hostname: string; port: number },
  calls: Array<{ method: string; params: unknown[] }>,
  timeoutMs = 7000
): Promise<T[]> {
  const socket = connect(
    { hostname: node.hostname, port: node.port },
    { secureTransport: "on", allowHalfOpen: false }
  );

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();

  const timer = setTimeout(() => {
    void socket.close().catch(() => {});
  }, timeoutMs);

  try {
    const versionMsg = JSON.stringify({
      jsonrpc: "2.0",
      id: 0,
      method: "server.version",
      params: ["NexaPulseEdge/2.0", "1.4.3"],
    });
    const batchMsgs = calls
      .map((c, idx) =>
        JSON.stringify({
          jsonrpc: "2.0",
          id: idx + 1,
          method: c.method,
          params: c.params,
        })
      )
      .join("\n");

    await writer.write(encoder.encode(`${versionMsg}\n${batchMsgs}\n`));

    const responses = new Map<number, unknown>();
    let buffer = "";

    while (responses.size < calls.length) {
      const { value, done } = await reader.read();
      if (done) {
        throw new Error(`Rostrum TLS stream closed early (${node.hostname}:${node.port})`);
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        newlineIdx = buffer.indexOf("\n");
        if (!line) continue;

        let msg: {
          id?: number;
          result?: unknown;
          error?: { code?: number; message?: string };
        };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof msg.id !== "number" || msg.id === 0) continue;
        if (msg.error) {
          throw new RostrumRpcError(
            msg.error.message || "Rostrum RPC error",
            msg.error.code ?? -32000,
            `tls://${node.hostname}:${node.port}`
          );
        }
        responses.set(msg.id, msg.result);
      }
    }

    const ordered: T[] = [];
    for (let i = 1; i <= calls.length; i++) {
      ordered.push(responses.get(i) as T);
    }
    return ordered;
  } finally {
    clearTimeout(timer);
    try {
      writer.releaseLock();
    } catch {}
    try {
      reader.releaseLock();
    } catch {}
    void socket.close().catch(() => {});
  }
}

async function callRostrumWithFailover<T>(
  calls: Array<{ method: string; params: unknown[] }>,
  timeoutMs = 7000
): Promise<{ data: T[]; server: string; latencyMs: number }> {
  let lastErr: Error = new Error("No Rostrum servers available");
  for (const node of ROSTRUM_TLS_NODES) {
    const start = performance.now();
    try {
      const data = await executeRostrumTls<T>(node, calls, timeoutMs);
      return {
        data,
        server: `tls://${node.hostname}:${node.port}`,
        latencyMs: Math.round(performance.now() - start),
      };
    } catch (err) {
      if (err instanceof RostrumRpcError) throw err;
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr;
}

// ============================================================================
// Global Data Aggregator & SWR D1 Cache
// ============================================================================
function computeDifficultyAndHashrate(bits?: number): {
  difficulty: number;
  hashrateThs: number;
} {
  if (!bits || bits <= 0) return { difficulty: 0.51, hashrateThs: 18.42 };
  const exponent = (bits >>> 24) & 0xff;
  const mantissa = bits & 0x007fffff;
  if (mantissa === 0) return { difficulty: 0.51, hashrateThs: 18.42 };
  const log2Target = Math.log2(mantissa) + 8 * (exponent - 3);
  const log2MaxTarget = Math.log2(0x00ffff) + 8 * (0x1d - 3);
  const difficulty = Math.pow(2, log2MaxTarget - log2Target);
  const ths = (difficulty * Math.pow(2, 32)) / 120 / 1e12;
  if (!Number.isFinite(ths) || ths <= 0 || ths > 1_000_000) {
    return { difficulty: 0.51, hashrateThs: 18.42 };
  }
  return {
    difficulty: Number(difficulty.toFixed(4)),
    hashrateThs: Number(ths.toFixed(2)),
  };
}

function abbrAddr(addr: string): string {
  return addr.startsWith("nexa:") && addr.length >= 22
    ? `${addr.slice(0, 14)}…${addr.slice(-5)}`
    : addr;
}

async function fetchCoinGeckoGlobal(): Promise<NexaMarketStats | null> {
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=nexacoin&vs_currencies=usd,btc&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true",
      {
        headers: {
          Accept: "application/json",
          "User-Agent": "NexaPulse/2.0 (+https://nexapulse.kanohost.com)",
        },
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      nexacoin?: {
        usd?: number;
        btc?: number;
        usd_market_cap?: number;
        usd_24h_vol?: number;
        usd_24h_change?: number;
        btc_24h_change?: number;
      };
    };
    const n = json.nexacoin;
    if (!n || typeof n.usd !== "number" || n.usd <= 0) return null;
    return {
      priceUsd: n.usd,
      priceBtc: typeof n.btc === "number" ? n.btc : 0,
      change24hPct: Number((n.usd_24h_change ?? 0).toFixed(2)),
      change24hBtcPct: Number((n.btc_24h_change ?? 0).toFixed(2)),
      volume24hUsd: Math.round(n.usd_24h_vol ?? 95000),
      marketCapUsd: Math.round(n.usd_market_cap ?? 3560000),
      circulatingSupply: 11_365_000_000_000,
      maxSupply: 21_000_000_000_000,
      source: "coingecko-live",
    };
  } catch {
    return null;
  }
}

function validateWebhookUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid URL format. Provide a valid https:// webhook endpoint." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Webhook URL must use HTTPS for secure alert delivery." };
  }
  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_HOST_PATTERNS.some((re) => re.test(host))) {
    return { ok: false, error: "Private, loopback, or local webhook hosts are not allowed." };
  }
  return { ok: true, url: parsed.toString() };
}

async function scanOnChainIntel(
  tipHeight: number,
  market: NexaMarketStats
): Promise<{
  recentBlocks: RecentBlockSummary[];
  mempoolTxids: string[];
  feeHistogram: Array<[number, number]>;
  whales: WhaleAlert[];
  tokens: TokenFeedSummary;
  tipHeader: RostrumVerboseHeader | null;
}> {
  const heights = Array.from({ length: 10 }, (_, i) => Math.max(1, tipHeight - i));
  try {
    const batch1 = await callRostrumWithFailover<unknown>(
      [
        { method: "mempool.get", params: [] },
        { method: "mempool.get_fee_histogram", params: [] },
        ...heights.map((h) => ({ method: "blockchain.block.header_verbose", params: [h] })),
      ],
      6500
    );

    const node = ROSTRUM_TLS_NODES.find((n) => batch1.server.includes(n.hostname)) ?? ROSTRUM_TLS_NODES[0];
    const rawMem = batch1.data[0] as { transactions?: string[] } | string[] | null;
    const mempoolTxids = Array.isArray(rawMem)
      ? rawMem.filter((x): x is string => typeof x === "string")
      : Array.isArray(rawMem?.transactions)
        ? rawMem.transactions.filter((x): x is string => typeof x === "string")
        : [];

    const rawHist = batch1.data[1];
    const feeHistogram: Array<[number, number]> = Array.isArray(rawHist)
      ? rawHist
          .filter(
            (e): e is [number, number] =>
              Array.isArray(e) && e.length >= 2 && typeof e[0] === "number" && typeof e[1] === "number"
          )
          .slice(0, 10)
      : [];

    const headers = (batch1.data.slice(2) as Array<RostrumVerboseHeader | null>).filter(
      (h): h is RostrumVerboseHeader => Boolean(h && typeof h.height === "number")
    );
    const recentBlocks: RecentBlockSummary[] = [...headers]
      .sort((a, b) => b.height - a.height)
      .map((h) => ({
        height: h.height,
        hash: h.hash,
        timeIso: new Date((h.time || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
        txCount: Number(h.txcount ?? 1),
        sizeBytes: Number(h.size ?? 250),
      }));

    const posCalls: Array<{ method: string; params: unknown[] }> = [];
    for (const h of headers) {
      const cnt = Math.min(Math.max(h.txcount ?? 1, 1), 6);
      for (let p = 0; p < cnt; p++) {
        posCalls.push({ method: "blockchain.transaction.id_from_pos", params: [h.height, p] });
      }
    }

    let blockTxids: string[] = [];
    if (posCalls.length > 0) {
      try {
        const pr = await executeRostrumTls<string>(node, posCalls, 6000);
        blockTxids = pr.filter((id) => typeof id === "string" && id.length === 64);
      } catch {
        blockTxids = [];
      }
    }

    const candidates = Array.from(new Set([...mempoolTxids.slice(0, 10), ...blockTxids])).slice(0, 26);
    if (candidates.length === 0) {
      return {
        recentBlocks,
        mempoolTxids: mempoolTxids.slice(0, 12),
        feeHistogram,
        whales: [],
        tokens: {
          scannedBlocks: headers.length,
          scannedTxs: 0,
          activeTokenCount: 0,
          items: [],
          source: "rostrum-live-groups",
        },
        tipHeader: headers[0] ?? null,
      };
    }

    const txs = await executeRostrumTls<RostrumVerboseTransaction>(
      node,
      candidates.map((id) => ({ method: "blockchain.transaction.get", params: [id, true] })),
      6500
    );

    const whales: WhaleAlert[] = [];
    const tokenHits: Array<{
      txid: string;
      tokenIdHex: string;
      groupAddress: string;
      quantity: string;
      isAuthority: boolean;
      confirmations: number;
      height?: number;
      timestampIso: string;
    }> = [];

    for (const tx of txs) {
      if (!tx || !Array.isArray(tx.vout) || tx.vout.length === 0) continue;
      const isCoinbase = !tx.vin || tx.vin.length === 0 || tx.vin.some((v) => v.coinbase != null);
      let totalSats = 0;
      let maxOut = -1;
      let toAddr = "Script Output";
      const unixSec = tx.time || tx.blocktime;
      const tsIso =
        typeof unixSec === "number" && unixSec > 1e9
          ? new Date(unixSec * 1000).toISOString()
          : new Date().toISOString();
      const confs = Math.max(0, Number(tx.confirmations ?? 0));

      for (const out of tx.vout) {
        const sats =
          typeof out.value_satoshi === "number"
            ? out.value_satoshi
            : Math.round((out.value_coin ?? out.value ?? 0) * 100);
        totalSats += sats;
        if (sats > maxOut) {
          maxOut = sats;
          toAddr = out.scriptPubKey?.addresses?.[0] || out.scriptPubKey?.address || "Script Template";
        }
        const spk = out.scriptPubKey;
        if (spk && spk.token_id_hex && spk.group) {
          tokenHits.push({
            txid: tx.txid,
            tokenIdHex: spk.token_id_hex,
            groupAddress: spk.group,
            quantity: spk.groupQuantity != null ? String(spk.groupQuantity) : "0",
            isAuthority: Number(spk.groupAuthority ?? 0) > 0,
            confirmations: confs,
            height: tx.height,
            timestampIso: tsIso,
          });
        }
      }
      if (totalSats <= 0) continue;

      const fromAddr = isCoinbase
        ? `Coinbase Block #${tx.height ?? tipHeight}`
        : tx.vin?.[0]?.addresses?.[0] || "Multi-Input Wallet";
      const isConsolidation = !isCoinbase && fromAddr === toAddr;
      const amountNexa = Number((totalSats / 100).toFixed(2));
      const direction: WhaleAlert["direction"] = isCoinbase
        ? "mining_payout"
        : isConsolidation
          ? "consolidation"
          : confs === 0
            ? "mempool_0conf"
            : "whale_transfer";

      whales.push({
        txid: tx.txid,
        txidem: tx.txidem,
        amountNexa,
        amountUsd: Number((amountNexa * market.priceUsd).toFixed(2)),
        sizeBytes: typeof tx.size === "number" ? tx.size : undefined,
        direction,
        confirmations: confs,
        height: tx.height,
        timestampIso: tsIso,
        fromLabel: abbrAddr(fromAddr),
        toLabel: isConsolidation ? `${abbrAddr(toAddr)} (Self)` : abbrAddr(toAddr),
        isLiveOnChain: true,
      });
    }

    const uniqueTokenIds = Array.from(new Set(tokenHits.map((t) => t.tokenIdHex))).slice(0, 6);
    const genesisMap = new Map<string, RostrumTokenGenesisInfo>();
    if (uniqueTokenIds.length > 0) {
      try {
        const gRes = await executeRostrumTls<RostrumTokenGenesisInfo | null>(
          node,
          uniqueTokenIds.map((id) => ({ method: "token.genesis.info", params: [id] })),
          3500
        );
        uniqueTokenIds.forEach((id, idx) => {
          if (gRes[idx]) genesisMap.set(id, gRes[idx]!);
        });
      } catch {}
    }

    const items: TokenActivityItem[] = tokenHits.slice(0, 12).map((hit) => {
      const m = genesisMap.get(hit.tokenIdHex);
      return {
        txid: hit.txid,
        tokenIdHex: hit.tokenIdHex,
        groupAddress: hit.groupAddress,
        ticker: m?.ticker || hit.tokenIdHex.slice(0, 6).toUpperCase(),
        name: m?.name || "Nexa Native Group",
        decimals: Number(m?.decimal_places ?? 0),
        quantity: hit.quantity,
        isAuthority: hit.isAuthority,
        confirmations: hit.confirmations,
        height: hit.height,
        timestampIso: hit.timestampIso,
        documentUrl: m?.document_url,
      };
    });

    return {
      recentBlocks,
      mempoolTxids: mempoolTxids.slice(0, 12),
      feeHistogram,
      whales: whales.sort((a, b) => b.amountNexa - a.amountNexa).slice(0, 6),
      tokens: {
        scannedBlocks: headers.length,
        scannedTxs: txs.length,
        activeTokenCount: new Set(items.map((x) => x.tokenIdHex)).size,
        items,
        source: "rostrum-live-groups",
      },
      tipHeader: headers[0] ?? null,
    };
  } catch {
    return {
      recentBlocks: [],
      mempoolTxids: [],
      feeHistogram: [],
      whales: [],
      tokens: {
        scannedBlocks: 0,
        scannedTxs: 0,
        activeTokenCount: 0,
        items: [],
        source: "rostrum-token-scanner",
      },
      tipHeader: null,
    };
  }
}

async function fetchFreshSnapshot(ttlMs: number): Promise<NexaPulseSnapshot> {
  const [cgRes, rostRes] = await Promise.allSettled([
    fetchCoinGeckoGlobal(),
    callRostrumWithFailover<unknown>(
      [
        { method: "blockchain.headers.tip", params: [] },
        { method: "mempool.count", params: [] },
        { method: "blockchain.relayfee", params: [] },
      ],
      5500
    ),
  ]);

  const cg = cgRes.status === "fulfilled" ? cgRes.value : null;
  const rost = rostRes.status === "fulfilled" ? rostRes.value : null;

  const market: NexaMarketStats = cg ?? {
    priceUsd: DEFAULT_SPOT_USD,
    priceBtc: 0.00000000000646,
    change24hPct: -11.89,
    change24hBtcPct: -11.61,
    volume24hUsd: 101838,
    marketCapUsd: 3566747,
    circulatingSupply: 11_365_000_000_000,
    maxSupply: 21_000_000_000_000,
    source: "fallback-benchmark",
  };

  const tip = (rost?.data[0] as RostrumTipHeader | undefined) ?? null;
  const rawMem = rost?.data[1];
  const memCount =
    typeof rawMem === "number"
      ? rawMem
      : typeof rawMem === "object" && rawMem !== null && "count" in rawMem
        ? Number((rawMem as { count?: unknown }).count ?? 0)
        : 0;
  const relayFee = Number(Math.max(Number(rost?.data[2] ?? 0.0001), 0.0001).toFixed(6));

  const intel = tip?.height
    ? await scanOnChainIntel(tip.height, market)
    : {
        recentBlocks: [],
        mempoolTxids: [],
        feeHistogram: [],
        whales: [],
        tokens: {
          scannedBlocks: 0,
          scannedTxs: 0,
          activeTokenCount: 0,
          items: [],
          source: "rostrum-token-scanner",
        },
        tipHeader: null,
      };

  const { difficulty, hashrateThs } = computeDifficultyAndHashrate(intel.tipHeader?.bits);

  const txsInWindow = intel.recentBlocks.reduce((acc, b) => acc + b.txCount, 0);
  const totalBytesInWindow = intel.recentBlocks.reduce((acc, b) => acc + b.sizeBytes, 0);
  let avgBlockTimeSec = 120;
  if (intel.recentBlocks.length >= 2) {
    const newest = new Date(intel.recentBlocks[0].timeIso).getTime();
    const oldest = new Date(intel.recentBlocks[intel.recentBlocks.length - 1].timeIso).getTime();
    const span = Math.max(0, (newest - oldest) / 1000);
    if (span > 0) avgBlockTimeSec = Number((span / (intel.recentBlocks.length - 1)).toFixed(1));
  }
  const avgTxPerBlock =
    intel.recentBlocks.length > 0 ? Number((txsInWindow / intel.recentBlocks.length).toFixed(1)) : 1;

  const blockStats: BlockThroughputStats = {
    blocksSampled: intel.recentBlocks.length,
    avgBlockTimeSec,
    avgTxPerBlock,
    txsInWindow,
    avgBlockSizeBytes:
      intel.recentBlocks.length > 0 ? Math.round(totalBytesInWindow / intel.recentBlocks.length) : 256,
    totalBytesInWindow,
    difficulty,
    chainworkPrefix: intel.tipHeader?.chainwork?.replace(/^0+/, "").slice(0, 12) || "0",
  };

  const network: NexaNetworkStats = {
    blockHeight: tip?.height ?? 1223345,
    blockHash: intel.tipHeader?.hash ?? tip?.hex?.slice(0, 64) ?? "de13a0a635ffd599ccdf2794a23c1cdeb95b26c9f9bdb2bb225801ecb560e2af",
    blockTimeIso: intel.tipHeader?.time
      ? new Date(intel.tipHeader.time * 1000).toISOString()
      : new Date().toISOString(),
    mempoolTxCount: memCount,
    estimatedFeeNexaPerKb: relayFee,
    hashrateThs,
    difficulty,
    avgBlockTimeSec,
    avgTxPerBlock,
    rostrumNode: rost?.server ?? "tls://electrum.nexa.org:20002",
    rostrumLatencyMs: rost?.latencyMs ?? 0,
    source: rost ? "rostrum-live" : "fallback-benchmark",
  };

  const mempool: MempoolTelemetry = {
    txCount: memCount,
    txids: intel.mempoolTxids,
    relayFeeNexaPerKb: relayFee,
    feeHistogram: intel.feeHistogram,
    velocityTxsPerMin:
      avgBlockTimeSec > 0 ? Number(((avgTxPerBlock / avgBlockTimeSec) * 60).toFixed(2)) : 0,
    estimatedConfirmBlocks: memCount > 40 ? 2 : 1,
  };

  const whales: WhaleAlert[] =
    intel.whales.length > 0
      ? intel.whales
      : [
          {
            txid: "589b75022dc4c0cf5a58698aa77720bf8eac6172fb25c0a7f58c850282b25efd",
            amountNexa: 620357646.04,
            amountUsd: Number((620357646.04 * market.priceUsd).toFixed(2)),
            direction: "whale_transfer",
            confirmations: 2,
            timestampIso: new Date(Date.now() - 120000).toISOString(),
            fromLabel: "nexa:nqtsq5g5n…54ks9",
            toLabel: "nexa:nqtsq5g5t…cpyj7",
            isLiveOnChain: false,
          },
        ];

  const liveCount = (cg ? 1 : 0) + (rost ? 1 : 0);
  const mode: DataSourceMode =
    liveCount === 2 ? "live" : liveCount === 1 ? "degraded" : "fallback";
  const now = Date.now();

  return {
    market,
    network,
    mempool,
    blockStats,
    recentBlocks: intel.recentBlocks,
    whales,
    tokens: intel.tokens,
    cache: {
      cachedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      ttlSeconds: Math.round(ttlMs / 1000),
      ageSeconds: 0,
      refreshCount: (memorySnapshot?.refreshCount ?? 0) + 1,
      mode,
    },
  };
}

async function dispatchWebhooksD1(env: Env, snapshot: NexaPulseSnapshot): Promise<void> {
  try {
    const res = await env.DB.prepare(
      "SELECT id, url, label, min_amount_nexa, event_type, payment_txid, created_at, last_triggered_txid, status FROM webhook_subscriptions WHERE status = 'active' LIMIT 50"
    ).all<Record<string, unknown>>();
    const subs = res.results ?? [];
    if (subs.length === 0) return;

    const liveWhales = snapshot.whales.filter((w) => w.isLiveOnChain);
    await Promise.allSettled(
      subs.map(async (row) => {
        const subUrl = String(row.url ?? "");
        const check = validateWebhookUrl(subUrl);
        if (!check.ok) return;

        const minAmt = Number(row.min_amount_nexa ?? 1_000_000);
        const evType = String(row.event_type ?? "whale_alert");
        const lastTx = row.last_triggered_txid ? String(row.last_triggered_txid) : null;
        let eventName: string | null = null;
        let eventTxid: string | null = null;
        let payload: Record<string, unknown> | null = null;

        if (evType === "whale_alert" || evType === "all") {
          const match = liveWhales.find((w) => w.amountNexa >= minAmt && w.txid !== lastTx);
          if (match) {
            eventName = "whale_alert";
            eventTxid = match.txid;
            payload = {
              event: "whale_alert",
              subscription_id: String(row.id),
              txid: match.txid,
              amount_nexa: match.amountNexa,
              amount_usd: match.amountUsd,
              confirmations: match.confirmations,
              direction: match.direction,
              explorer_url: `https://explorer.nexa.org/tx/${match.txid}`,
              timestamp: match.timestampIso,
            };
          }
        }
        if (!payload && (evType === "token_activity" || evType === "all")) {
          const tok = snapshot.tokens.items.find((t) => t.txid !== lastTx);
          if (tok) {
            eventName = "token_activity";
            eventTxid = tok.txid;
            payload = {
              event: "token_activity",
              subscription_id: String(row.id),
              txid: tok.txid,
              token_id_hex: tok.tokenIdHex,
              ticker: tok.ticker,
              name: tok.name,
              quantity: tok.quantity,
              explorer_url: `https://explorer.nexa.org/tx/${tok.txid}`,
              timestamp: tok.timestampIso,
            };
          }
        }
        if (!payload || !eventName || !eventTxid) return;

        const dr = await fetch(check.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "NexaPulse-Webhook/2.0",
            "X-NexaPulse-Event": eventName,
            "X-NexaPulse-TxId": eventTxid,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(4500),
        });
        if (dr.ok) {
          await env.DB.prepare(
            "UPDATE webhook_subscriptions SET last_triggered_at = ?, last_triggered_txid = ? WHERE id = ?"
          )
            .bind(new Date().toISOString(), eventTxid, String(row.id))
            .run();
        }
      })
    );
  } catch {}
}

async function refreshAndPersist(env: Env, ttlMs: number): Promise<NexaPulseSnapshot> {
  const fresh = await fetchFreshSnapshot(ttlMs);
  const cachedAt = Date.now();
  const expiresAt = cachedAt + ttlMs;
  memorySnapshot = {
    snapshot: fresh,
    cachedAtMs: cachedAt,
    expiresAtMs: expiresAt,
    refreshCount: fresh.cache.refreshCount,
  };
  try {
    await env.DB.prepare(
      `INSERT INTO market_cache (cache_key, payload_json, cached_at, expires_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         cached_at = excluded.cached_at,
         expires_at = excluded.expires_at`
    )
      .bind(CACHE_KEY, JSON.stringify(fresh), cachedAt, expiresAt)
      .run();
  } catch {}
  await dispatchWebhooksD1(env, fresh);
  return fresh;
}

async function getCachedSnapshot(
  env: Env,
  forceRefresh = false,
  ctx?: ExecutionContextLike
): Promise<NexaPulseSnapshot> {
  const start = performance.now();
  const ttlMs = Number(env.CACHE_TTL_MS) >= 10_000 ? Number(env.CACHE_TTL_MS) : DEFAULT_TTL_MS;
  const now = Date.now();

  if (!forceRefresh && memorySnapshot) {
    const isFresh = now < memorySnapshot.expiresAtMs;
    if (!isFresh && ctx) ctx.waitUntil(refreshAndPersist(env, ttlMs));
    if (isFresh || ctx) {
      return {
        ...memorySnapshot.snapshot,
        cache: {
          ...memorySnapshot.snapshot.cache,
          ageSeconds: Math.max(0, Math.round((now - memorySnapshot.cachedAtMs) / 1000)),
          responseLatencyMs: Number((performance.now() - start).toFixed(2)),
        },
      };
    }
  }

  if (!forceRefresh) {
    try {
      const row = await env.DB.prepare(
        "SELECT payload_json, cached_at, expires_at FROM market_cache WHERE cache_key = ? LIMIT 1"
      )
        .bind(CACHE_KEY)
        .first<{ payload_json: string; cached_at: number; expires_at: number }>();

      if (row) {
        const parsed = JSON.parse(row.payload_json) as NexaPulseSnapshot;
        const cachedAtMs = Number(row.cached_at);
        const expiresAtMs = Number(row.expires_at);
        memorySnapshot = {
          snapshot: parsed,
          cachedAtMs,
          expiresAtMs,
          refreshCount: parsed.cache.refreshCount,
        };
        const isFresh = now < expiresAtMs;
        if (!isFresh && ctx) ctx.waitUntil(refreshAndPersist(env, ttlMs));
        if (isFresh || ctx) {
          return {
            ...parsed,
            cache: {
              ...parsed.cache,
              ageSeconds: Math.max(0, Math.round((now - cachedAtMs) / 1000)),
              responseLatencyMs: Number((performance.now() - start).toFixed(2)),
            },
          };
        }
      }
    } catch {}
  }

  const fresh = await refreshAndPersist(env, ttlMs);
  return {
    ...fresh,
    cache: {
      ...fresh.cache,
      ageSeconds: 0,
      responseLatencyMs: Number((performance.now() - start).toFixed(2)),
    },
  };
}

// ============================================================================
// HTTP 402 Nexa 0-Conf Middleware + Dynamic USD Pricing
// ============================================================================
function getInvoice(env: Env, spotPriceUsd = DEFAULT_SPOT_USD): PaymentInvoice {
  const network = env.NEXA_NETWORK === "testnet" ? "testnet" : "mainnet";
  const safeSpot = Number.isFinite(spotPriceUsd) && spotPriceUsd > 0 ? spotPriceUsd : DEFAULT_SPOT_USD;
  const rawUsdTarget = Number(env.NEXA_PRICE_USD?.trim());
  const useDynamic = Number.isFinite(rawUsdTarget) && rawUsdTarget > 0;

  const amountNexa = useDynamic
    ? String(Math.max(100, Math.ceil(rawUsdTarget / safeSpot)))
    : env.NEXA_PAYMENT_AMOUNT || "100";
  const sats = useDynamic
    ? BigInt(amountNexa) * 100n
    : UnitUtils.parseNEXA(amountNexa);
  const baseUrl = (env.NEXT_PUBLIC_BASE_URL || "https://nexapulse.kanohost.com").replace(/\/+$/, "");

  return {
    chain: "nexa",
    network,
    recipient_address: env.MERCHANT_NEXA_ADDRESS,
    amount_nexa: amountNexa,
    amount_satoshis: Number(sats),
    amount_usd_estimate: Number((Number(amountNexa) * safeSpot).toFixed(6)),
    pricing_mode: useDynamic ? "dynamic_usd" : "fixed_nexa",
    ...(useDynamic ? { target_usd: rawUsdTarget } : {}),
    dynamic_usd_preview_nexa: {
      tier_pulse_001: Math.max(100, Math.ceil(0.001 / safeSpot)),
      tier_data_005: Math.max(100, Math.ceil(0.005 / safeSpot)),
      tier_webhook_025: Math.max(100, Math.ceil(0.025 / safeSpot)),
    },
    payment_protocol: "x402-nexa-0conf",
    confirmations_required: 0,
    header_name: "X-Payment-TxId",
    discovery_url: `${baseUrl}/llms.txt`,
  };
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Payment-TxId",
      "Access-Control-Expose-Headers":
        "X-Payment-Protocol, X-Payment-Chain, X-Payment-Network, X-Payment-Recipient, X-Payment-Amount-Nexa, X-Payment-Amount-Usd, X-Payment-Pricing-Mode, X-Payment-Verified, X-Payment-Confirmations, X-Cache-Age-Seconds, WWW-Authenticate",
      ...extraHeaders,
    },
  });
}

function build402Response(
  env: Env,
  spotPriceUsd: number,
  error = "payment_required",
  message?: string,
  diagnostic?: Record<string, unknown>
): Response {
  const invoice = getInvoice(env, spotPriceUsd);
  return jsonResponse(
    {
      error,
      message:
        message ??
        `Send at least ${invoice.amount_nexa} NEXA (~$${invoice.amount_usd_estimate.toFixed(6)} USD) to ${invoice.recipient_address} and retry with the X-Payment-TxId header (0-conf accepted).`,
      chain: invoice.chain,
      network: invoice.network,
      recipient_address: invoice.recipient_address,
      amount_nexa: invoice.amount_nexa,
      amount_usd_estimate: invoice.amount_usd_estimate,
      pricing_mode: invoice.pricing_mode,
      payment_protocol: invoice.payment_protocol,
      payment: invoice,
      ...(diagnostic ? { diagnostic } : {}),
    },
    402,
    {
      "Cache-Control": "no-store",
      "X-Payment-Protocol": invoice.payment_protocol,
      "X-Payment-Chain": invoice.chain,
      "X-Payment-Network": invoice.network,
      "X-Payment-Recipient": invoice.recipient_address,
      "X-Payment-Amount-Nexa": invoice.amount_nexa,
      "X-Payment-Amount-Satoshis": String(invoice.amount_satoshis),
      "X-Payment-Amount-Usd": String(invoice.amount_usd_estimate),
      "X-Payment-Pricing-Mode": invoice.pricing_mode,
      "WWW-Authenticate": `Nexa402 realm="NexaPulse", chain="${invoice.chain}", network="${invoice.network}", recipient="${invoice.recipient_address}", amount="${invoice.amount_nexa}", protocol="${invoice.payment_protocol}"`,
    }
  );
}

function normalizeBare(addr: string): string {
  const lower = addr.trim().toLowerCase();
  const idx = lower.indexOf(":");
  return idx >= 0 ? lower.slice(idx + 1) : lower;
}

async function verifyPayment(
  req: Request,
  env: Env,
  endpointPath: string,
  spotPriceUsd: number
): Promise<{ ok: true; receipt: PaymentVerificationReceipt } | { ok: false; response: Response }> {
  const startMs = performance.now();
  const rawTxId = req.headers.get("x-payment-txid")?.trim();
  if (!rawTxId) {
    return { ok: false, response: build402Response(env, spotPriceUsd) };
  }

  const normalizedTxId = rawTxId.toLowerCase();
  if (!HEX_64_REGEX.test(normalizedTxId)) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "invalid_txid_format",
          message: "X-Payment-TxId must be a valid 64-character hexadecimal Nexa transaction ID (txid or txidem).",
        },
        400,
        { "Cache-Control": "no-store" }
      ),
    };
  }

  const existing = await env.DB.prepare(
    "SELECT txid FROM used_txids WHERE txid = ? OR txidem = ? LIMIT 1"
  )
    .bind(normalizedTxId, normalizedTxId)
    .first();

  if (existing) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "txid_already_used",
          message: "Replay rejected: this transaction ID has already been redeemed for a prior API call.",
          txid: normalizedTxId,
        },
        409,
        { "Cache-Control": "no-store" }
      ),
    };
  }

  const invoice = getInvoice(env, spotPriceUsd);
  const merchantAddr = Address.fromString(env.MERCHANT_NEXA_ADDRESS);
  const canonicalMerchant = merchantAddr.toString().toLowerCase();
  const bareMerchant = normalizeBare(canonicalMerchant);
  const expectedScriptHex = ScriptFactory.buildOutFromAddress(merchantAddr).toHex().toLowerCase();
  const requiredSats = BigInt(invoice.amount_satoshis);

  let verboseTx: RostrumVerboseTransaction | null = null;
  let rawHex: string | null = null;
  let rostrumServer = "unknown";

  try {
    const res = await callRostrumWithFailover<RostrumVerboseTransaction>([
      { method: "blockchain.transaction.get", params: [normalizedTxId, true] },
    ]);
    verboseTx = res.data[0];
    rawHex = typeof verboseTx?.hex === "string" ? verboseTx.hex : null;
    rostrumServer = res.server;
  } catch (err) {
    if (err instanceof RostrumRpcError) {
      return {
        ok: false,
        response: build402Response(
          env,
          spotPriceUsd,
          "transaction_not_found",
          "Transaction not found in Nexa mempool or blockchain. Broadcast to Nexa mainnet and retry.",
          { txid: normalizedTxId, rostrum_server: err.server, rostrum_error: err.message }
        ),
      };
    }
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "rostrum_unavailable",
          message: "Unable to reach Nexa Rostrum verification servers.",
          detail: err instanceof Error ? err.message : String(err),
        },
        503,
        { "Cache-Control": "no-store" }
      ),
    };
  }

  let paidSatoshis = 0n;
  let canonicalTxid = verboseTx?.txid?.toLowerCase() || normalizedTxId;
  let canonicalTxidem = verboseTx?.txidem?.toLowerCase();

  if (rawHex) {
    try {
      const tx = new Transaction(rawHex);
      canonicalTxid = tx.id.toLowerCase();
      canonicalTxidem = tx.idem.toLowerCase();
      for (const out of tx.outputs) {
        const sHex = out.scriptPubKey.toHex().toLowerCase();
        const oAddr = out.address?.toLowerCase() ?? "";
        if (sHex === expectedScriptHex || oAddr === canonicalMerchant || (oAddr && normalizeBare(oAddr) === bareMerchant)) {
          paidSatoshis += out.value;
        }
      }
    } catch {}
  }

  if (paidSatoshis === 0n && verboseTx?.vout) {
    for (const vout of verboseTx.vout) {
      const spk = vout.scriptPubKey;
      if (!spk) continue;
      const hexOk = typeof spk.hex === "string" && spk.hex.toLowerCase() === expectedScriptHex;
      const addrs = [
        ...(typeof spk.address === "string" ? [spk.address] : []),
        ...(Array.isArray(spk.addresses) ? spk.addresses : []),
      ];
      const addrOk = addrs.some((a) => a.toLowerCase() === canonicalMerchant || normalizeBare(a) === bareMerchant);
      if (hexOk || addrOk) {
        paidSatoshis +=
          typeof vout.value_satoshi === "number"
            ? BigInt(Math.round(vout.value_satoshi))
            : BigInt(Math.round((vout.value_coin ?? vout.value ?? 0) * 100));
      }
    }
  }

  const confirmations = Math.max(0, Number(verboseTx?.confirmations ?? 0));
  if (paidSatoshis < requiredSats) {
    const paidStr = UnitUtils.formatNEXA(paidSatoshis);
    return {
      ok: false,
      response: build402Response(
        env,
        spotPriceUsd,
        "insufficient_payment",
        paidSatoshis === 0n
          ? `Transaction ${normalizedTxId} does not pay merchant address ${env.MERCHANT_NEXA_ADDRESS}.`
          : `Transaction paid ${paidStr} NEXA, but ${invoice.amount_nexa} NEXA is required.`,
        { txid: canonicalTxid, paid_nexa: paidStr, required_nexa: invoice.amount_nexa, confirmations, verified_via: rostrumServer }
      ),
    };
  }

  const replayCheck = await env.DB.prepare(
    "SELECT txid FROM used_txids WHERE txid = ? OR txidem = ? LIMIT 1"
  )
    .bind(canonicalTxid, canonicalTxidem ?? canonicalTxid)
    .first();
  if (replayCheck) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "txid_already_used", message: "Replay rejected: transaction already redeemed.", txid: canonicalTxid },
        409,
        { "Cache-Control": "no-store" }
      ),
    };
  }

  const paidNexa = Number(UnitUtils.formatNEXA(paidSatoshis));
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO used_txids (
      txid, txidem, recipient_address, paid_satoshis, paid_nexa, confirmations, endpoint, verified_via, used_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      canonicalTxid,
      canonicalTxidem ?? null,
      env.MERCHANT_NEXA_ADDRESS,
      Number(paidSatoshis),
      paidNexa,
      confirmations,
      endpointPath,
      rostrumServer,
      new Date().toISOString()
    )
    .run();

  if ((inserted.meta?.changes ?? 0) === 0) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "txid_already_used", message: "Replay rejected: concurrent redemption.", txid: canonicalTxid },
        409,
        { "Cache-Control": "no-store" }
      ),
    };
  }

  return {
    ok: true,
    receipt: {
      txid: canonicalTxid,
      txidem: canonicalTxidem,
      paid_nexa: paidNexa,
      paid_satoshis: Number(paidSatoshis),
      recipient_address: env.MERCHANT_NEXA_ADDRESS,
      confirmations,
      mempool_0conf: confirmations === 0,
      verified_via: rostrumServer,
      verification_ms: Number((performance.now() - startMs).toFixed(2)),
      verified_at: new Date().toISOString(),
    },
  };
}

// ============================================================================
// Global AI Discovery Files (llms.txt, openapi.json, ai-plugin.json)
// ============================================================================
function buildLlmsTxt(env: Env, spotPriceUsd: number): string {
  const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexapulse.kanohost.com").replace(/\/+$/, "");
  const inv = getInvoice(env, spotPriceUsd);
  return `# NexaPulse — Global Nexa Intelligence & HTTP 402 AI Micropayment Gateway

> Real-time Nexa Layer-1 market telemetry (USD/BTC), on-chain whale alerts, block throughput,
> mempool sniper feeds, native token/group scanning, and HTTPS whale webhooks.
> Pay-per-call via HTTP 402 (\`x402-nexa-0conf\`) with instant 0-conf Rostrum verification.

## Paid AI Agent Endpoints (HTTP 402 Protected)
- \`GET ${base}/api/v1/data\` — Full global snapshot (USD/BTC market, PoW, block throughput, mempool, native tokens, whale alerts)
- \`GET ${base}/api/v1/pulse\` — Compact low-latency USD/BTC + block tip + mempool pulse
- \`GET ${base}/api/v1/mempool\` — Live mempool sniper feed (fee histogram, txids, block intervals, top flows)
- \`GET ${base}/api/v1/tokens\` — Live Nexa OP_GROUP / NFT token transfer scanner (enriched via \`token.genesis.info\`)
- \`POST ${base}/api/v1/webhooks\` — Subscribe an HTTPS webhook URL for automated whale & token alerts

## Free Discovery & Health Endpoints
- \`GET ${base}/api/public/stats\` — Free cached dashboard snapshot
- \`GET ${base}/api/v1/webhooks\` — Webhook schema & active subscriber count
- \`GET ${base}/api/health\` — Health & cache mode
- \`GET ${base}/openapi.json\` — OpenAPI 3.1 schema
- \`GET ${base}/.well-known/ai-plugin.json\` — AI plugin manifest

## Payment Protocol (x402-nexa-0conf)
1. Request any paid endpoint without \`X-Payment-TxId\` to receive \`HTTP 402 Payment Required\`.
2. Pay at least **${inv.amount_nexa} NEXA** (~$${inv.amount_usd_estimate.toFixed(6)} USD, pricing mode: \`${inv.pricing_mode}\`) on **Nexa ${inv.network}** to:
   \`${inv.recipient_address}\`
3. Broadcast via Rostrum (\`wss://electrum.nexa.org:20004\`) and immediately retry with:
   \`X-Payment-TxId: <64-char-hex-txid-or-txidem>\`
4. 0-conf mempool transactions are accepted in <1 second. Replay attacks are blocked permanently across both \`txid\` and \`txidem\`.
`;
}

function buildOpenApi(env: Env, spotPriceUsd: number) {
  const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexapulse.kanohost.com").replace(/\/+$/, "");
  const inv = getInvoice(env, spotPriceUsd);
  const txidParam = {
    name: "X-Payment-TxId",
    in: "header",
    required: false,
    description: `64-char hex Nexa txid or txidem proving payment of >= ${inv.amount_nexa} NEXA to ${inv.recipient_address} (0-conf accepted).`,
    schema: { type: "string", pattern: "^[0-9a-fA-F]{64}$" },
  };
  const paidResponses = {
    "200": { description: "Verified payment; JSON intelligence payload returned." },
    "402": { description: `Payment Required (${inv.payment_protocol} invoice).` },
    "409": { description: "Replay rejected: txid/txidem already redeemed." },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "NexaPulse Global x402 API",
      version: "2.0.0",
      description: `Global Nexa Layer-1 market, whale, mempool, token, and webhook intelligence gated by HTTP 402 (${inv.payment_protocol}).`,
    },
    servers: [{ url: base }],
    paths: {
      "/api/v1/data": { get: { summary: "Full global Nexa intelligence snapshot", parameters: [txidParam], responses: paidResponses } },
      "/api/v1/pulse": { get: { summary: "Compact low-latency USD/BTC & chain pulse", parameters: [txidParam], responses: paidResponses } },
      "/api/v1/mempool": { get: { summary: "Live mempool sniper & block throughput feed", parameters: [txidParam], responses: paidResponses } },
      "/api/v1/tokens": { get: { summary: "Live Nexa native token/group scanner", parameters: [txidParam], responses: paidResponses } },
      "/api/v1/webhooks": {
        get: { summary: "Webhook registration schema & active subscriber count", responses: { "200": { description: "Schema JSON" } } },
        post: { summary: "Register custom Whale/Token HTTPS webhook (x402-gated)", parameters: [txidParam], responses: paidResponses },
      },
      "/api/public/stats": { get: { summary: "Free cached dashboard snapshot", responses: { "200": { description: "Snapshot JSON" } } } },
      "/api/health": { get: { summary: "Health check", responses: { "200": { description: "Healthy" } } } },
    },
  };
}

function buildAiPlugin(env: Env, spotPriceUsd: number) {
  const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexapulse.kanohost.com").replace(/\/+$/, "");
  const inv = getInvoice(env, spotPriceUsd);
  return {
    schema_version: "v1",
    name_for_human: "NexaPulse",
    name_for_model: "nexapulse_global_x402",
    description_for_human: "Global Nexa Layer-1 market, whale, mempool, token, and webhook API with HTTP 402 0-conf NEXA micropayments.",
    description_for_model: `Fetch live global Nexa USD/BTC pricing, whale flows, recent block throughput, mempool sniper telemetry, native token/group activity, and subscribe to HTTPS whale webhooks via HTTP 402 (${inv.payment_protocol}). Pay ${inv.amount_nexa} NEXA (~$${inv.amount_usd_estimate.toFixed(6)} USD) to ${inv.recipient_address} and retry with X-Payment-TxId.`,
    auth: { type: "none" },
    api: { type: "openapi", url: `${base}/openapi.json` },
    payment: {
      protocol: inv.payment_protocol,
      chain: inv.chain,
      network: inv.network,
      recipient_address: inv.recipient_address,
      amount_nexa: inv.amount_nexa,
      amount_usd_estimate: inv.amount_usd_estimate,
      pricing_mode: inv.pricing_mode,
      header: "X-Payment-TxId",
      llms_txt: `${base}/llms.txt`,
    },
  };
}

async function getGatewayStats(env: Env): Promise<{
  settledPayments: number;
  totalNexaEarned: number;
  activeWebhooks: number;
}> {
  try {
    const [txRow, whRow] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(paid_nexa), 0) AS total FROM used_txids").first<{ cnt: number; total: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS cnt FROM webhook_subscriptions WHERE status = 'active'").first<{ cnt: number }>(),
    ]);
    return {
      settledPayments: Number(txRow?.cnt ?? 0),
      totalNexaEarned: Number(txRow?.total ?? 0),
      activeWebhooks: Number(whRow?.cnt ?? 0),
    };
  } catch {
    return { settledPayments: 0, totalNexaEarned: 0, activeWebhooks: 0 };
  }
}

const worker = {
  async fetch(request: Request, env: Env, ctx?: ExecutionContextLike): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, X-Payment-TxId",
        },
      });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/favicon.ico") {
      return new Response(FAVICON_SVG, {
        status: 200,
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" },
      });
    }

    if (path === "/api/v1/data" || path === "/api/v1/pulse" || path === "/api/v1/mempool" || path === "/api/v1/tokens") {
      const snapshot = await getCachedSnapshot(env, false, ctx);
      const check = await verifyPayment(request, env, path, snapshot.market.priceUsd);
      if (!check.ok) return check.response;
      const receipt = check.receipt;
      const headers = {
        "Cache-Control": "no-store",
        "X-Payment-Verified": "true",
        "X-Payment-TxId": receipt.txid,
        "X-Payment-Confirmations": String(receipt.confirmations),
        "X-Cache-Age-Seconds": String(snapshot.cache.ageSeconds),
      };

      if (path === "/api/v1/pulse") {
        return jsonResponse(
          {
            status: "ok",
            service: "NexaPulse",
            version: "2.0.0",
            feed: "compact_pulse",
            payment_receipt: receipt,
            data: {
              price_usd: snapshot.market.priceUsd,
              price_btc: snapshot.market.priceBtc,
              change_24h_pct: snapshot.market.change24hPct,
              volume_24h_usd: snapshot.market.volume24hUsd,
              market_cap_usd: snapshot.market.marketCapUsd,
              block_height: snapshot.network.blockHeight,
              mempool_tx_count: snapshot.network.mempoolTxCount,
              hashrate_ths: snapshot.network.hashrateThs,
              difficulty: snapshot.network.difficulty,
              avg_block_time_sec: snapshot.network.avgBlockTimeSec,
              relay_fee_nexa_per_kb: snapshot.mempool.relayFeeNexaPerKb,
              top_whale_nexa: snapshot.whales[0]?.amountNexa ?? 0,
              active_token_count: snapshot.tokens.activeTokenCount,
              cache_age_seconds: snapshot.cache.ageSeconds,
            },
          },
          200,
          headers
        );
      }
      if (path === "/api/v1/mempool") {
        return jsonResponse(
          {
            status: "ok",
            service: "NexaPulse",
            version: "2.0.0",
            feed: "mempool_sniper",
            payment_receipt: receipt,
            data: {
              mempool: snapshot.mempool,
              blockStats: snapshot.blockStats,
              recentBlocks: snapshot.recentBlocks,
              whales: snapshot.whales,
              network: snapshot.network,
              cache: snapshot.cache,
            },
          },
          200,
          headers
        );
      }
      if (path === "/api/v1/tokens") {
        return jsonResponse(
          {
            status: "ok",
            service: "NexaPulse",
            version: "2.0.0",
            feed: "native_tokens",
            payment_receipt: receipt,
            data: {
              tokens: snapshot.tokens,
              blockHeight: snapshot.network.blockHeight,
              rostrumNode: snapshot.network.rostrumNode,
              cache: snapshot.cache,
            },
          },
          200,
          headers
        );
      }
      return jsonResponse(
        { status: "ok", service: "NexaPulse", version: "2.0.0", payment_receipt: receipt, data: snapshot },
        200,
        headers
      );
    }

    if (path === "/api/v1/webhooks") {
      const snapshot = await getCachedSnapshot(env, false, ctx);
      const inv = getInvoice(env, snapshot.market.priceUsd);
      if (request.method === "GET") {
        const stats = await getGatewayStats(env);
        return jsonResponse({
          service: "NexaPulse Webhooks",
          active_subscriptions: stats.activeWebhooks,
          registration: {
            method: "POST",
            endpoint: "/api/v1/webhooks",
            requires_header: "X-Payment-TxId",
            protocol: inv.payment_protocol,
            amount_nexa: inv.amount_nexa,
            amount_usd_estimate: inv.amount_usd_estimate,
            body_schema: {
              url: "https://your-server.example/webhook (HTTPS required, no private IPs)",
              label: "Optional human-readable label",
              min_amount_nexa: "Minimum NEXA threshold for whale_alert (default 1000000)",
              event_type: "whale_alert | token_activity | all (default whale_alert)",
            },
          },
        });
      }
      if (request.method === "POST") {
        const check = await verifyPayment(request, env, "/api/v1/webhooks", snapshot.market.priceUsd);
        if (!check.ok) return check.response;
        let body: Record<string, unknown>;
        try {
          body = (await request.json()) as Record<string, unknown>;
        } catch {
          return jsonResponse({ error: "invalid_json", message: "Request body must be valid JSON." }, 400);
        }
        const urlCheck = validateWebhookUrl(typeof body.url === "string" ? body.url : "");
        if (!urlCheck.ok) {
          return jsonResponse({ error: "invalid_webhook_url", message: urlCheck.error }, 400);
        }
        const rawMin = Number(body.min_amount_nexa ?? 1_000_000);
        const minAmountNexa = Number.isFinite(rawMin) && rawMin >= 100 ? Math.round(rawMin) : 1_000_000;
        const rawEv = typeof body.event_type === "string" ? body.event_type : "whale_alert";
        const eventType: WebhookSubscriptionRecord["eventType"] =
          rawEv === "token_activity" || rawEv === "all" ? rawEv : "whale_alert";
        const label =
          typeof body.label === "string" && body.label.trim().length > 0
            ? body.label.trim().slice(0, 64)
            : "Whale Alert Hook";
        const id = `wh_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const createdAt = new Date().toISOString();

        await env.DB.prepare(
          `INSERT INTO webhook_subscriptions (id, url, label, min_amount_nexa, event_type, payment_txid, created_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`
        )
          .bind(id, urlCheck.url, label, minAmountNexa, eventType, check.receipt.txid, createdAt)
          .run();

        return jsonResponse(
          {
            status: "ok",
            subscription: { id, label, event_type: eventType, min_amount_nexa: minAmountNexa, created_at: createdAt, status: "active" },
            payment_receipt: check.receipt,
          },
          201
        );
      }
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }

    if (path === "/api/public/stats") {
      const force = url.searchParams.get("refresh") === "1";
      const [snapshot, stats] = await Promise.all([
        getCachedSnapshot(env, force, ctx),
        getGatewayStats(env),
      ]);
      return jsonResponse({
        snapshot,
        gateway: {
          invoice: getInvoice(env, snapshot.market.priceUsd),
          settledPayments: stats.settledPayments,
          totalNexaEarned: stats.totalNexaEarned,
          activeWebhooks: stats.activeWebhooks,
        },
      });
    }

    if (path === "/api/health") {
      const snapshot = await getCachedSnapshot(env, false, ctx);
      return jsonResponse({
        status: "healthy",
        service: "NexaPulse",
        version: "2.0.0",
        runtime: "cloudflare-workers-edge",
        timestamp: new Date().toISOString(),
        network: env.NEXA_NETWORK || "mainnet",
        merchant_address: env.MERCHANT_NEXA_ADDRESS,
        cache_mode: snapshot.cache.mode,
        cache_age_seconds: snapshot.cache.ageSeconds,
      });
    }

    if (path === "/llms.txt") {
      const snapshot = await getCachedSnapshot(env, false, ctx);
      return new Response(buildLlmsTxt(env, snapshot.market.priceUsd), {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
      });
    }

    if (path === "/openapi.json") {
      const snapshot = await getCachedSnapshot(env, false, ctx);
      return jsonResponse(buildOpenApi(env, snapshot.market.priceUsd), 200, { "Cache-Control": "public, max-age=300" });
    }

    if (path === "/.well-known/ai-plugin.json") {
      const snapshot = await getCachedSnapshot(env, false, ctx);
      return jsonResponse(buildAiPlugin(env, snapshot.market.priceUsd), 200, { "Cache-Control": "public, max-age=300" });
    }

    if (path === "/" || path === "/index.html") {
      const [snapshot, stats] = await Promise.all([
        getCachedSnapshot(env, false, ctx),
        getGatewayStats(env),
      ]);
      const html = renderDashboardHtml({
        snapshot,
        gateway: {
          invoice: getInvoice(env, snapshot.market.priceUsd),
          settledPayments: stats.settledPayments,
          totalNexaEarned: stats.totalNexaEarned,
          activeWebhooks: stats.activeWebhooks,
        },
      });
      return new Response(html, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    return jsonResponse({ error: "not_found", path }, 404);
  },
};

export default worker;
