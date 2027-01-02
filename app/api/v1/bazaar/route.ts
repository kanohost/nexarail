import { NextRequest, NextResponse } from "next/server";
import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { createBazaarRoute, getBazaarRoute, listBazaarRoutes } from "@/lib/db";
import {
  computeMinConfirmations,
  HIGH_VALUE_AUTO_CONF_USD,
  isValidNexaCashAddr,
} from "@/lib/facilitator";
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

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const RESERVED_SLUGS = new Set([
  "api",
  "admin",
  "health",
  "bazaar",
  "facilitator",
  "sessions",
  "webhooks",
  "pulse",
  "data",
  "arbitrage",
]);

export async function GET() {
  const [snapshot, routes] = await Promise.all([
    getNexaPulseSnapshot(),
    listBazaarRoutes(50),
  ]);
  const lightInv = buildPaymentInvoice(getNexa402Config(snapshot.market.priceUsd, "/api/v1/pulse"));
  const proInv = buildPaymentInvoice(getNexa402Config(snapshot.market.priceUsd, "/api/v1/data"));
  const listInv = buildPaymentInvoice(getNexa402Config(snapshot.market.priceUsd, "/api/v1/bazaar"));
  const lightN = Number(lightInv.amount_nexa);
  const proN = Number(proInv.amount_nexa);
  const listN = Number(listInv.amount_nexa);
  const base =
    process.env.NEXT_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "") ||
    "https://nexarail.kanohost.uk";

  return NextResponse.json(
    {
      service: "NexaRail x402 Bazaar",
      x402Version: 2,
      description:
        "Permissionless AI-agent API & paywall directory on Nexa Layer-1. Sellers receive 100% of on-chain NEXA directly to their own CashAddr (0% custody, 0% facilitator fee).",
      pricing_tiers_usd: { light: 0.0005, pro: 0.0015, listing: 0.01 },
      high_value_auto_confirm_usd: HIGH_VALUE_AUTO_CONF_USD,
      max_min_confirmations: 6,
      listing_fee_nexa: listN,
      listing_fee_usd: listInv.amount_usd_estimate,
      listing_endpoint: "POST /api/v1/bazaar",
      built_in_endpoints: [
        { path: "/api/v1/pulse", method: "GET", tier: "light", price_usd: 0.0005, price_nexa: lightN, description: "Compact USD/BTC & chain pulse" },
        { path: "/api/v1/mempool", method: "GET", tier: "light", price_usd: 0.0005, price_nexa: lightN, description: "Mempool sniper & block throughput" },
        { path: "/api/v1/tokens", method: "GET", tier: "light", price_usd: 0.0005, price_nexa: lightN, description: "Native OP_GROUP & NFT scanner" },
        { path: "/api/v1/data", method: "GET", tier: "pro", price_usd: 0.0015, price_nexa: proN, description: "Full global Nexa snapshot" },
        { path: "/api/v1/arbitrage", method: "GET", tier: "pro", price_usd: 0.0015, price_nexa: proN, description: "Multi-exchange NEXA/USDT arbitrage spreads" },
        { path: "/api/v1/address/{cashaddr}", method: "GET", tier: "pro", price_usd: 0.0015, price_nexa: proN, description: "Live Rostrum balance, UTXOs & history" },
        { path: "/api/v1/extract?url=https://...", method: "GET", tier: "pro", price_usd: 0.0015, price_nexa: proN, description: "SSRF-safe Web-to-Markdown AI reader" },
        { path: "/api/v1/webhooks", method: "POST", tier: "listing", price_usd: 0.01, price_nexa: listN, description: "HTTPS whale/token alert webhook" },
        { path: "/api/v1/sessions", method: "POST", tier: "light", price_usd: 0.0005, price_nexa: lightN, description: "Prepaid X-NexaRail-Session pass (1 credit = $0.0005)" },
      ],
      community_routes_count: routes.length,
      community_routes: routes.map((r) => ({
        slug: r.slug,
        title: r.title,
        description: r.description,
        category: r.category,
        method: r.httpMethod,
        proxy_url: `${base}/p/${r.slug}`,
        merchant_address: r.merchantAddress,
        price_nexa: r.priceNexa,
        min_confirmations: computeMinConfirmations(
          r.minConfirmations,
          r.priceNexa,
          snapshot.market.priceUsd
        ),
        calls_count: r.callsCount,
        total_nexa_earned: r.totalNexaEarned,
        created_at: r.createdAt,
      })),
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest) {
  const snapshot = await getNexaPulseSnapshot();
  const config = getNexa402Config(snapshot.market.priceUsd, "/api/v1/bazaar");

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
      return createPaymentRequiredResponse({ config, endpointPath: "/api/v1/bazaar" });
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

  const slug = String(body.slug ?? "").trim().toLowerCase();
  if (!SLUG_REGEX.test(slug) || RESERVED_SLUGS.has(slug)) {
    return NextResponse.json(
      {
        error: "invalid_slug",
        message:
          "slug must be 3–40 lowercase letters, numbers, or hyphens (e.g. 'lagos-weather').",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const existing = await getBazaarRoute(slug);
  if (existing) {
    return NextResponse.json(
      { error: "slug_taken", message: `Slug '${slug}' is already listed in NexaRail Bazaar.` },
      { status: 409, headers: { "Cache-Control": "no-store" } }
    );
  }

  const targetCheck = validateWebhookUrl(String(body.target_url ?? ""), req.nextUrl.hostname);
  if (!targetCheck.ok) {
    return NextResponse.json(
      { error: "invalid_target_url", message: targetCheck.error },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const merchantAddrRaw = String(body.merchant_address ?? "").trim();
  if (!isValidNexaCashAddr(merchantAddrRaw)) {
    return NextResponse.json(
      {
        error: "invalid_merchant_address",
        message: "Provide a valid Nexa CashAddr where buyers will send NEXA directly.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  const merchantAddr = merchantAddrRaw.toLowerCase();

  const priceNexa = Number(body.price_nexa);
  if (!Number.isFinite(priceNexa) || priceNexa < 10 || priceNexa > 100_000_000) {
    return NextResponse.json(
      {
        error: "invalid_price_nexa",
        message: "price_nexa must be between 10 and 100,000,000 NEXA.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const minConfs = computeMinConfirmations(
    body.min_confirmations ?? body.minConfirmations ?? 0,
    priceNexa,
    snapshot.market.priceUsd
  );

  const title = String(body.title ?? "").trim().slice(0, 80) || slug;
  const description =
    String(body.description ?? "").trim().slice(0, 240) ||
    "Pay-per-call x402 endpoint powered by NexaRail.";
  const category = String(body.category ?? "api").trim().toLowerCase().slice(0, 24) || "api";

  // Verify anti-spam listing fee (dynamic USD or prepaid session credit)
  const verification = await verifyNexa402Payment(req, "/api/v1/bazaar", {
    spotPriceUsd: snapshot.market.priceUsd,
  });
  if (!verification.ok) {
    return verification.response;
  }

  const created = await createBazaarRoute({
    slug,
    title,
    description,
    targetUrl: targetCheck.url,
    httpMethod: "GET",
    merchantAddress: merchantAddr,
    priceNexa: Number(priceNexa.toFixed(2)),
    minConfirmations: minConfs,
    category,
    listingTxid: verification.receipt.txid,
  });

  if (!created) {
    return NextResponse.json(
      { error: "slug_taken", message: `Slug '${slug}' was concurrently claimed.` },
      { status: 409, headers: { "Cache-Control": "no-store" } }
    );
  }

  const base =
    process.env.NEXT_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "") ||
    "https://nexarail.kanohost.uk";

  return NextResponse.json(
    {
      status: "ok",
      service: "NexaRail x402 Bazaar",
      route: {
        slug,
        title,
        description,
        category,
        proxy_url: `${base}/p/${slug}`,
        merchant_address: merchantAddr,
        price_nexa: Number(priceNexa.toFixed(2)),
        min_confirmations: minConfs,
        seller_revenue_share: "100% direct on-chain",
      },
      payment_receipt: verification.receipt,
    },
    {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
        "PAYMENT-RESPONSE": encodeX402Header(
          buildX402V2PaymentResponse(verification.receipt, config.network)
        ),
      },
    }
  );
}
