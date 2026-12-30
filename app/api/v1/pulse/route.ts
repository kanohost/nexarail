import { NextRequest, NextResponse } from "next/server";
import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { withNexa402 } from "@/lib/nexa402";
import type { PaymentVerificationReceipt } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function handlePaidPulseRequest(
  _req: NextRequest,
  receipt: PaymentVerificationReceipt
): Promise<NextResponse> {
  const snapshot = await getNexaPulseSnapshot();

  return NextResponse.json(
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
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-Payment-Verified": "true",
        "X-Payment-TxId": receipt.txid,
        "X-Payment-Confirmations": String(receipt.confirmations),
        "X-Cache-Age-Seconds": String(snapshot.cache.ageSeconds),
      },
    }
  );
}

export const GET = withNexa402("/api/v1/pulse", handlePaidPulseRequest);
