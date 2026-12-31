import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { Address, ScriptFactory, Transaction, UnitUtils } from "libnexa-ts";
import { getNexaPulseSnapshot } from "./aggregator";
import { consumeSessionCredit, isTxidUsed, recordUsedTxid } from "./db";
import {
  fetchRostrumRawTransaction,
  fetchRostrumTransaction,
  RostrumRpcError,
} from "./rostrum";
import type {
  PaymentInvoice,
  PaymentVerificationReceipt,
  RostrumVerboseTransaction,
} from "./types";

const DEFAULT_EXAMPLE_MERCHANT =
  "nexa:nqtsq5g567x44x5g54t2wsxz60zwqmyks63rkrddsfq94pd2";
const HEX_64_REGEX = /^[0-9a-f]{64}$/i;
const DEMO_TXID_REGEX = /^demo_[0-9a-f]{59}$/i;

export type PricingTier = "light" | "pro" | "listing";

export interface Nexa402Config {
  chain: "nexa";
  network: "mainnet" | "testnet";
  recipientAddress: string;
  isDefaultPlaceholderAddress: boolean;
  amountNexa: string;
  amountSatoshis: bigint;
  pricingMode: "fixed_nexa" | "dynamic_usd";
  pricingTier: PricingTier;
  creditCost: number;
  targetUsd?: number;
  spotPriceUsd: number;
  protocol: "x402-nexa-0conf";
  allowDemoTxid: boolean;
}

const DEFAULT_SPOT_USD = 0.000000314;

export function getEndpointPricingTier(endpointPath = "/api/v1/pulse"): {
  tier: PricingTier;
  targetUsd: number;
  creditCost: number;
} {
  const ep = endpointPath.toLowerCase();
  if (ep.startsWith("/api/v1/webhooks") || ep.startsWith("/api/v1/bazaar")) {
    return { tier: "listing", targetUsd: 0.01, creditCost: 20 };
  }
  if (
    ep.startsWith("/api/v1/data") ||
    ep.startsWith("/api/v1/arbitrage") ||
    ep.startsWith("/api/v1/address") ||
    ep.startsWith("/api/v1/extract")
  ) {
    return { tier: "pro", targetUsd: 0.0015, creditCost: 3 };
  }
  return { tier: "light", targetUsd: 0.0005, creditCost: 1 };
}

export function getNexa402Config(
  spotPriceUsd = DEFAULT_SPOT_USD,
  endpointPath = "/api/v1/pulse"
): Nexa402Config {
  const networkEnv = process.env.NEXA_NETWORK?.trim().toLowerCase();
  const network: "mainnet" | "testnet" =
    networkEnv === "testnet" ? "testnet" : "mainnet";

  const configuredAddress = process.env.MERCHANT_NEXA_ADDRESS?.trim();
  const isDefaultPlaceholderAddress =
    !configuredAddress || configuredAddress === DEFAULT_EXAMPLE_MERCHANT;
  const recipientAddress = configuredAddress || DEFAULT_EXAMPLE_MERCHANT;

  const safeSpot =
    Number.isFinite(spotPriceUsd) && spotPriceUsd > 0 ? spotPriceUsd : DEFAULT_SPOT_USD;

  const tierInfo = getEndpointPricingTier(endpointPath);
  const modeEnv = process.env.NEXA_PRICING_MODE?.trim().toLowerCase();
  const rawUsdOverride = Number(process.env.NEXA_PRICE_USD?.trim());
  const forceFixed = modeEnv === "fixed_nexa";

  let amountSatoshis: bigint;
  let normalizedAmountNexa: string;
  let pricingMode: "fixed_nexa" | "dynamic_usd" = "dynamic_usd";
  let targetUsd: number | undefined;

  if (!forceFixed) {
    pricingMode = "dynamic_usd";
    targetUsd =
      Number.isFinite(rawUsdOverride) && rawUsdOverride > 0
        ? rawUsdOverride
        : tierInfo.targetUsd;
    const minFloor = tierInfo.creditCost * 100;
    const computedNexa = Math.max(minFloor, Math.ceil(targetUsd / safeSpot));
    normalizedAmountNexa = String(computedNexa);
    amountSatoshis = BigInt(computedNexa) * 100n;
  } else {
    pricingMode = "fixed_nexa";
    const rawAmount = process.env.NEXA_PAYMENT_AMOUNT?.trim() || "100";
    try {
      amountSatoshis = UnitUtils.parseNEXA(rawAmount);
      if (amountSatoshis <= 0n) {
        amountSatoshis = 10_000n;
        normalizedAmountNexa = "100";
      } else {
        normalizedAmountNexa = rawAmount;
      }
    } catch {
      amountSatoshis = 10_000n;
      normalizedAmountNexa = "100";
    }
  }

  return {
    chain: "nexa",
    network,
    recipientAddress,
    isDefaultPlaceholderAddress,
    amountNexa: normalizedAmountNexa,
    amountSatoshis,
    pricingMode,
    pricingTier: tierInfo.tier,
    creditCost: forceFixed ? 1 : tierInfo.creditCost,
    targetUsd,
    spotPriceUsd: safeSpot,
    protocol: "x402-nexa-0conf",
    allowDemoTxid: process.env.NEXA402_ALLOW_DEMO_TXID?.trim().toLowerCase() === "true",
  };
}

export function encodeX402Header(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token.trim()).digest("hex");
}

export function generateSessionToken(): string {
  return `nr_sess_${randomBytes(24).toString("hex")}`;
}

export function extractSessionToken(req: NextRequest): string | null {
  const direct = req.headers.get("x-nexarail-session")?.trim();
  if (direct && direct.startsWith("nr_sess_")) return direct;
  const auth = req.headers.get("authorization")?.trim();
  if (auth && /^bearer\s+/i.test(auth)) {
    const candidate = auth.replace(/^bearer\s+/i, "").trim();
    if (candidate.startsWith("nr_sess_")) return candidate;
  }
  return null;
}

export function extractPaymentSignature(req: NextRequest): {
  txid?: string;
  sessionToken?: string;
  source?: "x-payment-txid" | "payment-signature" | "x-payment" | "x-nexarail-session";
} {
  const sessionToken = extractSessionToken(req);
  if (sessionToken) {
    return { sessionToken, source: "x-nexarail-session" };
  }

  const directTx = req.headers.get("x-payment-txid")?.trim();
  if (directTx) {
    return { txid: directTx, source: "x-payment-txid" };
  }

  const sigHeader =
    req.headers.get("payment-signature")?.trim() ||
    req.headers.get("x-payment")?.trim();
  const source = req.headers.get("payment-signature")
    ? "payment-signature"
    : "x-payment";

  if (!sigHeader || sigHeader.length > 4096) return {};

  // Accept raw 64-hex txid/txidem or nr_sess_ token directly
  if (sigHeader.startsWith("nr_sess_")) {
    return { sessionToken: sigHeader, source };
  }
  if (HEX_64_REGEX.test(sigHeader) || DEMO_TXID_REGEX.test(sigHeader)) {
    return { txid: sigHeader, source };
  }

  // Decode standard x402 v2 base64 JSON (or raw JSON)
  const parseObj = (raw: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  let obj = parseObj(sigHeader);
  if (!obj) {
    try {
      const decoded = Buffer.from(sigHeader, "base64").toString("utf8");
      obj = parseObj(decoded);
    } catch {
      obj = null;
    }
  }

  if (obj) {
    const inner =
      obj.payload && typeof obj.payload === "object"
        ? (obj.payload as Record<string, unknown>)
        : obj;
    const maybeSess =
      inner.sessionToken ?? inner.session_token ?? obj.sessionToken ?? obj.session_token;
    if (typeof maybeSess === "string" && maybeSess.trim().startsWith("nr_sess_")) {
      return { sessionToken: maybeSess.trim(), source };
    }
    const maybeTx =
      inner.txid ??
      inner.txidem ??
      inner.transaction ??
      inner.signature ??
      obj.txid ??
      obj.txidem ??
      obj.transaction;
    if (typeof maybeTx === "string" && maybeTx.trim().length > 0) {
      return { txid: maybeTx.trim(), source };
    }
  }

  return { txid: sigHeader, source };
}

export function buildX402V2PaymentRequired(
  invoice: PaymentInvoice,
  endpointPath = "/api/v1/data"
) {
  const baseUrl =
    process.env.NEXT_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "") ||
    "https://nexarail.kanohost.uk";
  const caip2 = `nexa:${invoice.network}`;
  return {
    x402Version: 2 as const,
    resource: {
      url: `${baseUrl}${endpointPath}`,
      description: "NexaRail zero-confirmation Nexa Layer-1 AI agent API",
      mimeType: "application/json",
    },
    accepts: [
      {
        scheme: "exact",
        network: caip2,
        asset: "NEXA",
        amount: String(invoice.amount_satoshis),
        payTo: invoice.recipient_address,
        maxTimeoutSeconds: 300,
        extra: {
          decimals: 2,
          amountNexa: invoice.amount_nexa,
          amountUsdEstimate: invoice.amount_usd_estimate,
          confirmationsRequired: 0,
          acceptedHeaders: ["X-Payment-TxId", "PAYMENT-SIGNATURE", "X-NexaRail-Session"],
          sessionEndpoint: `${baseUrl}/api/v1/sessions`,
        },
      },
    ],
  };
}

export function buildX402V2PaymentResponse(
  receipt: PaymentVerificationReceipt,
  network: "mainnet" | "testnet" = "mainnet"
) {
  return {
    success: true,
    x402Version: 2,
    network: `nexa:${network}`,
    transaction: receipt.txid,
    payer: receipt.mode === "prepaid_session" ? "prepaid-session" : "0conf-rostrum",
    mode: receipt.mode ?? "onchain_0conf",
    ...(receipt.credits_remaining !== undefined
      ? { creditsRemaining: receipt.credits_remaining }
      : {}),
  };
}

export function buildPaymentInvoice(config = getNexa402Config()): PaymentInvoice {
  const baseUrl =
    process.env.NEXT_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "") || "";
  const amountNum = Number(config.amountNexa);
  const safeSpot = config.spotPriceUsd > 0 ? config.spotPriceUsd : DEFAULT_SPOT_USD;
  const lightNexa = Math.max(100, Math.ceil(0.0005 / safeSpot));
  const proNexa = Math.max(300, Math.ceil(0.0015 / safeSpot));
  const listingNexa = Math.max(2000, Math.ceil(0.01 / safeSpot));

  return {
    chain: config.chain,
    network: config.network,
    caip2_network: `nexa:${config.network}`,
    recipient_address: config.recipientAddress,
    amount_nexa: config.amountNexa,
    amount_satoshis: Number(config.amountSatoshis),
    amount_usd_estimate: Number((amountNum * safeSpot).toFixed(6)),
    pricing_mode: config.pricingMode,
    pricing_tier: config.pricingTier,
    credit_cost: config.creditCost,
    ...(config.targetUsd !== undefined ? { target_usd: config.targetUsd } : {}),
    dynamic_usd_preview_nexa: {
      tier_pulse_001: lightNexa,
      tier_data_005: proNexa,
      tier_webhook_025: listingNexa,
      tier_light_0005: lightNexa,
      tier_pro_0015: proNexa,
      tier_listing_01: listingNexa,
    },
    payment_protocol: config.protocol,
    x402_version: 2,
    confirmations_required: 0,
    header_name: "X-Payment-TxId",
    accepted_headers: ["X-Payment-TxId", "PAYMENT-SIGNATURE", "X-NexaRail-Session"],
    session_endpoint: `${baseUrl}/api/v1/sessions`,
    discovery_url: `${baseUrl}/llms.txt`,
  };
}

export function createPaymentRequiredResponse(options?: {
  error?: string;
  message?: string;
  diagnostic?: Record<string, unknown>;
  config?: Nexa402Config;
  endpointPath?: string;
}): NextResponse {
  const config = options?.config ?? getNexa402Config();
  const invoice = buildPaymentInvoice(config);
  const x402V2 = buildX402V2PaymentRequired(invoice, options?.endpointPath);

  const body = {
    x402Version: 2,
    error: options?.error ?? "payment_required",
    message:
      options?.message ??
      `Send at least ${invoice.amount_nexa} NEXA (~$${invoice.amount_usd_estimate.toFixed(6)} USD) to ${invoice.recipient_address} and retry with X-Payment-TxId, PAYMENT-SIGNATURE (x402 v2), or X-NexaRail-Session (0-conf accepted).`,
    chain: invoice.chain,
    network: invoice.network,
    recipient_address: invoice.recipient_address,
    amount_nexa: invoice.amount_nexa,
    amount_usd_estimate: invoice.amount_usd_estimate,
    pricing_mode: invoice.pricing_mode,
    payment_protocol: invoice.payment_protocol,
    accepts: x402V2.accepts,
    resource: x402V2.resource,
    payment: invoice,
    ...(options?.diagnostic ? { diagnostic: options.diagnostic } : {}),
  };

  return NextResponse.json(body, {
    status: 402,
    headers: {
      "Cache-Control": "no-store",
      "PAYMENT-REQUIRED": encodeX402Header(x402V2),
      "X-Payment-Protocol": invoice.payment_protocol,
      "X-Payment-Chain": invoice.chain,
      "X-Payment-Network": invoice.network,
      "X-Payment-Recipient": invoice.recipient_address,
      "X-Payment-Amount-Nexa": invoice.amount_nexa,
      "X-Payment-Amount-Satoshis": String(invoice.amount_satoshis),
      "X-Payment-Amount-Usd": String(invoice.amount_usd_estimate),
      "X-Payment-Pricing-Mode": invoice.pricing_mode,
      "WWW-Authenticate": `Nexa402 realm="NexaRail", chain="${invoice.chain}", network="${invoice.network}", recipient="${invoice.recipient_address}", amount="${invoice.amount_nexa}", protocol="${invoice.payment_protocol}", x402Version="2"`,
    },
  });
}

function normalizeCashAddr(addr: string): string {
  const lower = addr.trim().toLowerCase();
  const colonIdx = lower.indexOf(":");
  return colonIdx >= 0 ? lower.slice(colonIdx + 1) : lower;
}

interface ParsedMerchantTargets {
  canonicalAddress: string;
  bareAddress: string;
  expectedScriptHex: string | null;
}

function resolveMerchantTargets(config: Nexa402Config): ParsedMerchantTargets {
  const raw = config.recipientAddress.trim();
  if (Address.isValid(raw, config.network) || Address.isValid(raw)) {
    const parsed = Address.fromString(raw);
    const canonicalAddress = parsed.toString().toLowerCase();
    let expectedScriptHex: string | null = null;
    try {
      expectedScriptHex = ScriptFactory.buildOutFromAddress(parsed)
        .toHex()
        .toLowerCase();
    } catch {
      expectedScriptHex = null;
    }
    return {
      canonicalAddress,
      bareAddress: normalizeCashAddr(canonicalAddress),
      expectedScriptHex,
    };
  }

  return {
    canonicalAddress: raw.toLowerCase(),
    bareAddress: normalizeCashAddr(raw),
    expectedScriptHex: null,
  };
}

function inspectRawTxWithLibnexa(
  rawHex: string,
  targets: ParsedMerchantTargets
): { paidSatoshis: bigint; txid: string; txidem: string } | null {
  try {
    const tx = new Transaction(rawHex);
    let paidSatoshis = 0n;

    for (const output of tx.outputs) {
      if (output.groupData) continue;
      const scriptHex = output.scriptPubKey.toHex().toLowerCase();
      const outputAddr = output.address?.toLowerCase() ?? "";

      const scriptMatches =
        targets.expectedScriptHex !== null &&
        scriptHex === targets.expectedScriptHex;
      const addressMatches =
        outputAddr.length > 0 &&
        (outputAddr === targets.canonicalAddress ||
          normalizeCashAddr(outputAddr) === targets.bareAddress);

      if (scriptMatches || addressMatches) {
        paidSatoshis += output.value;
      }
    }

    return {
      paidSatoshis,
      txid: tx.id.toLowerCase(),
      txidem: tx.idem.toLowerCase(),
    };
  } catch {
    return null;
  }
}

function inspectVerboseVouts(
  verboseTx: RostrumVerboseTransaction,
  targets: ParsedMerchantTargets
): bigint {
  let paidSatoshis = 0n;

  for (const vout of verboseTx.vout ?? []) {
    const spk = vout.scriptPubKey;
    if (!spk || spk.group || spk.token_id_hex) continue;

    const hexMatches =
      targets.expectedScriptHex !== null &&
      typeof spk.hex === "string" &&
      spk.hex.toLowerCase() === targets.expectedScriptHex;

    const candidateAddresses: string[] = [];
    if (typeof spk.address === "string") {
      candidateAddresses.push(spk.address);
    }
    if (Array.isArray(spk.addresses)) {
      candidateAddresses.push(...spk.addresses);
    }

    const addressMatches = candidateAddresses.some((candidate) => {
      const lower = candidate.toLowerCase();
      return (
        lower === targets.canonicalAddress ||
        normalizeCashAddr(lower) === targets.bareAddress
      );
    });

    if (hexMatches || addressMatches) {
      if (typeof vout.value_satoshi === "number" && Number.isFinite(vout.value_satoshi)) {
        paidSatoshis += BigInt(Math.round(vout.value_satoshi));
      } else {
        const coinAmount = vout.value_coin ?? vout.value;
        if (typeof coinAmount === "number" && Number.isFinite(coinAmount)) {
          try {
            paidSatoshis += UnitUtils.parseNEXA(coinAmount.toFixed(2));
          } catch {
            paidSatoshis += BigInt(Math.round(coinAmount * 100));
          }
        }
      }
    }
  }

  return paidSatoshis;
}

export type Nexa402VerificationResult =
  | { ok: true; receipt: PaymentVerificationReceipt }
  | { ok: false; response: NextResponse };

/**
 * Verifies an incoming HTTP 402 Nexa micropayment via Rostrum (0-conf accepted),
 * validates destination & amount using libnexa-ts, and enforces single-use replay
 * protection via LibSQL/SQLite (`used_txids`).
 */
export async function verifyNexa402Payment(
  req: NextRequest,
  endpointPath: string,
  options?: { requireOnChain?: boolean; spotPriceUsd?: number }
): Promise<Nexa402VerificationResult> {
  const startMs = performance.now();
  const config = getNexa402Config(options?.spotPriceUsd, endpointPath);
  const credential = extractPaymentSignature(req);

  // 1. Prepaid Session Pass fast-path (<20ms, zero Rostrum round-trip)
  if (credential.sessionToken && !options?.requireOnChain) {
    const tokenHash = hashSessionToken(credential.sessionToken);
    const consumed = await consumeSessionCredit(tokenHash, config.creditCost);
    if (consumed.ok) {
      const chargedNexa = Number((consumed.session.unitPriceNexa * config.creditCost).toFixed(2));
      return {
        ok: true,
        receipt: {
          mode: "prepaid_session",
          txid: consumed.session.txid,
          txidem: consumed.session.txidem ?? undefined,
          paid_nexa: chargedNexa,
          paid_satoshis: Math.round(chargedNexa * 100),
          recipient_address: config.recipientAddress,
          confirmations: 0,
          mempool_0conf: true,
          verified_via: "prepaid-session-pass",
          verification_ms: Number((performance.now() - startMs).toFixed(2)),
          verified_at: new Date().toISOString(),
          session_prefix: consumed.session.tokenPrefix,
          credits_charged: config.creditCost,
          credits_remaining: consumed.session.creditsRemaining,
          credits_total: consumed.session.creditsTotal,
          session_expires_at: consumed.session.expiresAt,
        },
      };
    }

    const errMap = {
      not_found: {
        error: "invalid_session_token",
        message: "Unknown X-NexaRail-Session token. Mint a prepaid pass via POST /api/v1/sessions.",
      },
      expired: {
        error: "session_expired",
        message: "Prepaid session pass has expired. Mint a new pass via POST /api/v1/sessions.",
      },
      exhausted: {
        error: "session_credits_exhausted",
        message: "Prepaid session pass has 0 credits remaining. Mint a new pass via POST /api/v1/sessions.",
      },
    } as const;

    return {
      ok: false,
      response: createPaymentRequiredResponse({
        ...errMap[consumed.reason],
        config,
        endpointPath,
      }),
    };
  }

  const rawHeader = credential.txid?.trim();

  if (!rawHeader) {
    return {
      ok: false,
      response: createPaymentRequiredResponse({ config, endpointPath }),
    };
  }

  const normalizedTxId = rawHeader.toLowerCase();

  // Optional local-only demo verification mode (disabled in production by default)
  if (config.allowDemoTxid && DEMO_TXID_REGEX.test(normalizedTxId)) {
    if (await isTxidUsed(normalizedTxId)) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: "txid_already_used",
            message:
              "Replay rejected: this transaction ID has already been redeemed for a prior API call.",
            txid: normalizedTxId,
          },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }

    const recorded = await recordUsedTxid({
      txid: normalizedTxId,
      txidem: normalizedTxId,
      recipientAddress: config.recipientAddress,
      paidSatoshis: Number(config.amountSatoshis),
      paidNexa: Number(UnitUtils.formatNEXA(config.amountSatoshis)),
      confirmations: 0,
      endpoint: endpointPath,
      verifiedVia: "local-demo-sandbox",
    });

    if (!recorded) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: "txid_already_used",
            message: "Replay rejected: transaction ID was concurrently consumed.",
            txid: normalizedTxId,
          },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }

    return {
      ok: true,
      receipt: {
        txid: normalizedTxId,
        paid_nexa: Number(UnitUtils.formatNEXA(config.amountSatoshis)),
        paid_satoshis: Number(config.amountSatoshis),
        recipient_address: config.recipientAddress,
        confirmations: 0,
        mempool_0conf: true,
        verified_via: "local-demo-sandbox",
        verification_ms: Number((performance.now() - startMs).toFixed(2)),
        verified_at: new Date().toISOString(),
        demo_mode: true,
      },
    };
  }

  if (!HEX_64_REGEX.test(normalizedTxId)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "invalid_txid_format",
          message:
            "X-Payment-TxId must be a valid 64-character hexadecimal Nexa transaction ID (txid or txidem).",
          received: rawHeader.slice(0, 80),
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  // Fast-path replay check before hitting Rostrum WebSockets
  if (await isTxidUsed(normalizedTxId)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "txid_already_used",
          message:
            "Replay rejected: this transaction ID has already been redeemed for a prior API call.",
          txid: normalizedTxId,
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  // Validate merchant address configuration before querying chain
  const targets = resolveMerchantTargets(config);

  let verboseTx: RostrumVerboseTransaction | null = null;
  let rawHex: string | null = null;
  let rostrumServer = "unknown";

  try {
    const res = await fetchRostrumTransaction(normalizedTxId);
    verboseTx = res.data;
    rawHex = typeof res.data?.hex === "string" ? res.data.hex : null;
    rostrumServer = res.server;
  } catch (err) {
    if (err instanceof RostrumRpcError) {
      // Some nodes reject verbose=true; fall back to raw hex + libnexa-ts parser
      if (err.message.toLowerCase().includes("verbose")) {
        try {
          const rawRes = await fetchRostrumRawTransaction(normalizedTxId);
          rawHex = rawRes.data;
          rostrumServer = rawRes.server;
        } catch (rawErr) {
          return {
            ok: false,
            response: createPaymentRequiredResponse({
              error: "transaction_not_found",
              message:
                "Transaction not found in Nexa mempool or blockchain. Broadcast the transaction and retry.",
              diagnostic: {
                txid: normalizedTxId,
                rostrum_error:
                  rawErr instanceof Error ? rawErr.message : String(rawErr),
              },
              config,
            }),
          };
        }
      } else {
        return {
          ok: false,
          response: createPaymentRequiredResponse({
            error: "transaction_not_found",
            message:
              "Transaction not found in Nexa mempool or blockchain. Ensure it was broadcast to mainnet and retry.",
            diagnostic: {
              txid: normalizedTxId,
              rostrum_server: err.server,
              rostrum_code: err.code,
              rostrum_error: err.message,
            },
            config,
          }),
        };
      }
    } else {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: "rostrum_unavailable",
            message:
              "Unable to reach Nexa Rostrum verification servers. Please retry shortly.",
            detail: err instanceof Error ? err.message : String(err),
          },
          { status: 503, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
  }

  // Verify transaction outputs via libnexa-ts (authoritative raw parser) + verbose fallback
  let paidSatoshis = 0n;
  let canonicalTxid = verboseTx?.txid?.toLowerCase() || normalizedTxId;
  let canonicalTxidem = verboseTx?.txidem?.toLowerCase();

  if (rawHex) {
    const parsed = inspectRawTxWithLibnexa(rawHex, targets);
    if (parsed) {
      paidSatoshis = parsed.paidSatoshis;
      canonicalTxid = parsed.txid;
      canonicalTxidem = parsed.txidem;
    }
  }

  if (paidSatoshis === 0n && verboseTx) {
    paidSatoshis = inspectVerboseVouts(verboseTx, targets);
  }

  // Confirmations: 0 = unconfirmed in mempool (0-conf accepted!)
  const confirmations = Math.max(0, Number(verboseTx?.confirmations ?? 0));

  if (paidSatoshis < config.amountSatoshis) {
    const paidNexaStr = UnitUtils.formatNEXA(paidSatoshis);
    return {
      ok: false,
      response: createPaymentRequiredResponse({
        error: "insufficient_payment",
        message:
          paidSatoshis === 0n
            ? `Transaction ${normalizedTxId} does not contain an output paying merchant address ${config.recipientAddress}.`
            : `Transaction paid ${paidNexaStr} NEXA to ${config.recipientAddress}, but ${config.amountNexa} NEXA is required.`,
        diagnostic: {
          txid: canonicalTxid,
          paid_nexa: paidNexaStr,
          paid_satoshis: Number(paidSatoshis),
          required_nexa: config.amountNexa,
          required_satoshis: Number(config.amountSatoshis),
          confirmations,
          verified_via: rostrumServer,
        },
        config,
      }),
    };
  }

  // Secondary replay guard covering Nexa txid <-> txidem equivalence
  if (await isTxidUsed(canonicalTxid, canonicalTxidem)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "txid_already_used",
          message:
            "Replay rejected: this Nexa transaction (txid/txidem) has already been redeemed.",
          txid: canonicalTxid,
          txidem: canonicalTxidem,
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  const paidNexa = Number(UnitUtils.formatNEXA(paidSatoshis));

  const inserted = await recordUsedTxid({
    txid: canonicalTxid,
    txidem: canonicalTxidem,
    recipientAddress: config.recipientAddress,
    paidSatoshis: Number(paidSatoshis),
    paidNexa,
    confirmations,
    endpoint: endpointPath,
    verifiedVia: rostrumServer,
  });

  if (!inserted) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "txid_already_used",
          message:
            "Replay rejected: this Nexa transaction was already claimed by a concurrent request.",
          txid: canonicalTxid,
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  return {
    ok: true,
    receipt: {
      mode: "onchain_0conf",
      txid: canonicalTxid,
      txidem: canonicalTxidem,
      paid_nexa: paidNexa,
      paid_satoshis: Number(paidSatoshis),
      recipient_address: config.recipientAddress,
      confirmations,
      mempool_0conf: confirmations === 0,
      verified_via: rostrumServer,
      verification_ms: Number((performance.now() - startMs).toFixed(2)),
      verified_at: new Date().toISOString(),
    },
  };
}

/**
 * Higher-order middleware wrapper that protects any Next.js App Router handler
 * with HTTP 402 Nexa 0-conf micropayment verification, x402 v2 dual headers,
 * and Prepaid Session Pass support.
 */
export function withNexa402(
  endpointPath: string,
  handler: (
    req: NextRequest,
    receipt: PaymentVerificationReceipt
  ) => Promise<NextResponse>
) {
  return async function nexa402RouteHandler(
    req: NextRequest
  ): Promise<NextResponse> {
    const snapshot = await getNexaPulseSnapshot();
    const verification = await verifyNexa402Payment(req, endpointPath, {
      spotPriceUsd: snapshot.market.priceUsd,
    });
    if (!verification.ok) {
      return verification.response;
    }
    const response = await handler(req, verification.receipt);
    const config = getNexa402Config(snapshot.market.priceUsd, endpointPath);
    response.headers.set(
      "PAYMENT-RESPONSE",
      encodeX402Header(buildX402V2PaymentResponse(verification.receipt, config.network))
    );
    response.headers.set("X-Payment-Mode", verification.receipt.mode ?? "onchain_0conf");
    if (verification.receipt.credits_remaining !== undefined) {
      response.headers.set(
        "X-Session-Credits-Remaining",
        String(verification.receipt.credits_remaining)
      );
    }
    if (verification.receipt.session_expires_at) {
      response.headers.set(
        "X-Session-Expires-At",
        verification.receipt.session_expires_at
      );
    }
    return response;
  };
}
