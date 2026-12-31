import { NextRequest, NextResponse } from "next/server";
import { Address } from "libnexa-ts";
import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { refundSessionCredit } from "@/lib/db";
import { extractPaymentSignature, hashSessionToken, verifyNexa402Payment } from "@/lib/nexa402";
import { fetchRostrumAddressIntel } from "@/lib/rostrum";
import type { NexaAddressIntel } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ cashaddr: string }> }
): Promise<NextResponse> {
  const { cashaddr } = await context.params;
  let decoded: string;
  try {
    decoded = decodeURIComponent(cashaddr || "").trim();
  } catch {
    return NextResponse.json(
      { error: "invalid_encoding", message: "Malformed URL encoding in address path." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!decoded || !Address.isValid(decoded)) {
    return NextResponse.json(
      {
        error: "invalid_nexa_address",
        message:
          "Provide a valid Nexa CashAddr (e.g. nexa:nqtsq5g5dcezhp8xr23zphr9vqjklfpnzwzcfpe5mdkl43rm).",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const snapshot = await getNexaPulseSnapshot();
  const verification = await verifyNexa402Payment(
    req,
    `/api/v1/address/${decoded}`,
    { spotPriceUsd: snapshot.market.priceUsd }
  );
  if (!verification.ok) {
    return verification.response;
  }

  try {
    const intel = await fetchRostrumAddressIntel(decoded, 7000);

    const confirmedNexa = Number((intel.balance.confirmed / 100).toFixed(2));
    const unconfirmedNexa = Number((intel.balance.unconfirmed / 100).toFixed(2));
    const totalNexa = Number((confirmedNexa + unconfirmedNexa).toFixed(2));
    const valueUsd = Number((totalNexa * snapshot.market.priceUsd).toFixed(4));

    const payload: NexaAddressIntel = {
      address: decoded,
      balance: {
        confirmedSatoshis: intel.balance.confirmed,
        unconfirmedSatoshis: intel.balance.unconfirmed,
        confirmedNexa,
        unconfirmedNexa,
        totalNexa,
        valueUsd,
      },
      utxoCount: intel.utxos.length,
      utxos: intel.utxos.slice(0, 50).map((u) => ({
        txHash: u.tx_hash,
        txPos: u.tx_pos,
        outpointHash: u.outpoint_hash,
        height: u.height,
        satoshis: u.value,
        nexa: Number((u.value / 100).toFixed(2)),
        hasToken: Boolean(u.has_token),
      })),
      tokenBalances: intel.tokenBalances,
      txCount: intel.history.length,
      recentHistory: intel.history
        .slice(-25)
        .reverse()
        .map((h) => ({ txHash: h.tx_hash, height: h.height })),
      rostrumServer: intel.server,
      latencyMs: intel.latencyMs,
    };

    return NextResponse.json(
      {
        status: "ok",
        service: "NexaRail",
        version: "3.0.0",
        feed: "address_intelligence",
        payment_receipt: verification.receipt,
        data: payload,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-Payment-Verified": "true",
          "X-Payment-TxId": verification.receipt.txid,
          "X-Payment-Confirmations": String(verification.receipt.confirmations),
        },
      }
    );
  } catch (err) {
    if (verification.receipt.mode === "prepaid_session") {
      const tok = extractPaymentSignature(req).sessionToken;
      if (tok) {
        await refundSessionCredit(
          hashSessionToken(tok),
          verification.receipt.credits_charged ?? 1
        );
      }
    }
    return NextResponse.json(
      {
        error: "rostrum_address_query_failed",
        message: err instanceof Error ? err.message : "Failed to query Rostrum.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
