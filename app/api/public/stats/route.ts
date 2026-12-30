import { NextRequest, NextResponse } from "next/server";
import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { getGatewayStats } from "@/lib/db";
import { buildPaymentInvoice, getNexa402Config } from "@/lib/nexa402";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
  const [snapshot, gatewayStats] = await Promise.all([
    getNexaPulseSnapshot({ forceRefresh }),
    getGatewayStats(),
  ]);
  const config = getNexa402Config(snapshot.market.priceUsd);

  return NextResponse.json(
    {
      snapshot,
      gateway: {
        invoice: buildPaymentInvoice(config),
        merchantConfigured: !config.isDefaultPlaceholderAddress,
        allowDemoTxid: config.allowDemoTxid,
        settledPayments: gatewayStats.settledPayments,
        totalNexaEarned: gatewayStats.totalNexaEarned,
        activeWebhooks: gatewayStats.activeWebhooks,
      },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=30, stale-while-revalidate=270",
      },
    }
  );
}
