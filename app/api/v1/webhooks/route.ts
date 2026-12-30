import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createWebhookSubscription, getGatewayStats } from "@/lib/db";
import { buildPaymentInvoice, getNexa402Config, withNexa402 } from "@/lib/nexa402";
import type { PaymentVerificationReceipt } from "@/lib/types";
import { validateWebhookUrl } from "@/lib/webhooks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(): Promise<NextResponse> {
  const stats = await getGatewayStats();
  const invoice = buildPaymentInvoice(getNexa402Config());
  return NextResponse.json({
    service: "NexaPulse Webhooks",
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

async function handleCreateWebhook(
  req: NextRequest,
  receipt: PaymentVerificationReceipt
): Promise<NextResponse> {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const rawUrl = typeof body.url === "string" ? body.url : "";
  const urlCheck = validateWebhookUrl(rawUrl);
  if (!urlCheck.ok) {
    return NextResponse.json(
      { error: "invalid_webhook_url", message: urlCheck.error },
      { status: 400 }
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
    { status: 201 }
  );
}

export const POST = withNexa402("/api/v1/webhooks", handleCreateWebhook);
