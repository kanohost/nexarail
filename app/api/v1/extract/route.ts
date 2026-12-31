import { NextRequest, NextResponse } from "next/server";
import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { refundSessionCredit } from "@/lib/db";
import { extractWebToMarkdown, validateExtractUrl } from "@/lib/extract";
import { extractPaymentSignature, hashSessionToken, verifyNexa402Payment } from "@/lib/nexa402";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const rawUrl = req.nextUrl.searchParams.get("url")?.trim() ?? "";
  const selfHost = req.nextUrl.hostname;

  if (!rawUrl) {
    return NextResponse.json(
      {
        error: "missing_url_parameter",
        message:
          "Provide a public HTTPS URL via ?url=https://example.com to extract clean LLM-ready Markdown.",
        example: "/api/v1/extract?url=https://nexa.org",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const urlCheck = validateExtractUrl(rawUrl, selfHost);
  if (!urlCheck.ok) {
    return NextResponse.json(
      { error: "invalid_target_url", message: urlCheck.error },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const snapshot = await getNexaPulseSnapshot();
  const verification = await verifyNexa402Payment(req, "/api/v1/extract", {
    spotPriceUsd: snapshot.market.priceUsd,
  });
  if (!verification.ok) {
    return verification.response;
  }

  try {
    const extracted = await extractWebToMarkdown(urlCheck.url, selfHost);
    return NextResponse.json(
      {
        status: "ok",
        service: "NexaRail",
        version: "3.0.0",
        feed: "web_to_markdown",
        payment_receipt: verification.receipt,
        data: extracted,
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
        error: "extract_failed",
        message:
          err instanceof Error
            ? err.message
            : "Failed to fetch and parse target URL.",
      },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}
