import { NextRequest, NextResponse } from "next/server";
import { Address, ScriptFactory, Transaction, UnitUtils } from "libnexa-ts";
import { isTxidUsed, recordUsedTxid } from "./db";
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

export interface Nexa402Config {
  chain: "nexa";
  network: "mainnet" | "testnet";
  recipientAddress: string;
  isDefaultPlaceholderAddress: boolean;
  amountNexa: string;
  amountSatoshis: bigint;
  pricingMode: "fixed_nexa" | "dynamic_usd";
  targetUsd?: number;
  spotPriceUsd: number;
  protocol: "x402-nexa-0conf";
  allowDemoTxid: boolean;
}

const DEFAULT_SPOT_USD = 0.000000314;

export function getNexa402Config(spotPriceUsd = DEFAULT_SPOT_USD): Nexa402Config {
  const networkEnv = process.env.NEXA_NETWORK?.trim().toLowerCase();
  const network: "mainnet" | "testnet" =
    networkEnv === "testnet" ? "testnet" : "mainnet";

  const configuredAddress = process.env.MERCHANT_NEXA_ADDRESS?.trim();
  const isDefaultPlaceholderAddress =
    !configuredAddress || configuredAddress === DEFAULT_EXAMPLE_MERCHANT;
  const recipientAddress = configuredAddress || DEFAULT_EXAMPLE_MERCHANT;

  const safeSpot =
    Number.isFinite(spotPriceUsd) && spotPriceUsd > 0 ? spotPriceUsd : DEFAULT_SPOT_USD;

  const rawUsdTarget = Number(process.env.NEXA_PRICE_USD?.trim());
  const useDynamicUsd = Number.isFinite(rawUsdTarget) && rawUsdTarget > 0;

  let amountSatoshis: bigint;
  let normalizedAmountNexa: string;
  let pricingMode: "fixed_nexa" | "dynamic_usd" = "fixed_nexa";
  let targetUsd: number | undefined;

  if (useDynamicUsd) {
    pricingMode = "dynamic_usd";
    targetUsd = rawUsdTarget;
    const computedNexa = Math.max(100, Math.ceil(rawUsdTarget / safeSpot));
    normalizedAmountNexa = String(computedNexa);
    amountSatoshis = BigInt(computedNexa) * 100n;
  } else {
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
    targetUsd,
    spotPriceUsd: safeSpot,
    protocol: "x402-nexa-0conf",
    allowDemoTxid: process.env.NEXA402_ALLOW_DEMO_TXID?.trim().toLowerCase() === "true",
  };
}

export function buildPaymentInvoice(config = getNexa402Config()): PaymentInvoice {
  const baseUrl =
    process.env.NEXT_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "") || "";
  const amountNum = Number(config.amountNexa);
  const safeSpot = config.spotPriceUsd > 0 ? config.spotPriceUsd : DEFAULT_SPOT_USD;

  return {
    chain: config.chain,
    network: config.network,
    recipient_address: config.recipientAddress,
    amount_nexa: config.amountNexa,
    amount_satoshis: Number(config.amountSatoshis),
    amount_usd_estimate: Number((amountNum * safeSpot).toFixed(6)),
    pricing_mode: config.pricingMode,
    ...(config.targetUsd !== undefined ? { target_usd: config.targetUsd } : {}),
    dynamic_usd_preview_nexa: {
      tier_pulse_001: Math.max(100, Math.ceil(0.001 / safeSpot)),
      tier_data_005: Math.max(100, Math.ceil(0.005 / safeSpot)),
      tier_webhook_025: Math.max(100, Math.ceil(0.025 / safeSpot)),
    },
    payment_protocol: config.protocol,
    confirmations_required: 0,
    header_name: "X-Payment-TxId",
    discovery_url: `${baseUrl}/llms.txt`,
  };
}

export function createPaymentRequiredResponse(options?: {
  error?: string;
  message?: string;
  diagnostic?: Record<string, unknown>;
  config?: Nexa402Config;
}): NextResponse {
  const config = options?.config ?? getNexa402Config();
  const invoice = buildPaymentInvoice(config);

  const body = {
    error: options?.error ?? "payment_required",
    message:
      options?.message ??
      `Send at least ${invoice.amount_nexa} NEXA (~$${invoice.amount_usd_estimate.toFixed(6)} USD) to ${invoice.recipient_address} and retry with the X-Payment-TxId header (0-conf accepted).`,
    chain: invoice.chain,
    network: invoice.network,
    recipient_address: invoice.recipient_address,
    amount_nexa: invoice.amount_nexa,
    amount_usd_estimate: invoice.amount_usd_estimate,
    pricing_mode: invoice.pricing_mode,
    payment_protocol: invoice.payment_protocol,
    payment: invoice,
    ...(options?.diagnostic ? { diagnostic: options.diagnostic } : {}),
  };

  return NextResponse.json(body, {
    status: 402,
    headers: {
      "Cache-Control": "no-store",
      "X-Payment-Protocol": invoice.payment_protocol,
      "X-Payment-Chain": invoice.chain,
      "X-Payment-Network": invoice.network,
      "X-Payment-Recipient": invoice.recipient_address,
      "X-Payment-Amount-Nexa": invoice.amount_nexa,
      "X-Payment-Amount-Satoshis": String(invoice.amount_satoshis),
      "X-Payment-Amount-Usd": String(invoice.amount_usd_estimate),
      "X-Payment-Pricing-Mode": invoice.pricing_mode,
      "WWW-Authenticate": `Nexa402 realm="NexaPulse", chain="${invoice.chain}", network="${invoice.network}", recipient="${invoice.recipient_address}", amount="${invoice.amount_nexa}", protocol="${invoice.payment_protocol}"`,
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
    if (!spk) continue;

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
  endpointPath: string
): Promise<Nexa402VerificationResult> {
  const startMs = performance.now();
  const config = getNexa402Config();
  const rawHeader = req.headers.get("x-payment-txid")?.trim();

  if (!rawHeader) {
    return {
      ok: false,
      response: createPaymentRequiredResponse({ config }),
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
 * with HTTP 402 Nexa 0-conf micropayment verification.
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
    const verification = await verifyNexa402Payment(req, endpointPath);
    if (!verification.ok) {
      return verification.response;
    }
    return handler(req, verification.receipt);
  };
}
