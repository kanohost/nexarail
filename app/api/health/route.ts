import { NextResponse } from "next/server";
import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { getNexa402Config } from "@/lib/nexa402";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(): Promise<NextResponse> {
  const snapshot = await getNexaPulseSnapshot();
  const config = getNexa402Config();

  return NextResponse.json(
    {
      status: "healthy",
      service: "NexaPulse",
      timestamp: new Date().toISOString(),
      network: config.network,
      cache_mode: snapshot.cache.mode,
      cache_age_seconds: snapshot.cache.ageSeconds,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
