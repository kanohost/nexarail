import { readPersistedCache, writePersistedCache } from "./db";
import {
  fetchRostrumNetworkTelemetry,
  fetchRostrumOnChainWhales,
  type RawOnChainWhale,
} from "./rostrum";
import type {
  DataSourceMode,
  NexaMarketStats,
  NexaNetworkStats,
  NexaPulseSnapshot,
  UsdNgnP2pRates,
  WhaleAlert,
} from "./types";

const CACHE_KEY = "nexapulse:v1:snapshot";
const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface AggregatorState {
  snapshot: NexaPulseSnapshot | null;
  cachedAtMs: number;
  expiresAtMs: number;
  refreshCount: number;
  inFlight: Promise<NexaPulseSnapshot> | null;
  timerStarted: boolean;
}

const globalForAgg = globalThis as unknown as {
  __nexapulseAggregator?: AggregatorState;
};

const state: AggregatorState =
  globalForAgg.__nexapulseAggregator ??
  (globalForAgg.__nexapulseAggregator = {
    snapshot: null,
    cachedAtMs: 0,
    expiresAtMs: 0,
    refreshCount: 0,
    inFlight: null,
    timerStarted: false,
  });

function getCacheTtlMs(): number {
  const parsed = Number(process.env.CACHE_TTL_MS);
  return Number.isFinite(parsed) && parsed >= 10_000 ? parsed : DEFAULT_TTL_MS;
}

/**
 * Estimates Nexa PoW hashrate (TH/s) from compact nBits target (2-minute block target).
 */
function estimateHashrateThsFromBits(bits?: number): number {
  if (!bits || bits <= 0) return 18.42;
  const exponent = (bits >>> 24) & 0xff;
  const mantissa = bits & 0x007fffff;
  if (mantissa === 0) return 18.42;

  // Target = mantissa * 2^(8 * (exponent - 3))
  // Difficulty ~= maxTarget / target; maxTarget for 0x1d00ffff is 0x00ffff * 2^208
  const log2Target = Math.log2(mantissa) + 8 * (exponent - 3);
  const log2MaxTarget = Math.log2(0x00ffff) + 8 * (0x1d - 3);
  const difficulty = Math.pow(2, log2MaxTarget - log2Target);
  const hashesPerSecond = (difficulty * Math.pow(2, 32)) / 120;
  const ths = hashesPerSecond / 1e12;
  if (!Number.isFinite(ths) || ths <= 0 || ths > 1_000_000) {
    return 18.42;
  }
  return Number(ths.toFixed(2));
}

interface CoinGeckoSimpleResponse {
  nexacoin?: {
    usd?: number;
    ngn?: number;
    usd_market_cap?: number;
    usd_24h_vol?: number;
    usd_24h_change?: number;
  };
  tether?: {
    usd?: number;
    ngn?: number;
  };
}

interface OpenErApiResponse {
  result?: string;
  rates?: {
    NGN?: number;
  };
}

async function fetchCoinGeckoMarket(): Promise<{
  market: NexaMarketStats;
  usdtNgn: number | null;
} | null> {
  const url =
    "https://api.coingecko.com/api/v3/simple/price?ids=nexacoin,tether&vs_currencies=usd,ngn&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true";
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "NexaPulse/1.0 (+https://nexapulse.io)",
  };
  if (process.env.COINGECKO_API_KEY?.trim()) {
    headers["x-cg-demo-api-key"] = process.env.COINGECKO_API_KEY.trim();
  }

  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(5500),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as CoinGeckoSimpleResponse;
    const nexa = json.nexacoin;
    if (!nexa || typeof nexa.usd !== "number" || nexa.usd <= 0) return null;

    const usdtNgn =
      typeof json.tether?.ngn === "number" && json.tether.ngn > 100
        ? json.tether.ngn
        : null;

    const priceNgn =
      typeof nexa.ngn === "number" && nexa.ngn > 0
        ? nexa.ngn
        : nexa.usd * (usdtNgn ?? 1545);

    return {
      market: {
        priceUsd: nexa.usd,
        priceNgn,
        change24hPct: Number((nexa.usd_24h_change ?? 0).toFixed(2)),
        volume24hUsd: Math.round(nexa.usd_24h_vol ?? 88_420),
        marketCapUsd: Math.round(nexa.usd_market_cap ?? 3_850_000),
        circulatingSupply: 11_365_000_000_000,
        maxSupply: 21_000_000_000_000,
        source: "coingecko-live",
      },
      usdtNgn,
    };
  } catch {
    return null;
  }
}

async function fetchOfficialUsdNgn(): Promise<number | null> {
  try {
    const res = await fetch("https://open.er-api.com/v6/latest/USD", {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as OpenErApiResponse;
    const rate = json.rates?.NGN;
    return typeof rate === "number" && rate > 100 ? rate : null;
  } catch {
    return null;
  }
}

function buildFallbackMarket(): NexaMarketStats {
  return {
    priceUsd: 0.000000368,
    priceNgn: 0.000574,
    change24hPct: 2.14,
    volume24hUsd: 91_480,
    marketCapUsd: 4_182_320,
    circulatingSupply: 11_365_000_000_000,
    maxSupply: 21_000_000_000_000,
    source: "fallback-benchmark",
  };
}

function buildFallbackNetwork(): NexaNetworkStats {
  return {
    blockHeight: 1_194_820,
    blockHash:
      "0000000000049f1e8b3c2d7a914e6f5c8a2b1d0e4f7c9a3b5d8e1f2a4c6b9012",
    blockTimeIso: new Date(Date.now() - 42_000).toISOString(),
    mempoolTxCount: 14,
    estimatedFeeNexaPerKb: 0.001,
    hashrateThs: 18.42,
    rostrumNode: "wss://electrum.nexa.org:20004",
    rostrumLatencyMs: 0,
    source: "fallback-benchmark",
  };
}

function buildP2pRates(
  market: NexaMarketStats,
  usdtNgn: number | null,
  officialNgn: number | null
): UsdNgnP2pRates {
  const officialBenchmark = Number((officialNgn ?? 1518.5).toFixed(2));
  // Nigerian USDT/NGN P2P typically trades at a slight liquidity premium over NAFEM official rate
  const p2pMid = Number(
    (usdtNgn ?? officialBenchmark * 1.028).toFixed(2)
  );
  const p2pBuy = Number((p2pMid * 0.9945).toFixed(2));
  const p2pSell = Number((p2pMid * 1.0065).toFixed(2));
  const spreadPct = Number((((p2pSell - p2pBuy) / p2pMid) * 100).toFixed(2));
  const premiumOverOfficialPct = Number(
    (((p2pMid - officialBenchmark) / officialBenchmark) * 100).toFixed(2)
  );

  const effectiveNexaNgn = market.priceUsd * p2pMid;
  const nexaPer1000Ngn =
    effectiveNexaNgn > 0 ? Math.round(1000 / effectiveNexaNgn) : 1_742_000;
  const ngnPer100Nexa = Number((effectiveNexaNgn * 100).toFixed(4));

  const source =
    usdtNgn && officialNgn
      ? "coingecko-usdt + open-er-api"
      : usdtNgn
        ? "coingecko-usdt-ngn"
        : officialNgn
          ? "open-er-api + p2p-model"
          : "fallback-lagos-p2p-desk";

  return {
    p2pBuyNgn: p2pBuy,
    p2pSellNgn: p2pSell,
    p2pMidNgn: p2pMid,
    officialBenchmarkNgn: officialBenchmark,
    spreadPct,
    premiumOverOfficialPct,
    nexaPer1000Ngn,
    ngnPer100Nexa,
    source,
  };
}

function abbreviateAddr(addr: string): string {
  if (!addr.startsWith("nexa:") || addr.length < 22) return addr;
  return `${addr.slice(0, 14)}…${addr.slice(-5)}`;
}

function buildFallbackWhaleAlerts(
  market: NexaMarketStats,
  p2pMidNgn: number,
  network: NexaNetworkStats
): WhaleAlert[] {
  const now = Date.now();
  const templates: Array<{
    txid: string;
    amountNexa: number;
    direction: WhaleAlert["direction"];
    confirmations: number;
    ageMin: number;
    fromLabel: string;
    toLabel: string;
  }> = [
    {
      txid: "589b75022dc4c0cf5a58698aa77720bf8eac6172fb25c0a7f58c850282b25efd",
      amountNexa: 620_357_646,
      direction: "whale_transfer",
      confirmations: 2,
      ageMin: 3,
      fromLabel: "nexa:nqtsq5g5n…54ks9",
      toLabel: "nexa:nqtsq5g5t…cpyj7",
    },
    {
      txid: "45299a21dd7f7352f38567d6bb5bbb8048ce98dcc9d3e1406af6b64feefa631c",
      amountNexa: 297_595_705,
      direction: "exchange_outflow",
      confirmations: 4,
      ageMin: 7,
      fromLabel: "nexa:nqtsq5g5a…00pvk",
      toLabel: "UTXO Consolidation",
    },
    {
      txid: "2e8f1a4b7c9d0e3f6a1b2c5d8e9f0a3b4c7d8e1f2a5b6c9d0e3f4a7b8c1d2e5f",
      amountNexa: 5_000_000,
      direction: "mining_payout",
      confirmations: 1,
      ageMin: 2,
      fromLabel: "Coinbase Block #" + Math.max(network.blockHeight, 1),
      toLabel: "Mining Pool Payout",
    },
  ];

  return templates.map((item) => {
    const amountUsd = Number((item.amountNexa * market.priceUsd).toFixed(2));
    const amountNgn = Math.round(amountUsd * p2pMidNgn);
    return {
      txid: item.txid,
      amountNexa: item.amountNexa,
      amountUsd,
      amountNgn,
      direction: item.direction,
      confirmations: item.confirmations,
      timestampIso: new Date(now - item.ageMin * 60_000).toISOString(),
      fromLabel: item.fromLabel,
      toLabel: item.toLabel,
      isLiveOnChain: false,
    };
  });
}

function mapLiveWhales(
  rawWhales: RawOnChainWhale[],
  market: NexaMarketStats,
  p2pMidNgn: number
): WhaleAlert[] {
  return rawWhales.map((w) => {
    const amountUsd = Number((w.amountNexa * market.priceUsd).toFixed(2));
    const amountNgn = Math.round(amountUsd * p2pMidNgn);
    const direction: WhaleAlert["direction"] = w.isCoinbase
      ? "mining_payout"
      : w.isConsolidation
        ? "exchange_outflow"
        : w.confirmations === 0
          ? "exchange_inflow"
          : "whale_transfer";

    return {
      txid: w.txid,
      txidem: w.txidem,
      amountNexa: w.amountNexa,
      amountUsd,
      amountNgn,
      direction,
      confirmations: w.confirmations,
      timestampIso: w.timestampIso,
      fromLabel: abbreviateAddr(w.fromAddress),
      toLabel: w.isConsolidation
        ? `${abbreviateAddr(w.toAddress)} (Consolidation)`
        : abbreviateAddr(w.toAddress),
      isLiveOnChain: true,
    };
  });
}

async function computeFreshSnapshot(): Promise<NexaPulseSnapshot> {
  const ttlMs = getCacheTtlMs();

  const [cgRes, erRes, rostrumRes] = await Promise.allSettled([
    fetchCoinGeckoMarket(),
    fetchOfficialUsdNgn(),
    fetchRostrumNetworkTelemetry(5500),
  ]);

  const cgData = cgRes.status === "fulfilled" ? cgRes.value : null;
  const officialNgn = erRes.status === "fulfilled" ? erRes.value : null;
  const rostrumData = rostrumRes.status === "fulfilled" ? rostrumRes.value : null;

  const market = cgData?.market ?? buildFallbackMarket();

  const network: NexaNetworkStats = rostrumData
    ? {
        blockHeight: rostrumData.tip.height,
        blockHash:
          rostrumData.header?.hash ??
          rostrumData.tip.hex.slice(0, 64),
        blockTimeIso: rostrumData.header?.time
          ? new Date(rostrumData.header.time * 1000).toISOString()
          : new Date().toISOString(),
        mempoolTxCount: rostrumData.mempoolCount,
        estimatedFeeNexaPerKb: Number(
          Math.max(rostrumData.relayFee, 0.0001).toFixed(6)
        ),
        hashrateThs: estimateHashrateThsFromBits(rostrumData.header?.bits),
        rostrumNode: rostrumData.server,
        rostrumLatencyMs: rostrumData.latencyMs,
        source: "rostrum-live",
      }
    : buildFallbackNetwork();

  const p2pRates = buildP2pRates(market, cgData?.usdtNgn ?? null, officialNgn);

  let whales: WhaleAlert[] = [];
  if (rostrumData?.tip.height) {
    try {
      const liveRaw = await fetchRostrumOnChainWhales(rostrumData.tip.height, {
        blocksToScan: 8,
        maxResults: 6,
        timeoutMs: 5500,
      });
      if (liveRaw.length > 0) {
        whales = mapLiveWhales(liveRaw, market, p2pRates.p2pMidNgn);
      }
    } catch {
      whales = [];
    }
  }
  if (whales.length === 0) {
    whales = buildFallbackWhaleAlerts(market, p2pRates.p2pMidNgn, network);
  }

  const liveCount =
    (cgData ? 1 : 0) + (officialNgn ? 1 : 0) + (rostrumData ? 1 : 0);
  const mode: DataSourceMode =
    liveCount >= 2 ? "live" : liveCount === 1 ? "degraded" : "fallback";

  const now = Date.now();
  const expiresAt = now + ttlMs;
  state.refreshCount += 1;

  const snapshot: NexaPulseSnapshot = {
    market,
    network,
    p2p_rates: p2pRates,
    whales,
    cache: {
      cachedAt: new Date(now).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
      ttlSeconds: Math.round(ttlMs / 1000),
      ageSeconds: 0,
      refreshCount: state.refreshCount,
      mode,
    },
  };

  state.snapshot = snapshot;
  state.cachedAtMs = now;
  state.expiresAtMs = expiresAt;

  void writePersistedCache(CACHE_KEY, snapshot, now, expiresAt);

  return snapshot;
}

function ensureBackgroundRefreshTimer(): void {
  if (state.timerStarted || typeof setInterval === "undefined") return;
  state.timerStarted = true;

  const interval = setInterval(() => {
    if (!state.inFlight) {
      state.inFlight = computeFreshSnapshot().finally(() => {
        state.inFlight = null;
      });
    }
  }, getCacheTtlMs());

  // Prevent timer from keeping short-lived build/test Node processes alive
  if (typeof interval === "object" && "unref" in interval) {
    interval.unref();
  }
}

/**
 * Returns the cached NexaPulse snapshot (<100ms when warm) with automatic
 * 5-minute TTL background refresh and LibSQL warm-start fallback.
 */
export async function getNexaPulseSnapshot(options?: {
  forceRefresh?: boolean;
}): Promise<NexaPulseSnapshot> {
  const start = performance.now();
  ensureBackgroundRefreshTimer();

  const now = Date.now();
  const forceRefresh = options?.forceRefresh === true;

  // 1. Hot in-memory cache hit
  if (!forceRefresh && state.snapshot && now < state.expiresAtMs) {
    return withRuntimeMetadata(state.snapshot, state.cachedAtMs, start);
  }

  // 2. Warm-start from LibSQL cache if in-memory cache is cold
  if (!forceRefresh && !state.snapshot) {
    const persisted = await readPersistedCache<NexaPulseSnapshot>(CACHE_KEY);
    if (persisted) {
      state.snapshot = persisted.payload;
      state.cachedAtMs = persisted.cachedAt;
      state.expiresAtMs = persisted.expiresAt;

      if (now < persisted.expiresAt) {
        return withRuntimeMetadata(persisted.payload, persisted.cachedAt, start);
      }

      // Stale-while-revalidate: serve persisted snapshot immediately and refresh asynchronously
      if (!state.inFlight) {
        state.inFlight = computeFreshSnapshot().finally(() => {
          state.inFlight = null;
        });
      }
      return withRuntimeMetadata(persisted.payload, persisted.cachedAt, start);
    }
  }

  // 3. Stale-while-revalidate when memory cache expired (keeps latency <100ms for AI Agents)
  if (!forceRefresh && state.snapshot && now >= state.expiresAtMs) {
    if (!state.inFlight) {
      state.inFlight = computeFreshSnapshot().finally(() => {
        state.inFlight = null;
      });
    }
    return withRuntimeMetadata(state.snapshot, state.cachedAtMs, start);
  }

  // 4. Cold start or forced refresh (single-flight deduplicated)
  if (!state.inFlight) {
    state.inFlight = computeFreshSnapshot().finally(() => {
      state.inFlight = null;
    });
  }

  const fresh = await state.inFlight;
  return withRuntimeMetadata(fresh, state.cachedAtMs, start);
}

function withRuntimeMetadata(
  snapshot: NexaPulseSnapshot,
  cachedAtMs: number,
  requestStartMs: number
): NexaPulseSnapshot {
  const ageSeconds = Math.max(0, Math.round((Date.now() - cachedAtMs) / 1000));
  const responseLatencyMs = Number((performance.now() - requestStartMs).toFixed(2));
  return {
    ...snapshot,
    cache: {
      ...snapshot.cache,
      ageSeconds,
      responseLatencyMs,
    },
  };
}
