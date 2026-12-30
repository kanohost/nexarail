import type { ArbitrageSummary, ExchangeQuote } from "./types";

async function fetchMexcQuote(): Promise<ExchangeQuote | null> {
  try {
    const [bookRes, dayRes] = await Promise.all([
      fetch("https://api.mexc.com/api/v3/ticker/bookTicker?symbol=NEXAUSDT", {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(4500),
        cache: "no-store",
      }),
      fetch("https://api.mexc.com/api/v3/ticker/24hr?symbol=NEXAUSDT", {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(4500),
        cache: "no-store",
      }),
    ]);
    if (!bookRes.ok) return null;
    const book = (await bookRes.json()) as { bidPrice?: string; askPrice?: string };
    const day = dayRes.ok
      ? ((await dayRes.json()) as { lastPrice?: string; quoteVolume?: string })
      : null;

    const bid = Number(book.bidPrice);
    const ask = Number(book.askPrice);
    const last = Number(day?.lastPrice || (bid + ask) / 2);
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) {
      return null;
    }

    const spreadPct = Number((((ask - bid) / ask) * 100).toFixed(3));
    return {
      exchange: "MEXC",
      pair: "NEXA/USDT",
      bid,
      ask,
      last: Number.isFinite(last) && last > 0 ? last : (bid + ask) / 2,
      spreadPct,
      volume24hUsd: Math.round(Number(day?.quoteVolume || 65_000)),
      source: "mexc-orderbook",
    };
  } catch {
    return null;
  }
}

async function fetchNonKycQuote(): Promise<ExchangeQuote | null> {
  try {
    const res = await fetch(
      "https://api.nonkyc.io/api/v2/market/getbysymbol/NEXA_USDT",
      {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(4500),
        cache: "no-store",
      }
    );
    if (!res.ok) return null;
    const j = (await res.json()) as {
      lastPrice?: string;
      bestBid?: string;
      bestAsk?: string;
      volumeUsdNumber?: number;
      spreadPercent?: string;
    };
    const bid = Number(j.bestBid);
    const ask = Number(j.bestAsk);
    const last = Number(j.lastPrice || (bid + ask) / 2);
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) {
      return null;
    }
    const spreadPct = Number((((ask - bid) / ask) * 100).toFixed(3));
    return {
      exchange: "NonKYC",
      pair: "NEXA/USDT",
      bid,
      ask,
      last: Number.isFinite(last) && last > 0 ? last : (bid + ask) / 2,
      spreadPct,
      volume24hUsd: Math.round(Number(j.volumeUsdNumber || 0)),
      source: "nonkyc-orderbook",
    };
  } catch {
    return null;
  }
}

async function fetchCoinPaprikaMarkets(): Promise<ExchangeQuote[]> {
  try {
    const res = await fetch(
      "https://api.coinpaprika.com/v1/coins/nexa-nexa/markets?quotes=USD",
      {
        headers: { Accept: "application/json", "User-Agent": "NexaPulse/3.0" },
        signal: AbortSignal.timeout(4500),
        cache: "no-store",
      }
    );
    if (!res.ok) return [];
    const list = (await res.json()) as Array<{
      exchange_name?: string;
      pair?: string;
      quotes?: { USD?: { price?: number; volume_24h?: number } };
    }>;
    if (!Array.isArray(list)) return [];

    const out: ExchangeQuote[] = [];
    for (const m of list.slice(0, 8)) {
      const price = Number(m.quotes?.USD?.price);
      if (!Number.isFinite(price) || price <= 0 || !m.exchange_name) continue;
      // Use tight 0.15% synthetic half-spread around reported market price for venues without direct L1 book
      const bid = Number((price * 0.9985).toPrecision(6));
      const ask = Number((price * 1.0015).toPrecision(6));
      out.push({
        exchange: m.exchange_name.replace(/\.io$/i, ""),
        pair: m.pair || "NEXA/USDT",
        bid,
        ask,
        last: price,
        spreadPct: 0.3,
        volume24hUsd: Math.round(Number(m.quotes?.USD?.volume_24h || 0)),
        source: "coinpaprika-index",
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchMultiExchangeArbitrage(): Promise<ArbitrageSummary> {
  const [mexcRes, nonKycRes, cpRes] = await Promise.allSettled([
    fetchMexcQuote(),
    fetchNonKycQuote(),
    fetchCoinPaprikaMarkets(),
  ]);

  const byKey = new Map<string, ExchangeQuote>();
  const directQuotes = [
    mexcRes.status === "fulfilled" ? mexcRes.value : null,
    nonKycRes.status === "fulfilled" ? nonKycRes.value : null,
  ].filter((q): q is ExchangeQuote => q !== null);

  for (const q of directQuotes) {
    byKey.set(q.exchange.toLowerCase(), q);
  }

  const cpQuotes = cpRes.status === "fulfilled" ? cpRes.value : [];
  for (const q of cpQuotes) {
    const key = q.exchange.toLowerCase();
    if (!byKey.has(key)) {
      byKey.set(key, q);
    }
  }

  const venues = Array.from(byKey.values()).sort(
    (a, b) => b.volume24hUsd - a.volume24hUsd
  );

  if (venues.length === 0) {
    return {
      venues: [],
      bestBuy: null,
      bestSell: null,
      grossSpreadPct: 0,
      profitPer1000Usd: 0,
      executable: false,
      updatedAt: new Date().toISOString(),
    };
  }

  let bestBuyVenue = venues[0];
  let bestSellVenue = venues[0];
  for (const v of venues) {
    if (v.ask < bestBuyVenue.ask) bestBuyVenue = v;
    if (v.bid > bestSellVenue.bid) bestSellVenue = v;
  }

  const grossSpreadPct =
    bestBuyVenue.ask > 0
      ? Number(
          (((bestSellVenue.bid - bestBuyVenue.ask) / bestBuyVenue.ask) * 100).toFixed(2)
        )
      : 0;
  const profitPer1000Usd = Number(((grossSpreadPct / 100) * 1000).toFixed(2));

  return {
    venues,
    bestBuy: { exchange: bestBuyVenue.exchange, ask: bestBuyVenue.ask },
    bestSell: { exchange: bestSellVenue.exchange, bid: bestSellVenue.bid },
    grossSpreadPct,
    profitPer1000Usd,
    executable:
      bestBuyVenue.exchange !== bestSellVenue.exchange && grossSpreadPct > 0.25,
    updatedAt: new Date().toISOString(),
  };
}
