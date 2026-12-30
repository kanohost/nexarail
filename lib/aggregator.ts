import { fetchMultiExchangeArbitrage } from "./arbitrage";
import {
  readPersistedCache,
  upsertAndListRecentWhales,
  writePersistedCache,
} from "./db";
import {
  fetchRostrumNetworkTelemetry,
  fetchRostrumOnChainIntel,
  type RawOnChainWhale,
  type RawTokenActivity,
} from "./rostrum";
import type {
  ArbitrageSummary,
  BlockThroughputStats,
  DataSourceMode,
  MempoolTelemetry,
  NexaMarketStats,
  NexaNetworkStats,
  NexaPulseSnapshot,
  RecentBlockSummary,
  RostrumVerboseHeader,
  TokenFeedSummary,
  WhaleAlert,
} from "./types";
import { dispatchWebhookAlerts } from "./webhooks";

const CACHE_KEY = "nexapulse:v5:global";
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
 * Computes PoW difficulty and estimated network hashrate (TH/s) from compact nBits
 * using Nexa's 2-minute target block interval.
 */
function computeDifficultyAndHashrate(bits?: number): {
  difficulty: number;
  hashrateThs: number;
} {
  if (!bits || bits <= 0) {
    return { difficulty: 0.51, hashrateThs: 18.42 };
  }
  const exponent = (bits >>> 24) & 0xff;
  const mantissa = bits & 0x007fffff;
  if (mantissa === 0) {
    return { difficulty: 0.51, hashrateThs: 18.42 };
  }

  const log2Target = Math.log2(mantissa) + 8 * (exponent - 3);
  const log2MaxTarget = Math.log2(0x00ffff) + 8 * (0x1d - 3);
  const difficulty = Math.pow(2, log2MaxTarget - log2Target);
  const hashesPerSecond = (difficulty * Math.pow(2, 32)) / 120;
  const ths = hashesPerSecond / 1e12;
  if (!Number.isFinite(ths) || ths <= 0 || ths > 1_000_000) {
    return { difficulty: 0.51, hashrateThs: 18.42 };
  }
  return {
    difficulty: Number(difficulty.toFixed(4)),
    hashrateThs: Number(ths.toFixed(2)),
  };
}

interface CoinGeckoGlobalResponse {
  nexacoin?: {
    usd?: number;
    btc?: number;
    usd_market_cap?: number;
    usd_24h_vol?: number;
    usd_24h_change?: number;
    btc_24h_change?: number;
  };
}

async function fetchCoinPaprikaMarket(): Promise<NexaMarketStats | null> {
  try {
    const res = await fetch(
      "https://api.coinpaprika.com/v1/tickers/nexa-nexa?quotes=USD,BTC",
      {
        headers: {
          Accept: "application/json",
          "User-Agent": "NexaRail/2.0 (+https://nexarail.kanohost.uk)",
        },
        signal: AbortSignal.timeout(5000),
        cache: "no-store",
      }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      quotes?: {
        USD?: {
          price?: number;
          volume_24h?: number;
          market_cap?: number;
          percent_change_24h?: number;
        };
        BTC?: {
          price?: number;
          percent_change_24h?: number;
        };
      };
    };
    const usd = json.quotes?.USD;
    if (!usd || typeof usd.price !== "number" || usd.price <= 0) return null;
    return {
      priceUsd: usd.price,
      priceBtc: typeof json.quotes?.BTC?.price === "number" ? json.quotes.BTC.price : 0,
      change24hPct: Number((usd.percent_change_24h ?? 0).toFixed(2)),
      change24hBtcPct: Number((json.quotes?.BTC?.percent_change_24h ?? 0).toFixed(2)),
      volume24hUsd: Math.round(usd.volume_24h ?? 67_000),
      marketCapUsd: Math.round(usd.market_cap ?? 3_560_000),
      circulatingSupply: 11_365_000_000_000,
      maxSupply: 21_000_000_000_000,
      source: "coinpaprika-live",
    };
  } catch {
    return null;
  }
}

async function fetchCoinGeckoMarket(): Promise<NexaMarketStats | null> {
  const url =
    "https://api.coingecko.com/api/v3/simple/price?ids=nexacoin&vs_currencies=usd,btc&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true";
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "NexaRail/2.0 (+https://nexarail.kanohost.uk)",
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
    if (res.ok) {
      const json = (await res.json()) as CoinGeckoGlobalResponse;
      const nexa = json.nexacoin;
      if (nexa && typeof nexa.usd === "number" && nexa.usd > 0) {
        return {
          priceUsd: nexa.usd,
          priceBtc: typeof nexa.btc === "number" ? nexa.btc : 0,
          change24hPct: Number((nexa.usd_24h_change ?? 0).toFixed(2)),
          change24hBtcPct: Number((nexa.btc_24h_change ?? 0).toFixed(2)),
          volume24hUsd: Math.round(nexa.usd_24h_vol ?? 95_000),
          marketCapUsd: Math.round(nexa.usd_market_cap ?? 3_560_000),
          circulatingSupply: 11_365_000_000_000,
          maxSupply: 21_000_000_000_000,
          source: "coingecko-live",
        };
      }
    }
  } catch {
    // Fall through to CoinPaprika
  }
  return fetchCoinPaprikaMarket();
}

function buildFallbackMarket(): NexaMarketStats {
  return {
    priceUsd: 0.000000314,
    priceBtc: 0.00000000000646,
    change24hPct: -11.89,
    change24hBtcPct: -11.61,
    volume24hUsd: 101_838,
    marketCapUsd: 3_566_747,
    circulatingSupply: 11_365_000_000_000,
    maxSupply: 21_000_000_000_000,
    source: "fallback-benchmark",
  };
}

function abbreviateAddr(addr: string): string {
  if (!addr.startsWith("nexa:") || addr.length < 22) return addr;
  return `${addr.slice(0, 14)}…${addr.slice(-5)}`;
}

function mapRecentBlocks(headers: RostrumVerboseHeader[]): RecentBlockSummary[] {
  return [...headers]
    .sort((a, b) => b.height - a.height)
    .map((h) => ({
      height: h.height,
      hash: h.hash,
      timeIso: new Date((h.time || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
      txCount: Number(h.txcount ?? 1),
      sizeBytes: Number(h.size ?? 250),
    }));
}

function computeBlockStats(
  recentBlocks: RecentBlockSummary[],
  tipHeader: RostrumVerboseHeader | null,
  difficulty: number
): BlockThroughputStats {
  if (recentBlocks.length === 0) {
    return {
      blocksSampled: 0,
      avgBlockTimeSec: 120,
      avgTxPerBlock: 1,
      txsInWindow: 0,
      avgBlockSizeBytes: 256,
      totalBytesInWindow: 0,
      difficulty,
      chainworkPrefix: tipHeader?.chainwork?.replace(/^0+/, "").slice(0, 10) || "0",
    };
  }

  const txsInWindow = recentBlocks.reduce((acc, b) => acc + b.txCount, 0);
  const totalBytesInWindow = recentBlocks.reduce((acc, b) => acc + b.sizeBytes, 0);

  let avgBlockTimeSec = 120;
  if (recentBlocks.length >= 2) {
    const newestMs = new Date(recentBlocks[0].timeIso).getTime();
    const oldestMs = new Date(recentBlocks[recentBlocks.length - 1].timeIso).getTime();
    const spanSec = Math.max(0, (newestMs - oldestMs) / 1000);
    if (spanSec > 0) {
      avgBlockTimeSec = Number((spanSec / (recentBlocks.length - 1)).toFixed(1));
    }
  }

  return {
    blocksSampled: recentBlocks.length,
    avgBlockTimeSec,
    avgTxPerBlock: Number((txsInWindow / recentBlocks.length).toFixed(1)),
    txsInWindow,
    avgBlockSizeBytes: Math.round(totalBytesInWindow / recentBlocks.length),
    totalBytesInWindow,
    difficulty,
    chainworkPrefix: tipHeader?.chainwork?.replace(/^0+/, "").slice(0, 12) || "0",
  };
}

function buildFallbackWhaleAlerts(
  market: NexaMarketStats,
  blockHeight: number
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
      direction: "consolidation",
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
      fromLabel: `Coinbase Block #${Math.max(blockHeight, 1)}`,
      toLabel: "Mining Pool Payout",
    },
  ];

  return templates.map((item) => ({
    txid: item.txid,
    amountNexa: item.amountNexa,
    amountUsd: Number((item.amountNexa * market.priceUsd).toFixed(2)),
    direction: item.direction,
    confirmations: item.confirmations,
    timestampIso: new Date(now - item.ageMin * 60_000).toISOString(),
    fromLabel: item.fromLabel,
    toLabel: item.toLabel,
    isLiveOnChain: false,
  }));
}

const TRUE_WHALE_MIN_NEXA = 100_000_000;

function mapLiveWhales(rawWhales: RawOnChainWhale[], market: NexaMarketStats): WhaleAlert[] {
  return rawWhales.map((w) => {
    const amountUsd = Number((w.amountNexa * market.priceUsd).toFixed(2));
    const direction: WhaleAlert["direction"] = w.isCoinbase
      ? "mining_payout"
      : w.isConsolidation
        ? "consolidation"
        : w.confirmations === 0
          ? "mempool_0conf"
          : w.amountNexa >= TRUE_WHALE_MIN_NEXA
            ? "whale_transfer"
            : "utxo_flow";

    return {
      txid: w.txid,
      txidem: w.txidem,
      amountNexa: w.amountNexa,
      amountUsd,
      sizeBytes: w.sizeBytes,
      direction,
      confirmations: w.confirmations,
      height: w.height,
      timestampIso: w.timestampIso,
      fromLabel: abbreviateAddr(w.fromAddress),
      toLabel: w.isConsolidation
        ? `${abbreviateAddr(w.toAddress)} (Self)`
        : abbreviateAddr(w.toAddress),
      isLiveOnChain: true,
    };
  });
}

function mapTokenFeed(
  scannedBlocks: number,
  scannedTxs: number,
  rawTokens: RawTokenActivity[],
  source: string
): TokenFeedSummary {
  const uniqueIds = new Set(rawTokens.map((t) => t.tokenIdHex));
  return {
    scannedBlocks,
    scannedTxs,
    activeTokenCount: uniqueIds.size,
    items: rawTokens,
    source,
  };
}

async function computeFreshSnapshot(): Promise<NexaPulseSnapshot> {
  const ttlMs = getCacheTtlMs();

  const [cgRes, rostrumRes, arbRes] = await Promise.allSettled([
    fetchCoinGeckoMarket(),
    fetchRostrumNetworkTelemetry(5500),
    fetchMultiExchangeArbitrage(),
  ]);

  const cgData = cgRes.status === "fulfilled" ? cgRes.value : null;
  const rostrumData = rostrumRes.status === "fulfilled" ? rostrumRes.value : null;
  const arbitrage: ArbitrageSummary =
    arbRes.status === "fulfilled"
      ? arbRes.value
      : {
          venues: [],
          bestBuy: null,
          bestSell: null,
          grossSpreadPct: 0,
          profitPer1000Usd: 0,
          executable: false,
          updatedAt: new Date().toISOString(),
        };

  const market = cgData ?? buildFallbackMarket();
  const { difficulty, hashrateThs } = computeDifficultyAndHashrate(
    rostrumData?.header?.bits
  );

  let recentBlocks: RecentBlockSummary[] = [];
  let whales: WhaleAlert[] = [];
  let mempoolTxids: string[] = [];
  let feeHistogram: Array<[number, number]> = [];
  let tokens: TokenFeedSummary = {
    scannedBlocks: 0,
    scannedTxs: 0,
    activeTokenCount: 0,
    items: [],
    source: "rostrum-token-scanner",
  };
  let tipHeader: RostrumVerboseHeader | null = rostrumData?.header ?? null;

  if (rostrumData?.tip.height) {
    try {
      const intel = await fetchRostrumOnChainIntel(rostrumData.tip.height, {
        blocksToScan: 10,
        maxWhales: 6,
        timeoutMs: 6000,
      });
      recentBlocks = mapRecentBlocks(intel.recentHeaders);
      if (intel.recentHeaders.length > 0 && !tipHeader) {
        tipHeader = intel.recentHeaders[0];
      }
      mempoolTxids = intel.mempoolTxids.slice(0, 12);
      feeHistogram = intel.feeHistogram;
      if (intel.whales.length > 0) {
        whales = mapLiveWhales(intel.whales, market);
      }
      tokens = mapTokenFeed(
        intel.scannedBlocks,
        intel.scannedTxs,
        intel.tokens,
        "rostrum-live-groups"
      );
    } catch {
      // Fallback below
    }
  }

  const blockStats = computeBlockStats(recentBlocks, tipHeader, difficulty);
  const relayFee = Number(Math.max(rostrumData?.relayFee ?? 0.0001, 0.0001).toFixed(6));

  const network: NexaNetworkStats = rostrumData
    ? {
        blockHeight: rostrumData.tip.height,
        blockHash: rostrumData.header?.hash ?? rostrumData.tip.hex.slice(0, 64),
        blockTimeIso: rostrumData.header?.time
          ? new Date(rostrumData.header.time * 1000).toISOString()
          : new Date().toISOString(),
        mempoolTxCount: rostrumData.mempoolCount,
        estimatedFeeNexaPerKb: relayFee,
        hashrateThs,
        difficulty,
        avgBlockTimeSec: blockStats.avgBlockTimeSec,
        avgTxPerBlock: blockStats.avgTxPerBlock,
        rostrumNode: rostrumData.server,
        rostrumLatencyMs: rostrumData.latencyMs,
        source: "rostrum-live",
      }
    : {
        blockHeight: 1_223_345,
        blockHash:
          "de13a0a635ffd599ccdf2794a23c1cdeb95b26c9f9bdb2bb225801ecb560e2af",
        blockTimeIso: new Date(Date.now() - 42_000).toISOString(),
        mempoolTxCount: 0,
        estimatedFeeNexaPerKb: 0.001,
        hashrateThs: 18.42,
        difficulty: 0.51,
        avgBlockTimeSec: 120,
        avgTxPerBlock: 3.2,
        rostrumNode: "wss://electrum.nexa.org:20004",
        rostrumLatencyMs: 0,
        source: "fallback-benchmark",
      };

  const velocityTxsPerMin =
    blockStats.avgBlockTimeSec > 0
      ? Number(((blockStats.avgTxPerBlock / blockStats.avgBlockTimeSec) * 60).toFixed(2))
      : 0;

  const mempool: MempoolTelemetry = {
    txCount: network.mempoolTxCount,
    txids: mempoolTxids,
    relayFeeNexaPerKb: relayFee,
    feeHistogram,
    velocityTxsPerMin,
    estimatedConfirmBlocks: network.mempoolTxCount > 40 ? 2 : 1,
  };

  const persistedWhales = await upsertAndListRecentWhales(
    whales,
    network.blockHeight,
    market.priceUsd,
    TRUE_WHALE_MIN_NEXA
  );
  if (persistedWhales.length > 0) {
    whales = persistedWhales;
  } else if (whales.length === 0) {
    whales = buildFallbackWhaleAlerts(market, network.blockHeight);
  }

  const liveCount = (cgData ? 1 : 0) + (rostrumData ? 1 : 0);
  const mode: DataSourceMode =
    liveCount === 2 ? "live" : liveCount === 1 ? "degraded" : "fallback";

  const now = Date.now();
  const expiresAt = now + ttlMs;
  state.refreshCount += 1;

  const snapshot: NexaPulseSnapshot = {
    market,
    network,
    mempool,
    blockStats,
    recentBlocks,
    whales,
    tokens,
    arbitrage,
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
  void dispatchWebhookAlerts(whales, tokens.items);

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

  if (typeof interval === "object" && "unref" in interval) {
    interval.unref();
  }
}

export async function getNexaPulseSnapshot(options?: {
  forceRefresh?: boolean;
}): Promise<NexaPulseSnapshot> {
  const start = performance.now();
  ensureBackgroundRefreshTimer();

  const now = Date.now();
  const requestedForce = options?.forceRefresh === true;
  const forceRefresh =
    requestedForce && (!state.snapshot || now - state.cachedAtMs >= 30_000);

  if (!forceRefresh && state.snapshot && now < state.expiresAtMs) {
    return withRuntimeMetadata(state.snapshot, state.cachedAtMs, start);
  }

  if (!forceRefresh && !state.snapshot) {
    const persisted = await readPersistedCache<NexaPulseSnapshot>(CACHE_KEY);
    if (persisted) {
      state.snapshot = persisted.payload;
      state.cachedAtMs = persisted.cachedAt;
      state.expiresAtMs = persisted.expiresAt;

      if (now < persisted.expiresAt) {
        return withRuntimeMetadata(persisted.payload, persisted.cachedAt, start);
      }

      if (!state.inFlight) {
        state.inFlight = computeFreshSnapshot().finally(() => {
          state.inFlight = null;
        });
      }
      return withRuntimeMetadata(persisted.payload, persisted.cachedAt, start);
    }
  }

  if (!forceRefresh && state.snapshot && now >= state.expiresAtMs) {
    if (!state.inFlight) {
      state.inFlight = computeFreshSnapshot().finally(() => {
        state.inFlight = null;
      });
    }
    return withRuntimeMetadata(state.snapshot, state.cachedAtMs, start);
  }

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
