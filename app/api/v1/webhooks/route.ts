import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { createWebhookSubscription, getGatewayStats } from "@/lib/db";
import {
  buildPaymentInvoice,
  buildX402V2PaymentResponse,
  createPaymentRequiredResponse,
  encodeX402Header,
  extractPaymentSignature,
  getNexa402Config,
  verifyNexa402Payment,
} from "@/lib/nexa402";
import { readJsonBody, validateWebhookUrl } from "@/lib/webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(): Promise<NextResponse> {
  const [stats, snapshot] = await Promise.all([
    getGatewayStats(),
    getNexaPulseSnapshot(),
  ]);
  const invoice = buildPaymentInvoice(
    getNexa402Config(snapshot.market.priceUsd, "/api/v1/webhooks")
  );
  return NextResponse.json({
    service: "NexaRail Webhooks",
    active_subscriptions: stats.activeWebhooks,
    registration: {
      method: "POST",
      endpoint: "/api/v1/webhooks",
      requires_header: "X-Payment-TxId",
      protocol: invoice.payment_protocol,
      amount_nexa: invoice.amount_nexa,
      amount_usd_estimate: invoice.amount_usd_estimate,
      body_schema: {
        url: "https://your-server.example/webhook (HTTPS required, no private IPs)",
        label: "Optional human-readable label",
        min_amount_nexa: "Minimum NEXA threshold for whale_alert (default 1000000)",
        event_type: "whale_alert | token_activity | all (default whale_alert)",
      },
    },
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const parsed = await readJsonBody(req, 32_768);
  if (parsed.kind === "too_large") {
    return NextResponse.json(
      { error: "payload_too_large", message: "Request body exceeds 32 KB limit." },
      { status: 413, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (parsed.kind === "empty") {
    const cred = extractPaymentSignature(req);
    if (!cred.txid && !cred.sessionToken) {
      const snapshot = await getNexaPulseSnapshot();
      const config = getNexa402Config(snapshot.market.priceUsd, "/api/v1/webhooks");
      return createPaymentRequiredResponse({ config, endpointPath: "/api/v1/webhooks" });
    }
    return NextResponse.json(
      { error: "invalid_json", message: "Request body must be valid JSON." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (parsed.kind === "invalid") {
    return NextResponse.json(
      { error: "invalid_json", message: "Request body must be valid JSON." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  const body = parsed.data;

  const rawUrl = typeof body.url === "string" ? body.url : "";
  const urlCheck = validateWebhookUrl(rawUrl, req.nextUrl.hostname);
  if (!urlCheck.ok) {
    return NextResponse.json(
      { error: "invalid_webhook_url", message: urlCheck.error },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const rawMin = Number(body.min_amount_nexa ?? 1_000_000);
  const minAmountNexa =
    Number.isFinite(rawMin) && rawMin >= 100 ? Math.round(rawMin) : 1_000_000;
  const rawEvent = typeof body.event_type === "string" ? body.event_type : "whale_alert";
  const eventType =
    rawEvent === "token_activity" || rawEvent === "all" ? rawEvent : "whale_alert";
  const label =
    typeof body.label === "string" && body.label.trim().length > 0
      ? body.label.trim().slice(0, 64)
      : "Whale Alert Hook";

  const snapshot = await getNexaPulseSnapshot();
  const verification = await verifyNexa402Payment(req, "/api/v1/webhooks", {
    spotPriceUsd: snapshot.market.priceUsd,
  });
  if (!verification.ok) {
    return verification.response;
  }

  const receipt = verification.receipt;
  const config = getNexa402Config(snapshot.market.priceUsd, "/api/v1/webhooks");
  const id = `wh_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const createdAt = new Date().toISOString();

  await createWebhookSubscription({
    id,
    url: urlCheck.url,
    label,
    minAmountNexa,
    eventType,
    paymentTxid: receipt.txid,
    createdAt,
    status: "active",
  });

  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
    "PAYMENT-RESPONSE": encodeX402Header(
      buildX402V2PaymentResponse(receipt, config.network)
    ),
    "X-Payment-Mode": receipt.mode ?? "onchain_0conf",
  };
  if (receipt.credits_remaining !== undefined) {
    headers["X-Session-Credits-Remaining"] = String(receipt.credits_remaining);
  }
  if (receipt.session_expires_at) {
    headers["X-Session-Expires-At"] = receipt.session_expires_at;
  }

  return NextResponse.json(
    {
      status: "ok",
      subscription: {
        id,
        label,
        event_type: eventType,
        min_amount_nexa: minAmountNexa,
        created_at: createdAt,
        status: "active",
      },
      payment_receipt: receipt,
    },
    { status: 201, headers }
  );
}
