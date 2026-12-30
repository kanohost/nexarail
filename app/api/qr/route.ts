import { NextRequest, NextResponse } from "next/server";
import { renderSVG } from "uqr";

export const dynamic = "force-dynamic";

const NEXA_URI_REGEX = /^(nexa|nexatest):[a-z0-9]{38,90}(\?[a-z0-9=&._%-]{1,120})?$/i;

/**
 * GET /api/qr?uri=nexa:nqtsq5g5...?amount=1534&label=NexaRail
 * Self-hosted, privacy-preserving SVG QR code encoder for Wally / Otoplo Nexa wallets.
 * Strictly restricted to valid Nexa BIP21 payment URIs.
 */
export async function GET(req: NextRequest) {
  const uri = req.nextUrl.searchParams.get("uri")?.trim() || "";
  if (!NEXA_URI_REGEX.test(uri)) {
    return NextResponse.json(
      {
        error: "invalid_nexa_uri",
        message: "Provide a valid ?uri=nexa:<cashaddr>?amount=<nexa> payment URI.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const svg = renderSVG(uri, {
    ecc: "M",
    border: 2,
    whiteColor: "#FAF9F5",
    blackColor: "#111113",
  });

  return new NextResponse(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
