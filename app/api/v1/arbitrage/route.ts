import { NextRequest, NextResponse } from "next/server";
import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { withNexa402 } from "@/lib/nexa402";
import type { PaymentVerificationReceipt } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function handleArbitrageRequest(
  _req: NextRequest,
  receipt: PaymentVerificationReceipt
): Promise<NextResponse> {
  const snapshot = await getNexaPulseSnapshot();

  return NextResponse.json(
    {
      status: "ok",
      service: "NexaPulse",
      version: "3.0.0",
      feed: "multi_exchange_arbitrage",
      payment_receipt: receipt,
      data: {
        arbitrage: snapshot.arbitrage,
        spot_usd: snapshot.market.priceUsd,
        spot_btc: snapshot.market.priceBtc,
        cache: snapshot.cache,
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

export const GET = withNexa402("/api/v1/arbitrage", handleArbitrageRequest);
