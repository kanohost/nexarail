import { NextRequest, NextResponse } from "next/server";
import {
  decodePaymentHeaderTxid,
  verifyAndOptionallySettle,
} from "@/lib/facilitator";
import { encodeX402Header } from "@/lib/nexa402";
import { readJsonBody } from "@/lib/webhooks";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const parsed = await readJsonBody(req, 32_768);
  if (parsed.kind === "too_large") {
    return NextResponse.json(
      { valid: false, isValid: false, settled: false, error: "payload_too_large", reason: "Body exceeds 32 KB limit." },
      { status: 413, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (parsed.kind !== "ok") {
    return NextResponse.json(
      { valid: false, isValid: false, settled: false, error: "invalid_json", reason: "Body must be valid JSON." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  const body = parsed.data;

  const rawTx =
    (typeof body.txid === "string" && body.txid) ||
    (typeof body.paymentHeader === "string" && body.paymentHeader) ||
    (typeof body.paymentSignature === "string" && body.paymentSignature) ||
    req.headers.get("payment-signature") ||
    req.headers.get("x-payment-txid") ||
    "";

  const txid = decodePaymentHeaderTxid(rawTx) || rawTx.trim();
  const payTo =
    (typeof body.payTo === "string" && body.payTo) ||
    (typeof body.recipient_address === "string" && body.recipient_address) ||
    "";

  const minSats =
    Number.isFinite(Number(body.minAmountSatoshis)) && Number(body.minAmountSatoshis) > 0
      ? Math.round(Number(body.minAmountSatoshis))
      : Number.isFinite(Number(body.minAmountNexa)) && Number(body.minAmountNexa) > 0
        ? Math.round(Number(body.minAmountNexa) * 100)
        : 10_000;

  const minConfirmations = Math.min(
    6,
    Math.max(0, Math.round(Number(body.minConfirmations ?? body.min_confirmations ?? 0) || 0))
  );

  const result = await verifyAndOptionallySettle({
    txid,
    payTo,
    minAmountSatoshis: minSats,
    minConfirmations,
    consume: true,
    resourceSlug: typeof body.resource === "string" ? body.resource.slice(0, 64) : null,
  });

  const status = result.valid
    ? 200
    : result.error === "already_settled"
      ? 409
      : result.error === "invalid_txid_format" || result.error === "invalid_pay_to"
        ? 400
        : result.error === "rostrum_unavailable"
          ? 503
          : 402;

  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.error === "insufficient_confirmations") {
    headers["Retry-After"] = String(result.retryAfterSeconds ?? 30);
  }
  if (result.valid) {
    const net =
      process.env.NEXA_NETWORK?.trim().toLowerCase() === "testnet"
        ? "testnet"
        : "mainnet";
    headers["PAYMENT-RESPONSE"] = encodeX402Header({
      success: true,
      x402Version: 2,
      network: `nexa:${net}`,
      transaction: result.txid,
      payTo: result.payTo,
      confirmations: result.confirmations,
      mode: minConfirmations > 0 ? "facilitator_confirmed" : "facilitator_0conf",
    });
  }

  return NextResponse.json(
    { service: "NexaRail x402 Facilitator", x402Version: 2, ...result },
    { status, headers }
  );
}
