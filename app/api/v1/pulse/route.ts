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
      version: "1.0.0",
      payment_receipt: receipt,
      data: snapshot,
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
