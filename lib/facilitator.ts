import { Address, ScriptFactory, Transaction, UnitUtils } from "libnexa-ts";
import {
  isFacilitatorTxSettled,
  recordFacilitatorSettlement,
} from "./db";
import {
  fetchRostrumRawTransaction,
  fetchRostrumTransaction,
  RostrumRpcError,
} from "./rostrum";
import type { RostrumVerboseTransaction } from "./types";

const HEX_64_REGEX = /^[0-9a-f]{64}$/i;
const NEXA_ADDR_REGEX = /^(nexa|nexatest):[a-z0-9]{38,90}$/i;

function bareAddr(addr: string): string {
  const lower = addr.trim().toLowerCase();
  const idx = lower.indexOf(":");
  return idx >= 0 ? lower.slice(idx + 1) : lower;
}

export function isValidNexaCashAddr(addr: string): boolean {
  const clean = addr.trim();
  if (!clean || (clean !== clean.toLowerCase() && clean !== clean.toUpperCase())) {
    return false;
  }
  const net: "mainnet" | "testnet" =
    process.env.NEXA_NETWORK?.trim().toLowerCase() === "testnet"
      ? "testnet"
      : "mainnet";
  if (!NEXA_ADDR_REGEX.test(clean)) return false;
  try {
    return Address.isValid(clean, net);
  } catch {
    return false;
  }
}

export function decodePaymentHeaderTxid(input: string): string | null {
  const clean = input.trim();
  if (!clean) return null;
  if (HEX_64_REGEX.test(clean)) return clean.toLowerCase();

  const tryObj = (raw: string): string | null => {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const inner =
        obj.payload && typeof obj.payload === "object"
          ? (obj.payload as Record<string, unknown>)
          : obj;
      const cand =
        inner.txid ??
        inner.txidem ??
        inner.transaction ??
        inner.signature ??
        obj.txid ??
        obj.txidem ??
        obj.transaction;
      if (typeof cand === "string" && HEX_64_REGEX.test(cand.trim())) {
        return cand.trim().toLowerCase();
      }
    } catch {
      return null;
    }
    return null;
  };

  const direct = tryObj(clean);
  if (direct) return direct;

  try {
    const decoded = Buffer.from(clean, "base64").toString("utf8");
    return tryObj(decoded);
  } catch {
    return null;
  }
}

export const HIGH_VALUE_AUTO_CONF_USD = 5;

export function computeMinConfirmations(
  requested: unknown,
  priceNexa: number,
  spotUsd: number
): number {
  const req = Math.min(6, Math.max(0, Math.round(Number(requested) || 0)));
  const safeSpot = Number.isFinite(spotUsd) && spotUsd > 0 ? spotUsd : 0.000000314;
  const usdValue = Number(priceNexa || 0) * safeSpot;
  return usdValue >= HIGH_VALUE_AUTO_CONF_USD ? Math.max(1, req) : req;
}

export interface FacilitatorVerifyInput {
  txid: string;
  payTo: string;
  minAmountSatoshis: number;
  minConfirmations?: number;
  consume?: boolean;
  resourceSlug?: string | null;
  settlementScope?: string | null;
}

export interface FacilitatorVerifyOutput {
  valid: boolean;
  isValid: boolean;
  settled: boolean;
  alreadySettled: boolean;
  error?: string;
  reason?: string;
  txid: string;
  txidem?: string | null;
  payTo: string;
  paidSatoshis: number;
  paidNexa: number;
  requiredSatoshis: number;
  requiredNexa: number;
  confirmations: number;
  currentConfirmations: number;
  requiredConfirmations: number;
  doNotRepay?: boolean;
  retryWithSameTxId?: boolean;
  retryAfterSeconds?: number;
  mempool0Conf: boolean;
  verifiedVia: string;
  verificationMs: number;
  verifiedAt: string;
}

export async function verifyAndOptionallySettle(
  input: FacilitatorVerifyInput
): Promise<FacilitatorVerifyOutput> {
  const t0 = performance.now();
  const txidNorm = input.txid.trim().toLowerCase();
  const payToCanon = input.payTo.trim().toLowerCase();
  const payToBare = bareAddr(payToCanon);
  const dbRecipientKey = input.settlementScope
    ? `bazaar:${input.settlementScope}:${payToCanon}`
    : payToCanon;
  const reqSats = Math.max(100, Math.round(input.minAmountSatoshis));
  const reqNexa = Number((reqSats / 100).toFixed(2));
  const reqConf = Math.min(6, Math.max(0, Math.round(Number(input.minConfirmations) || 0)));
  const nowIso = new Date().toISOString();

  const fail = (
    error: string,
    reason: string,
    extra: Partial<FacilitatorVerifyOutput> = {}
  ): FacilitatorVerifyOutput => ({
    valid: false,
    isValid: false,
    settled: false,
    alreadySettled: false,
    error,
    reason,
    txid: txidNorm,
    txidem: null,
    payTo: payToCanon,
    paidSatoshis: 0,
    paidNexa: 0,
    requiredSatoshis: reqSats,
    requiredNexa: reqNexa,
    confirmations: 0,
    currentConfirmations: 0,
    requiredConfirmations: reqConf,
    mempool0Conf: false,
    verifiedVia: "none",
    verificationMs: Number((performance.now() - t0).toFixed(2)),
    verifiedAt: nowIso,
    ...extra,
  });

  if (!HEX_64_REGEX.test(txidNorm)) {
    return fail("invalid_txid_format", "txid must be a 64-character hex Nexa txid or txidem.");
  }
  if (!isValidNexaCashAddr(payToCanon)) {
    return fail("invalid_pay_to", "payTo must be a valid Nexa CashAddr (e.g. nexa:nqtsq5g5...).");
  }

  const preSettled = await isFacilitatorTxSettled(txidNorm, dbRecipientKey);
  if (preSettled && input.consume) {
    return fail(
      "already_settled",
      "Replay rejected: this txid/txidem was already settled for this payTo recipient.",
      { alreadySettled: true }
    );
  }

  let expectedScriptHex: string | null = null;
  try {
    const parsed = Address.fromString(payToCanon);
    expectedScriptHex = ScriptFactory.buildOutFromAddress(parsed).toHex().toLowerCase();
  } catch {
    expectedScriptHex = null;
  }

  let verboseTx: RostrumVerboseTransaction | null = null;
  let rawHex: string | null = null;
  let rostrumServer = "unknown";

  try {
    const res = await fetchRostrumTransaction(txidNorm);
    verboseTx = res.data;
    rawHex = typeof res.data?.hex === "string" ? res.data.hex : null;
    rostrumServer = res.server;
  } catch (err) {
    if (err instanceof RostrumRpcError && err.message.toLowerCase().includes("verbose")) {
      try {
        const rawRes = await fetchRostrumRawTransaction(txidNorm);
        rawHex = rawRes.data;
        rostrumServer = rawRes.server;
      } catch (rawErr) {
        return fail(
          "transaction_not_found",
          rawErr instanceof Error ? rawErr.message : "Transaction not found on Nexa Rostrum."
        );
      }
    } else if (err instanceof RostrumRpcError) {
      return fail("transaction_not_found", err.message, { verifiedVia: err.server });
    } else {
      return fail(
        "rostrum_unavailable",
        err instanceof Error ? err.message : "Rostrum unreachable."
      );
    }
  }

  let paidSats = 0n;
  let canonicalTxid = verboseTx?.txid?.toLowerCase() || txidNorm;
  let canonicalTxidem = verboseTx?.txidem?.toLowerCase() ?? null;

  if (rawHex) {
    try {
      const tx = new Transaction(rawHex);
      canonicalTxid = tx.id.toLowerCase();
      canonicalTxidem = tx.idem.toLowerCase();
      for (const out of tx.outputs) {
        if (out.groupData) continue;
        const hex = out.scriptPubKey.toHex().toLowerCase();
        const outAddr = out.address?.toLowerCase() ?? "";
        const okHex = expectedScriptHex !== null && hex === expectedScriptHex;
        const okAddr =
          outAddr.length > 0 &&
          (outAddr === payToCanon || bareAddr(outAddr) === payToBare);
        if (okHex || okAddr) paidSats += out.value;
      }
    } catch {
      // Fall back to verbose vouts below
    }
  }

  if (paidSats === 0n && verboseTx) {
    for (const vout of verboseTx.vout ?? []) {
      const spk = vout.scriptPubKey;
      if (!spk || spk.group || spk.token_id_hex) continue;
      const okHex =
        expectedScriptHex !== null &&
        typeof spk.hex === "string" &&
        spk.hex.toLowerCase() === expectedScriptHex;
      const addrs = [
        ...(typeof spk.address === "string" ? [spk.address] : []),
        ...(Array.isArray(spk.addresses) ? spk.addresses : []),
      ];
      const okAddr = addrs.some(
        (a) => a.toLowerCase() === payToCanon || bareAddr(a) === payToBare
      );
      if (okHex || okAddr) {
        if (typeof vout.value_satoshi === "number") {
          paidSats += BigInt(Math.round(vout.value_satoshi));
        } else {
          const coin = vout.value_coin ?? vout.value ?? 0;
          paidSats += BigInt(Math.round(Number(coin) * 100));
        }
      }
    }
  }

  const paidSatsNum = Number(paidSats);
  const paidNexa = Number(UnitUtils.formatNEXA(paidSats));
  const confirmations = Math.max(0, Number(verboseTx?.confirmations ?? 0));

  if (paidSatsNum < reqSats) {
    return fail(
      "insufficient_payment",
      paidSatsNum === 0
        ? `Transaction ${canonicalTxid} does not pay ${payToCanon}.`
        : `Transaction paid ${paidNexa} NEXA to ${payToCanon}, required ${reqNexa} NEXA.`,
      {
        txid: canonicalTxid,
        txidem: canonicalTxidem,
        paidSatoshis: paidSatsNum,
        paidNexa,
        confirmations,
        currentConfirmations: confirmations,
        mempool0Conf: confirmations === 0,
        verifiedVia: rostrumServer,
      }
    );
  }

  if (confirmations < reqConf) {
    return fail(
      "insufficient_confirmations",
      `Transaction has ${confirmations} confirmation(s), but ${reqConf} confirmation(s) required for this payment tier. Retry with the same txid once confirmed.`,
      {
        txid: canonicalTxid,
        txidem: canonicalTxidem,
        paidSatoshis: paidSatsNum,
        paidNexa,
        confirmations,
        currentConfirmations: confirmations,
        mempool0Conf: confirmations === 0,
        verifiedVia: rostrumServer,
        doNotRepay: true,
        retryWithSameTxId: true,
        retryAfterSeconds: 30,
      }
    );
  }

  const settledNow =
    preSettled || (await isFacilitatorTxSettled(canonicalTxid, dbRecipientKey, canonicalTxidem ?? undefined));
  if (settledNow && input.consume) {
    return fail(
      "already_settled",
      "Replay rejected: this transaction (txid/txidem) was already settled for this payTo recipient.",
      {
        alreadySettled: true,
        txid: canonicalTxid,
        txidem: canonicalTxidem,
        paidSatoshis: paidSatsNum,
        paidNexa,
        confirmations,
        currentConfirmations: confirmations,
        mempool0Conf: confirmations === 0,
        verifiedVia: rostrumServer,
      }
    );
  }

  let didSettle = false;
  if (input.consume) {
    didSettle = await recordFacilitatorSettlement({
      txid: canonicalTxid,
      txidem: canonicalTxidem,
      recipientAddress: dbRecipientKey,
      paidSatoshis: paidSatsNum,
      paidNexa,
      confirmations,
      verifiedVia: rostrumServer,
      resourceSlug: input.resourceSlug ?? null,
    });
    if (!didSettle) {
      return fail(
        "already_settled",
        "Replay rejected: transaction settled concurrently.",
        {
          alreadySettled: true,
          txid: canonicalTxid,
          txidem: canonicalTxidem,
          paidSatoshis: paidSatsNum,
          paidNexa,
          confirmations,
          currentConfirmations: confirmations,
          mempool0Conf: confirmations === 0,
          verifiedVia: rostrumServer,
        }
      );
    }
  }

  return {
    valid: true,
    isValid: true,
    settled: didSettle,
    alreadySettled: settledNow,
    txid: canonicalTxid,
    txidem: canonicalTxidem,
    payTo: payToCanon,
    paidSatoshis: paidSatsNum,
    paidNexa,
    requiredSatoshis: reqSats,
    requiredNexa: reqNexa,
    confirmations,
    currentConfirmations: confirmations,
    requiredConfirmations: reqConf,
    mempool0Conf: confirmations === 0,
    verifiedVia: rostrumServer,
    verificationMs: Number((performance.now() - t0).toFixed(2)),
    verifiedAt: new Date().toISOString(),
  };
}
