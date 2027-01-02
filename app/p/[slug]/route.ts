import { NextRequest, NextResponse } from "next/server";
import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { getBazaarRoute, recordBazaarCall } from "@/lib/db";
import {
  computeMinConfirmations,
  decodePaymentHeaderTxid,
  verifyAndOptionallySettle,
} from "@/lib/facilitator";
import { encodeX402Header } from "@/lib/nexa402";
import { readCappedBytes, safeFetch, validateWebhookUrl } from "@/lib/webhooks";

export const dynamic = "force-dynamic";

const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024; // 2 MB cap

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug: rawSlugParam } = await context.params;
  let slug: string;
  try {
    slug = decodeURIComponent(rawSlugParam || "").trim().toLowerCase();
  } catch {
    return NextResponse.json(
      { error: "invalid_encoding", message: "Malformed URL encoding in Bazaar slug." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  const [route, snapshot] = await Promise.all([
    getBazaarRoute(slug),
    getNexaPulseSnapshot(),
  ]);

  if (!route || route.status !== "active") {
    return NextResponse.json(
      {
        error: "bazaar_route_not_found",
        message: `No active NexaRail Bazaar route found for '/p/${slug}'. Discover routes at GET /api/v1/bazaar.`,
      },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  const base =
    process.env.NEXT_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "") ||
    "https://nexarail.kanohost.uk";
  const net =
    process.env.NEXA_NETWORK?.trim().toLowerCase() === "testnet"
      ? "testnet"
      : "mainnet";
  const reqSats = Math.max(100, Math.round(route.priceNexa * 100));
  const reqConf = computeMinConfirmations(
    route.minConfirmations,
    route.priceNexa,
    snapshot.market.priceUsd
  );

  const x402Req = {
    x402Version: 2,
    resource: {
      url: `${base}/p/${route.slug}`,
      description: `${route.title} — ${route.description}`,
      mimeType: "application/json",
    },
    accepts: [
      {
        scheme: "exact",
        network: `nexa:${net}`,
        asset: "NEXA",
        amount: String(reqSats),
        payTo: route.merchantAddress,
        maxTimeoutSeconds: reqConf > 0 ? 900 : 300,
        extra: {
          decimals: 2,
          amountNexa: String(route.priceNexa),
          confirmationsRequired: reqConf,
          sellerTitle: route.title,
          bazaarSlug: route.slug,
        },
      },
    ],
  };

  const confNote =
    reqConf > 0 ? `${reqConf} confirmation(s) required` : "0-conf accepted";

  const buildSeller402 = (
    error = "payment_required",
    message?: string,
    extra: Record<string, unknown> = {},
    extraHeaders: Record<string, string> = {}
  ) =>
    NextResponse.json(
      {
        x402Version: 2,
        error,
        message:
          message ||
          `Send at least ${route.priceNexa} NEXA directly to seller ${route.merchantAddress} and retry /p/${route.slug} with X-Payment-TxId or PAYMENT-SIGNATURE (${confNote}).`,
        bazaar_slug: route.slug,
        title: route.title,
        recipient_address: route.merchantAddress,
        amount_nexa: String(route.priceNexa),
        confirmations_required: reqConf,
        requiredConfirmations: reqConf,
        accepts: x402Req.accepts,
        resource: x402Req.resource,
        ...extra,
      },
      {
        status: 402,
        headers: {
          "Cache-Control": "no-store",
          "PAYMENT-REQUIRED": encodeX402Header(x402Req),
          "X-Payment-Protocol": reqConf > 0 ? "x402-nexa-confirmed" : "x402-nexa-0conf",
          "X-Payment-Recipient": route.merchantAddress,
          "X-Payment-Amount-Nexa": String(route.priceNexa),
          "X-Payment-Confirmations-Required": String(reqConf),
          "X-NexaRail-Proxy-Slug": route.slug,
          "WWW-Authenticate": `Nexa402 realm="NexaRail-Bazaar:${route.slug}", chain="nexa", network="${net}", recipient="${route.merchantAddress}", amount="${route.priceNexa}", confirmations="${reqConf}", x402Version="2"`,
          ...extraHeaders,
        },
      }
    );

  const rawCred =
    req.headers.get("x-payment-txid")?.trim() ||
    req.headers.get("payment-signature")?.trim() ||
    req.headers.get("x-payment")?.trim() ||
    "";

  if (!rawCred) {
    return buildSeller402();
  }

  const txid = decodePaymentHeaderTxid(rawCred) || rawCred;
  const check = await verifyAndOptionallySettle({
    txid,
    payTo: route.merchantAddress,
    minAmountSatoshis: reqSats,
    minConfirmations: reqConf,
    consume: true,
    resourceSlug: route.slug,
    settlementScope: route.slug,
  });

  if (!check.valid) {
    if (check.error === "already_settled") {
      return NextResponse.json(
        { error: "txid_already_used", message: check.reason, txid: check.txid },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (check.error === "invalid_txid_format") {
      return NextResponse.json(
        { error: check.error, message: check.reason },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const awaitingConf = check.error === "insufficient_confirmations";
    return buildSeller402(
      check.error || "payment_required",
      check.reason,
      {
        confirmations: check.confirmations,
        currentConfirmations: check.confirmations,
        required_confirmations: reqConf,
        requiredConfirmations: reqConf,
        ...(awaitingConf
          ? { doNotRepay: true, retryWithSameTxId: true, retryAfterSeconds: 30 }
          : {}),
      },
      awaitingConf ? { "Retry-After": "30" } : {}
    );
  }

  // Re-validate upstream URL (SSRF-safe) and forward non-pinned query params
  const urlCheck = validateWebhookUrl(route.targetUrl, req.nextUrl.hostname);
  if (!urlCheck.ok) {
    return NextResponse.json(
      { error: "upstream_blocked", message: urlCheck.error },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }

  const upstreamUrl = new URL(urlCheck.url);
  req.nextUrl.searchParams.forEach((v, k) => {
    if (!upstreamUrl.searchParams.has(k)) {
      upstreamUrl.searchParams.set(k, v);
    }
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const { res: upRes } = await safeFetch(
      upstreamUrl.toString(),
      {
        method: "GET",
        signal: controller.signal,
        headers: {
          Accept: req.headers.get("accept") || "application/json, text/plain, */*",
          "User-Agent": "NexaRail-BazaarProxy/1.0 (+https://nexarail.com)",
        },
      },
      3,
      req.nextUrl.hostname
    );

    let bytes: Uint8Array;
    try {
      bytes = await readCappedBytes(upRes, MAX_UPSTREAM_BYTES);
    } catch (capErr) {
      if (capErr instanceof Error && capErr.message === "UPSTREAM_TOO_LARGE") {
        return NextResponse.json(
          { error: "upstream_too_large", message: "Upstream payload exceeded 2 MB proxy cap." },
          { status: 502, headers: { "Cache-Control": "no-store" } }
        );
      }
      throw capErr;
    }

    void recordBazaarCall(route.slug, check.paidNexa);

    const payResp = encodeX402Header({
      success: true,
      x402Version: 2,
      network: `nexa:${net}`,
      transaction: check.txid,
      payTo: route.merchantAddress,
      confirmations: check.confirmations,
      mode: reqConf > 0 ? "bazaar_proxy_confirmed" : "bazaar_proxy_0conf",
      bazaarSlug: route.slug,
    });

    return new NextResponse(Buffer.from(bytes), {
      status: upRes.status,
      headers: {
        "Content-Type": upRes.headers.get("content-type") || "application/octet-stream",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
        "X-Payment-Verified": "true",
        "X-Payment-TxId": check.txid,
        "X-Payment-Confirmations": String(check.confirmations),
        "X-NexaRail-Proxy-Slug": route.slug,
        "PAYMENT-RESPONSE": payResp,
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: "upstream_fetch_failed",
        message: err instanceof Error ? err.message : "Failed to reach upstream API.",
        payment_receipt: check,
      },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  } finally {
    clearTimeout(timer);
  }
}
