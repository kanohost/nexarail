import { NextRequest, NextResponse } from "next/server";
import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { createSessionPass, getSessionPassByHash } from "@/lib/db";
import {
  buildPaymentInvoice,
  buildX402V2PaymentResponse,
  encodeX402Header,
  extractSessionToken,
  generateSessionToken,
  getNexa402Config,
  hashSessionToken,
  verifyNexa402Payment,
} from "@/lib/nexa402";

export const dynamic = "force-dynamic";

const SESSION_TTL_DAYS = 30;
const MAX_CREDITS_PER_SESSION = 100_000;

/**
 * GET /api/v1/sessions
 * - With X-NexaRail-Session (or Authorization: Bearer nr_sess_...): free live credit balance check.
 * - Without header: returns Prepaid Session Pass documentation & pricing tiers.
 */
export async function GET(req: NextRequest) {
  const snapshot = await getNexaPulseSnapshot();
  const config = getNexa402Config(snapshot.market.priceUsd);
  const invoice = buildPaymentInvoice(config);
  const rawToken = extractSessionToken(req);

  if (rawToken) {
    const tokenHash = hashSessionToken(rawToken);
    const session = await getSessionPassByHash(tokenHash);
    if (!session) {
      return NextResponse.json(
        {
          error: "session_not_found",
          message: "No prepaid session pass matches the provided token.",
        },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const nowIso = new Date().toISOString();
    const expired = session.expiresAt <= nowIso;
    const active = !expired && session.creditsRemaining > 0;

    return NextResponse.json(
      {
        status: "ok",
        service: "NexaRail",
        session: {
          token_prefix: session.tokenPrefix,
          active,
          expired,
          credits_total: session.creditsTotal,
          credits_remaining: session.creditsRemaining,
          credits_used: session.creditsTotal - session.creditsRemaining,
          unit_price_nexa: session.unitPriceNexa,
          paid_nexa: session.paidNexa,
          funding_txid: session.txid,
          created_at: session.createdAt,
          expires_at: session.expiresAt,
          last_used_at: session.lastUsedAt ?? null,
        },
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-Session-Credits-Remaining": String(session.creditsRemaining),
          "X-Session-Expires-At": session.expiresAt,
        },
      }
    );
  }

  const unitNexa = Number(invoice.amount_nexa);
  return NextResponse.json(
    {
      service: "NexaRail Prepaid Sessions",
      protocol: "x402-nexa-0conf",
      x402Version: 2,
      description:
        "Pay once on Nexa L1 (0-conf accepted) to mint an X-NexaRail-Session bearer pass. Subsequent calls settle in <20ms (Light = 1 credit, Pro = 3 credits, Listing/Webhook = 20 credits).",
      unit_price_nexa: unitNexa,
      unit_price_usd_estimate: invoice.amount_usd_estimate,
      ttl_days: SESSION_TTL_DAYS,
      recipient_address: invoice.recipient_address,
      examples: [
        { send_nexa: unitNexa * 10, credits: 10 },
        { send_nexa: unitNexa * 50, credits: 50 },
        { send_nexa: unitNexa * 100, credits: 100 },
      ],
      mint: {
        method: "POST",
        endpoint: "/api/v1/sessions",
        headers: ["X-Payment-TxId: <64-hex-txid>", "or PAYMENT-SIGNATURE: <x402-v2-payload>"],
      },
      balance_check: {
        method: "GET",
        endpoint: "/api/v1/sessions",
        headers: ["X-NexaRail-Session: nr_sess_...", "or Authorization: Bearer nr_sess_..."],
        cost: "free",
      },
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * POST /api/v1/sessions
 * Mints a prepaid X-NexaRail-Session bearer pass from a single 0-conf Nexa payment.
 * Credits = floor(paidSatoshis / unitPriceSatoshis).
 */
export async function POST(req: NextRequest) {
  const snapshot = await getNexaPulseSnapshot();
  const config = getNexa402Config(snapshot.market.priceUsd);

  const verification = await verifyNexa402Payment(req, "/api/v1/sessions", {
    requireOnChain: true,
    spotPriceUsd: snapshot.market.priceUsd,
  });
  if (!verification.ok) {
    return verification.response;
  }

  const receipt = verification.receipt;
  const unitSats = Number(config.amountSatoshis);
  const creditsTotal = Math.min(
    MAX_CREDITS_PER_SESSION,
    Math.max(1, Math.floor(receipt.paid_satoshis / unitSats))
  );
  const unitPriceNexa = Number(config.amountNexa);

  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const tokenPrefix = token.slice(0, 14) + "…";
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(
    Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();

  await createSessionPass({
    tokenHash,
    tokenPrefix,
    txid: receipt.txid,
    txidem: receipt.txidem ?? null,
    paidSatoshis: receipt.paid_satoshis,
    paidNexa: receipt.paid_nexa,
    unitPriceNexa,
    creditsTotal,
    creditsRemaining: creditsTotal,
    createdAt,
    expiresAt,
  });

  const paymentResponseHeader = encodeX402Header(
    buildX402V2PaymentResponse(
      { ...receipt, credits_remaining: creditsTotal, credits_total: creditsTotal },
      config.network
    )
  );

  return NextResponse.json(
    {
      status: "ok",
      service: "NexaRail",
      version: "3.1.0",
      session: {
        session_token: token,
        token_prefix: tokenPrefix,
        header_name: "X-NexaRail-Session",
        authorization_scheme: "Bearer",
        credits_total: creditsTotal,
        credits_remaining: creditsTotal,
        unit_price_nexa: unitPriceNexa,
        paid_nexa: receipt.paid_nexa,
        created_at: createdAt,
        expires_at: expiresAt,
        note: "Store session_token securely — only its SHA-256 hash is persisted on the server.",
      },
      payment_receipt: receipt,
    },
    {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
        "X-Payment-Verified": "true",
        "X-Payment-TxId": receipt.txid,
        "X-Session-Credits-Remaining": String(creditsTotal),
        "X-Session-Expires-At": expiresAt,
        "PAYMENT-RESPONSE": paymentResponseHeader,
      },
    }
  );
}
