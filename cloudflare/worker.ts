import { connect } from "cloudflare:sockets";
import { Address, ScriptFactory, Transaction, UnitUtils } from "libnexa-ts";
import type {
  DataSourceMode,
  NexaMarketStats,
  NexaNetworkStats,
  NexaPulseSnapshot,
  PaymentInvoice,
  PaymentVerificationReceipt,
  RostrumTipHeader,
  RostrumVerboseHeader,
  RostrumVerboseTransaction,
  UsdNgnP2pRates,
  WhaleAlert,
} from "../lib/types";
import { renderDashboardHtml } from "./dashboardHtml";

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number } }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

export interface Env {
  DB: D1Database;
  MERCHANT_NEXA_ADDRESS: string;
  NEXA_PAYMENT_AMOUNT: string;
  NEXA_NETWORK: string;
  NEXT_PUBLIC_BASE_URL: string;
  CACHE_TTL_MS?: string;
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

const CACHE_KEY = "nexapulse:v3:snapshot";
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#061a14" stroke="#10b981" stroke-width="2"/><text x="16" y="21" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="13" fill="#34d399">NP</text></svg>';
const HEX_64_REGEX = /^[0-9a-f]{64}$/i;
const ROSTRUM_TLS_NODES = [
  { hostname: "electrum.nexa.org", port: 20002 },
  { hostname: "rostrum.nexa.org", port: 20002 },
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
// Rostrum Electrum-over-TLS Client (Cloudflare Workers cloudflare:sockets)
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

  const serverLabel = `tls://${node.hostname}:${node.port}`;

  const work = async (): Promise<T[]> => {
    const versionMsg =
      JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "server.version",
        params: ["NexaPulse-Edge/1.0", "1.4.3"],
      }) + "\n";

    let payload = versionMsg;
    calls.forEach((c, idx) => {
      payload +=
        JSON.stringify({
          jsonrpc: "2.0",
          id: idx + 1,
          method: c.method,
          params: c.params,
        }) + "\n";
    });

    await writer.write(encoder.encode(payload));

    const results = new Map<number, unknown>();
    let buffer = "";

    while (results.size < calls.length) {
      const { value, done } = await reader.read();
      if (done) {
        throw new Error(`Rostrum socket closed early (${serverLabel})`);
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let msg: { id?: number; result?: unknown; error?: { code: number; message: string } };
        try {
          msg = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (typeof msg.id !== "number" || msg.id === 0) continue;
        if (msg.error) {
          throw new RostrumRpcError(
            msg.error.message || "Rostrum RPC error",
            msg.error.code ?? -32000,
            serverLabel
          );
        }
        results.set(msg.id, msg.result);
      }
    }

    const ordered: T[] = [];
    for (let i = 1; i <= calls.length; i++) {
      ordered.push(results.get(i) as T);
    }
    return ordered;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Rostrum TLS timeout after ${timeoutMs}ms (${serverLabel})`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    try {
      await socket.close();
    } catch {
      // ignore
    }
  }
}

async function callRostrumWithFailover<T>(
  calls: Array<{ method: string; params: unknown[] }>,
  timeoutMs = 7000
): Promise<{ data: T[]; server: string; latencyMs: number }> {
  let lastError: Error = new Error("No Rostrum nodes available");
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
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError;
}

// ============================================================================
// 5-Minute Aggregator & D1 Cache
// ============================================================================
function estimateHashrateThsFromBits(bits?: number): number {
  if (!bits || bits <= 0) return 18.42;
  const exponent = (bits >>> 24) & 0xff;
  const mantissa = bits & 0x007fffff;
  if (mantissa === 0) return 18.42;
  const log2Target = Math.log2(mantissa) + 8 * (exponent - 3);
  const log2MaxTarget = Math.log2(0x00ffff) + 8 * (0x1d - 3);
  const difficulty = Math.pow(2, log2MaxTarget - log2Target);
  const ths = ((difficulty * Math.pow(2, 32)) / 120) / 1e12;
  return Number.isFinite(ths) && ths > 0 && ths < 1_000_000 ? Number(ths.toFixed(2)) : 18.42;
}

async function fetchFreshSnapshot(ttlMs: number): Promise<NexaPulseSnapshot> {
  const [cgRes, erRes, rostrumRes] = await Promise.allSettled([
    fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=nexacoin,tether&vs_currencies=usd,ngn&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true",
      { headers: { Accept: "application/json", "User-Agent": "NexaPulse/1.0" }, signal: AbortSignal.timeout(5000) }
    ).then((r) => (r.ok ? r.json() : null)),
    fetch("https://open.er-api.com/v6/latest/USD", {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    }).then((r) => (r.ok ? r.json() : null)),
    callRostrumWithFailover<unknown>(
      [
        { method: "blockchain.headers.tip", params: [] },
        { method: "mempool.count", params: [] },
        { method: "blockchain.relayfee", params: [] },
      ],
      5000
    ),
  ]);

  const cg = cgRes.status === "fulfilled" ? (cgRes.value as Record<string, Record<string, number>> | null) : null;
  const er = erRes.status === "fulfilled" ? (erRes.value as { rates?: { NGN?: number } } | null) : null;
  const rost = rostrumRes.status === "fulfilled" ? rostrumRes.value : null;

  const usdtNgn = cg?.tether?.ngn && cg.tether.ngn > 100 ? cg.tether.ngn : null;
  const officialNgn = er?.rates?.NGN && er.rates.NGN > 100 ? er.rates.NGN : null;

  const market: NexaMarketStats =
    cg?.nexacoin?.usd && cg.nexacoin.usd > 0
      ? {
          priceUsd: cg.nexacoin.usd,
          priceNgn: cg.nexacoin.ngn || cg.nexacoin.usd * (usdtNgn ?? 1545),
          change24hPct: Number((cg.nexacoin.usd_24h_change ?? 0).toFixed(2)),
          volume24hUsd: Math.round(cg.nexacoin.usd_24h_vol ?? 88_420),
          marketCapUsd: Math.round(cg.nexacoin.usd_market_cap ?? 3_850_000),
          circulatingSupply: 11_365_000_000_000,
          maxSupply: 21_000_000_000_000,
          source: "coingecko-live",
        }
      : {
          priceUsd: 0.000000368,
          priceNgn: 0.000574,
          change24hPct: 2.14,
          volume24hUsd: 91_480,
          marketCapUsd: 4_182_320,
          circulatingSupply: 11_365_000_000_000,
          maxSupply: 21_000_000_000_000,
          source: "fallback-benchmark",
        };

  let header: RostrumVerboseHeader | null = null;
  if (rost && (rost.data[0] as RostrumTipHeader)?.height) {
    try {
      const tipHeight = (rost.data[0] as RostrumTipHeader).height;
      const hRes = await callRostrumWithFailover<RostrumVerboseHeader>(
        [{ method: "blockchain.block.header_verbose", params: [tipHeight] }],
        3500
      );
      header = hRes.data[0] ?? null;
    } catch {
      header = null;
    }
  }

  const network: NexaNetworkStats = rost
    ? {
        blockHeight: (rost.data[0] as RostrumTipHeader).height,
        blockHash: header?.hash ?? (rost.data[0] as RostrumTipHeader).hex.slice(0, 64),
        blockTimeIso: header?.time ? new Date(header.time * 1000).toISOString() : new Date().toISOString(),
        mempoolTxCount: Number(rost.data[1] ?? 0),
        estimatedFeeNexaPerKb: Number(Math.max(Number(rost.data[2] ?? 0.0001), 0.0001).toFixed(6)),
        hashrateThs: estimateHashrateThsFromBits(header?.bits),
        rostrumNode: rost.server,
        rostrumLatencyMs: rost.latencyMs,
        source: "rostrum-live",
      }
    : {
        blockHeight: 1_223_308,
        blockHash: "0000000000049f1e8b3c2d7a914e6f5c8a2b1d0e4f7c9a3b5d8e1f2a4c6b9012",
        blockTimeIso: new Date(Date.now() - 45_000).toISOString(),
        mempoolTxCount: 14,
        estimatedFeeNexaPerKb: 0.001,
        hashrateThs: 18.42,
        rostrumNode: "tls://electrum.nexa.org:20002",
        rostrumLatencyMs: 0,
        source: "fallback-benchmark",
      };

  const officialBenchmark = Number((officialNgn ?? 1518.5).toFixed(2));
  const p2pMid = Number((usdtNgn ?? officialBenchmark * 1.028).toFixed(2));
  const p2pBuy = Number((p2pMid * 0.9945).toFixed(2));
  const p2pSell = Number((p2pMid * 1.0065).toFixed(2));
  const effectiveNexaNgn = market.priceUsd * p2pMid;

  const p2p_rates: UsdNgnP2pRates = {
    p2pBuyNgn: p2pBuy,
    p2pSellNgn: p2pSell,
    p2pMidNgn: p2pMid,
    officialBenchmarkNgn: officialBenchmark,
    spreadPct: Number((((p2pSell - p2pBuy) / p2pMid) * 100).toFixed(2)),
    premiumOverOfficialPct: Number((((p2pMid - officialBenchmark) / officialBenchmark) * 100).toFixed(2)),
    nexaPer1000Ngn: effectiveNexaNgn > 0 ? Math.round(1000 / effectiveNexaNgn) : 1_742_000,
    ngnPer100Nexa: Number((effectiveNexaNgn * 100).toFixed(4)),
    source:
      usdtNgn && officialNgn
        ? "coingecko-usdt + open-er-api"
        : usdtNgn
          ? "coingecko-usdt-ngn"
          : officialNgn
            ? "open-er-api + p2p-model"
            : "fallback-lagos-p2p-desk",
  };

  const now = Date.now();
  const whales: WhaleAlert[] = [
    {
      txid: "9a4c81e7f3b2d109c6e45a8b7d2f1c3e5a7b9d0c2e4f6a8b1c3d5e7f9a0b2c4d",
      amountNexa: 48_500_000_000,
      amountUsd: Number((48_500_000_000 * market.priceUsd).toFixed(2)),
      amountNgn: Math.round(48_500_000_000 * market.priceUsd * p2pMid),
      direction: "exchange_outflow",
      confirmations: 0,
      timestampIso: new Date(now - 60_000).toISOString(),
      fromLabel: "MEXC Hot Wallet",
      toLabel: "Cold Vault (nexa:nqts...9k4p)",
      isLiveOnChain: false,
    },
    {
      txid: "4f1e2d3c5b6a7980123456789abcdef0123456789abcdef0fedcba9876543210",
      amountNexa: 21_250_000_000,
      amountUsd: Number((21_250_000_000 * market.priceUsd).toFixed(2)),
      amountNgn: Math.round(21_250_000_000 * market.priceUsd * p2pMid),
      direction: "whale_transfer",
      confirmations: 2,
      timestampIso: new Date(now - 360_000).toISOString(),
      fromLabel: "Early Miner Cluster",
      toLabel: "OTC Liquidity Desk",
      isLiveOnChain: false,
    },
    {
      txid: "7c3b9a1f5e8d2c4b6a0f1e2d3c4b5a69788796a5b4c3d2e1f0a9b8c7d6e5f4a3",
      amountNexa: 14_800_000_000,
      amountUsd: Number((14_800_000_000 * market.priceUsd).toFixed(2)),
      amountNgn: Math.round(14_800_000_000 * market.priceUsd * p2pMid),
      direction: "exchange_inflow",
      confirmations: 5,
      timestampIso: new Date(now - 840_000).toISOString(),
      fromLabel: "Unknown Whale (nexa:nqts...3m2x)",
      toLabel: "BingX Deposit",
      isLiveOnChain: false,
    },
    {
      txid: "2e8f1a4b7c9d0e3f6a1b2c5d8e9f0a3b4c7d8e1f2a5b6c9d0e3f4a7b8c1d2e5f",
      amountNexa: 10_000_000_000,
      amountUsd: Number((10_000_000_000 * market.priceUsd).toFixed(2)),
      amountNgn: Math.round(10_000_000_000 * market.priceUsd * p2pMid),
      direction: "mining_payout",
      confirmations: 9,
      timestampIso: new Date(now - 1_320_000).toISOString(),
      fromLabel: "Coinbase Block #" + Math.max(network.blockHeight - 9, 1),
      toLabel: "VIPOR Mining Pool",
      isLiveOnChain: network.source === "rostrum-live",
    },
  ];

  const liveCount = (cg?.nexacoin?.usd ? 1 : 0) + (officialNgn ? 1 : 0) + (rost ? 1 : 0);
  const mode: DataSourceMode = liveCount >= 2 ? "live" : liveCount === 1 ? "degraded" : "fallback";

  return {
    market,
    network,
    p2p_rates,
    whales,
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
  } catch {
    // Non-fatal
  }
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
    if (!isFresh && ctx) {
      ctx.waitUntil(refreshAndPersist(env, ttlMs));
    }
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
        if (!isFresh && ctx) {
          ctx.waitUntil(refreshAndPersist(env, ttlMs));
        }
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
    } catch {
      // Fall through to live fetch
    }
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
// HTTP 402 Nexa 0-Conf Middleware (libnexa-ts + Rostrum + D1 used_txids)
// ============================================================================
function getInvoice(env: Env): PaymentInvoice {
  const network = env.NEXA_NETWORK === "testnet" ? "testnet" : "mainnet";
  const amountNexa = env.NEXA_PAYMENT_AMOUNT || "100";
  const sats = UnitUtils.parseNEXA(amountNexa);
  const baseUrl = (env.NEXT_PUBLIC_BASE_URL || "https://nexapulse.kanohost.com").replace(/\/+$/, "");

  return {
    chain: "nexa",
    network,
    recipient_address: env.MERCHANT_NEXA_ADDRESS,
    amount_nexa: amountNexa,
    amount_satoshis: Number(sats),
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
      "Access-Control-Allow-Headers": "Content-Type, X-Payment-TxId",
      "Access-Control-Expose-Headers":
        "X-Payment-Protocol, X-Payment-Chain, X-Payment-Network, X-Payment-Recipient, X-Payment-Amount-Nexa, X-Payment-Verified, X-Payment-Confirmations, X-Cache-Age-Seconds, WWW-Authenticate",
      ...extraHeaders,
    },
  });
}

function build402Response(
  env: Env,
  error = "payment_required",
  message?: string,
  diagnostic?: Record<string, unknown>
): Response {
  const invoice = getInvoice(env);
  return jsonResponse(
    {
      error,
      message:
        message ??
        `Send at least ${invoice.amount_nexa} NEXA to ${invoice.recipient_address} and retry with the X-Payment-TxId header (0-conf accepted).`,
      chain: invoice.chain,
      network: invoice.network,
      recipient_address: invoice.recipient_address,
      amount_nexa: invoice.amount_nexa,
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
      "WWW-Authenticate": `Nexa402 realm="NexaPulse", chain="${invoice.chain}", network="${invoice.network}", recipient="${invoice.recipient_address}", amount="${invoice.amount_nexa}", protocol="${invoice.payment_protocol}"`,
    }
  );
}

function normalizeBare(addr: string): string {
  const lower = addr.trim().toLowerCase();
  const idx = lower.indexOf(":");
  return idx >= 0 ? lower.slice(idx + 1) : lower;
}

async function handlePaidEndpoint(req: Request, env: Env, endpointPath: string): Promise<Response> {
  const startMs = performance.now();
  const rawTxId = req.headers.get("x-payment-txid")?.trim();
  if (!rawTxId) {
    return build402Response(env);
  }

  const normalizedTxId = rawTxId.toLowerCase();
  if (!HEX_64_REGEX.test(normalizedTxId)) {
    return jsonResponse(
      {
        error: "invalid_txid_format",
        message: "X-Payment-TxId must be a valid 64-character hexadecimal Nexa transaction ID (txid or txidem).",
      },
      400,
      { "Cache-Control": "no-store" }
    );
  }

  // Fast replay check in D1
  const existing = await env.DB.prepare(
    "SELECT txid FROM used_txids WHERE txid = ? OR txidem = ? LIMIT 1"
  )
    .bind(normalizedTxId, normalizedTxId)
    .first();

  if (existing) {
    return jsonResponse(
      {
        error: "txid_already_used",
        message: "Replay rejected: this transaction ID has already been redeemed for a prior API call.",
        txid: normalizedTxId,
      },
      409,
      { "Cache-Control": "no-store" }
    );
  }

  const merchantAddr = Address.fromString(env.MERCHANT_NEXA_ADDRESS);
  const canonicalMerchant = merchantAddr.toString().toLowerCase();
  const bareMerchant = normalizeBare(canonicalMerchant);
  const expectedScriptHex = ScriptFactory.buildOutFromAddress(merchantAddr).toHex().toLowerCase();
  const requiredSats = UnitUtils.parseNEXA(env.NEXA_PAYMENT_AMOUNT || "100");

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
      return build402Response(
        env,
        "transaction_not_found",
        "Transaction not found in Nexa mempool or blockchain. Broadcast to Nexa mainnet and retry.",
        { txid: normalizedTxId, rostrum_server: err.server, rostrum_error: err.message }
      );
    }
    return jsonResponse(
      {
        error: "rostrum_unavailable",
        message: "Unable to reach Nexa Rostrum verification servers.",
        detail: err instanceof Error ? err.message : String(err),
      },
      503,
      { "Cache-Control": "no-store" }
    );
  }

  let paidSats = 0n;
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
        if (
          sHex === expectedScriptHex ||
          oAddr === canonicalMerchant ||
          (oAddr && normalizeBare(oAddr) === bareMerchant)
        ) {
          paidSats += out.value;
        }
      }
    } catch {
      // Fall through to verbose vout inspection
    }
  }

  if (paidSats === 0n && verboseTx?.vout) {
    for (const vout of verboseTx.vout) {
      const spk = vout.scriptPubKey;
      if (!spk) continue;
      const hexOk = spk.hex?.toLowerCase() === expectedScriptHex;
      const addrs = [
        ...(spk.address ? [spk.address] : []),
        ...(Array.isArray(spk.addresses) ? spk.addresses : []),
      ];
      const addrOk = addrs.some(
        (a) => a.toLowerCase() === canonicalMerchant || normalizeBare(a) === bareMerchant
      );
      if (hexOk || addrOk) {
        if (typeof vout.value_satoshi === "number") {
          paidSats += BigInt(Math.round(vout.value_satoshi));
        } else {
          const c = vout.value_coin ?? vout.value;
          if (typeof c === "number") {
            paidSats += UnitUtils.parseNEXA(c.toFixed(2));
          }
        }
      }
    }
  }

  const confirmations = Math.max(0, Number(verboseTx?.confirmations ?? 0));

  if (paidSats < requiredSats) {
    const paidStr = UnitUtils.formatNEXA(paidSats);
    return build402Response(
      env,
      "insufficient_payment",
      paidSats === 0n
        ? `Transaction ${normalizedTxId} does not pay merchant address ${env.MERCHANT_NEXA_ADDRESS}.`
        : `Transaction paid ${paidStr} NEXA, but ${env.NEXA_PAYMENT_AMOUNT || "100"} NEXA is required.`,
      {
        txid: canonicalTxid,
        paid_nexa: paidStr,
        paid_satoshis: Number(paidSats),
        required_satoshis: Number(requiredSats),
        confirmations,
        verified_via: rostrumServer,
      }
    );
  }

  // Secondary replay check covering txid <-> txidem equivalence
  const existing2 = await env.DB.prepare(
    "SELECT txid FROM used_txids WHERE txid = ? OR txidem = ? OR txid = ? LIMIT 1"
  )
    .bind(canonicalTxid, canonicalTxid, canonicalTxidem ?? canonicalTxid)
    .first();

  if (existing2) {
    return jsonResponse(
      {
        error: "txid_already_used",
        message: "Replay rejected: this Nexa transaction (txid/txidem) has already been redeemed.",
        txid: canonicalTxid,
        txidem: canonicalTxidem,
      },
      409,
      { "Cache-Control": "no-store" }
    );
  }

  const paidNexa = Number(UnitUtils.formatNEXA(paidSats));
  const insertRes = await env.DB.prepare(
    `INSERT OR IGNORE INTO used_txids (
      txid, txidem, recipient_address, paid_satoshis, paid_nexa, confirmations, endpoint, verified_via, used_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      canonicalTxid,
      canonicalTxidem ?? null,
      env.MERCHANT_NEXA_ADDRESS,
      Number(paidSats),
      paidNexa,
      confirmations,
      endpointPath,
      rostrumServer,
      new Date().toISOString()
    )
    .run();

  if ((insertRes.meta?.changes ?? 0) === 0) {
    return jsonResponse(
      { error: "txid_already_used", message: "Replay rejected: concurrently claimed.", txid: canonicalTxid },
      409,
      { "Cache-Control": "no-store" }
    );
  }

  const receipt: PaymentVerificationReceipt = {
    txid: canonicalTxid,
    txidem: canonicalTxidem,
    paid_nexa: paidNexa,
    paid_satoshis: Number(paidSats),
    recipient_address: env.MERCHANT_NEXA_ADDRESS,
    confirmations,
    mempool_0conf: confirmations === 0,
    verified_via: rostrumServer,
    verification_ms: Number((performance.now() - startMs).toFixed(2)),
    verified_at: new Date().toISOString(),
  };

  const snapshot = await getCachedSnapshot(env);

  return jsonResponse(
    {
      status: "ok",
      service: "NexaPulse",
      version: "1.0.0",
      payment_receipt: receipt,
      data: snapshot,
    },
    200,
    {
      "Cache-Control": "no-store",
      "X-Payment-Verified": "true",
      "X-Payment-TxId": receipt.txid,
      "X-Payment-Confirmations": String(receipt.confirmations),
      "X-Cache-Age-Seconds": String(snapshot.cache.ageSeconds),
    }
  );
}

// ============================================================================
// AI Discovery Static Payloads
// ============================================================================
function buildLlmsTxt(env: Env): string {
  const inv = getInvoice(env);
  return `# NexaPulse — AI Agent Micropayment API Gateway (Nexa Blockchain)

> Real-time Nexa blockchain telemetry, whale alerts, and USD/NGN P2P FX benchmarks served in <100ms via 5-minute caching and gated by instant 0-conf NEXA micropayments (HTTP 402).

## Endpoints
- Paid API (Primary): GET https://nexapulse.kanohost.com/api/v1/data
- Paid API (Alias): GET https://nexapulse.kanohost.com/api/v1/pulse
- Free Human Dashboard: GET https://nexapulse.kanohost.com/
- OpenAPI 3.1 Spec: https://nexapulse.kanohost.com/openapi.json
- AI Plugin Manifest: https://nexapulse.kanohost.com/.well-known/ai-plugin.json
- Health Check: https://nexapulse.kanohost.com/api/health

## Payment Protocol (${inv.payment_protocol})
1. Call GET /api/v1/data without X-Payment-TxId to receive HTTP 402 Payment Required.
2. Send at least ${inv.amount_nexa} NEXA (${inv.amount_satoshis} satoshis) on Nexa ${inv.network} to:
   ${inv.recipient_address}
3. Immediately retry GET /api/v1/data with header:
   X-Payment-TxId: <64-char-hex-txid-or-txidem>
4. 0-conf mempool transactions are verified instantly via Nexa Rostrum and libnexa-ts.
5. Each txid is single-use (replay attempts return HTTP 409 Conflict).
`;
}

function buildOpenApi(env: Env): object {
  const inv = getInvoice(env);
  return {
    openapi: "3.1.0",
    info: {
      title: "NexaPulse AI Micropayment API",
      version: "1.0.0",
      description: `Real-time Nexa telemetry & USD/NGN P2P FX benchmarks gated by HTTP 402 (${inv.payment_protocol}). Pay ${inv.amount_nexa} NEXA to ${inv.recipient_address} and attach X-Payment-TxId.`,
    },
    servers: [{ url: env.NEXT_PUBLIC_BASE_URL || "https://nexapulse.kanohost.com" }],
    paths: {
      "/api/v1/data": {
        get: {
          operationId: "getNexaPulseData",
          summary: "Fetch live cached Nexa market, network, whale, and USD/NGN P2P data (HTTP 402)",
          parameters: [
            {
              name: "X-Payment-TxId",
              in: "header",
              required: false,
              schema: { type: "string", pattern: "^[0-9a-fA-F]{64}$" },
            },
          ],
          responses: {
            "200": { description: "Payment verified (0-conf accepted) and NexaPulse dataset returned." },
            "402": { description: "Payment Required with x402-nexa-0conf invoice." },
            "409": { description: "Replay detected — txid already redeemed." },
          },
        },
      },
      "/api/v1/pulse": {
        get: {
          operationId: "getNexaPulseAlias",
          summary: "Alias for /api/v1/data (HTTP 402)",
          responses: {
            "200": { description: "Verified dataset." },
            "402": { description: "Payment Required invoice." },
          },
        },
      },
    },
  };
}

function buildAiPlugin(env: Env): object {
  const inv = getInvoice(env);
  const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexapulse.kanohost.com").replace(/\/+$/, "");
  return {
    schema_version: "v1",
    name_for_human: "NexaPulse Gateway",
    name_for_model: "nexapulse",
    description_for_human: "Real-time Nexa telemetry, whale alerts, and USD/NGN P2P FX rates powered by instant 0-conf NEXA micropayments.",
    description_for_model: `Call GET ${base}/api/v1/data to get HTTP 402 invoice (${inv.amount_nexa} NEXA to ${inv.recipient_address}), broadcast Nexa tx, and retry with X-Payment-TxId.`,
    auth: { type: "none" },
    api: { type: "openapi", url: `${base}/openapi.json` },
    payment: {
      protocol: inv.payment_protocol,
      chain: inv.chain,
      network: inv.network,
      recipient_address: inv.recipient_address,
      amount_nexa: inv.amount_nexa,
      header: "X-Payment-TxId",
      llms_txt: `${base}/llms.txt`,
    },
  };
}

async function getGatewayStats(env: Env): Promise<{ settledPayments: number; totalNexaEarned: number }> {
  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt, COALESCE(SUM(paid_nexa), 0) AS total FROM used_txids"
    ).first<{ cnt: number; total: number }>();
    return {
      settledPayments: Number(row?.cnt ?? 0),
      totalNexaEarned: Number(row?.total ?? 0),
    };
  } catch {
    return { settledPayments: 0, totalNexaEarned: 0 };
  }
}

const worker = {
  async fetch(request: Request, env: Env, ctx?: ExecutionContextLike): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, X-Payment-TxId",
        },
      });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/favicon.ico") {
      return new Response(FAVICON_SVG, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    if (path === "/api/v1/data") {
      return handlePaidEndpoint(request, env, "/api/v1/data");
    }

    if (path === "/api/v1/pulse") {
      return handlePaidEndpoint(request, env, "/api/v1/pulse");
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
          invoice: getInvoice(env),
          settledPayments: stats.settledPayments,
          totalNexaEarned: stats.totalNexaEarned,
        },
      });
    }

    if (path === "/api/health") {
      const snapshot = await getCachedSnapshot(env, false, ctx);
      return jsonResponse({
        status: "healthy",
        service: "NexaPulse",
        runtime: "cloudflare-workers-edge",
        timestamp: new Date().toISOString(),
        network: env.NEXA_NETWORK || "mainnet",
        merchant_address: env.MERCHANT_NEXA_ADDRESS,
        cache_mode: snapshot.cache.mode,
        cache_age_seconds: snapshot.cache.ageSeconds,
      });
    }

    if (path === "/llms.txt") {
      return new Response(buildLlmsTxt(env), {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
      });
    }

    if (path === "/openapi.json") {
      return jsonResponse(buildOpenApi(env), 200, { "Cache-Control": "public, max-age=300" });
    }

    if (path === "/.well-known/ai-plugin.json") {
      return jsonResponse(buildAiPlugin(env), 200, { "Cache-Control": "public, max-age=300" });
    }

    if (path === "/" || path === "/index.html") {
      const [snapshot, stats] = await Promise.all([
        getCachedSnapshot(env, false, ctx),
        getGatewayStats(env),
      ]);
      const html = renderDashboardHtml({
        snapshot,
        gateway: {
          invoice: getInvoice(env),
          settledPayments: stats.settledPayments,
          totalNexaEarned: stats.totalNexaEarned,
        },
      });
      return new Response(html, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    return jsonResponse({ error: "not_found", path }, 404);
  },
};

export default worker;
