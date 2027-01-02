import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const network =
    process.env.NEXA_NETWORK?.trim().toLowerCase() === "testnet"
      ? "testnet"
      : "mainnet";

  return NextResponse.json(
    {
      service: "NexaRail x402 Facilitator",
      x402Version: 2,
      fee_bps: 0,
      fee_note: "Zero facilitator fee — 100% of on-chain NEXA goes directly to merchant payTo CashAddr.",
      highValueAutoConfirmUsd: 5,
      minConfirmationsRange: [0, 6],
      tailstormReady: true,
      kinds: [
        {
          x402Version: 2,
          scheme: "exact",
          network: `nexa:${network}`,
          asset: "NEXA",
          decimals: 2,
          confirmationsRequired: 0,
          minConfirmationsSupported: [0, 6],
          verificationMethod: "rostrum-hybrid-0conf-or-confirmed",
        },
      ],
      endpoints: {
        supported: "GET /api/v1/facilitator/supported",
        verify: "POST /api/v1/facilitator/verify",
        settle: "POST /api/v1/facilitator/settle",
      },
    },
    { status: 200, headers: { "Cache-Control": "public, max-age=300" } }
  );
}
