import {
  listActiveWebhookSubscriptions,
  markWebhookTriggered,
  recordWebhookFailure,
} from "./db";
import type { TokenActivityItem, WhaleAlert } from "./types";

const BLOCKED_HOST_PATTERNS = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.arpa$/i,
  /\.home$/i,
  /\.lan$/i,
  /(^|\.)nexarail\.com$/i,
  /(^|\.)kanohost\.uk$/i,
  /(^|\.)kanohost\.com$/i,
  /\.workers\.dev$/i,
  /\.nip\.io$/i,
  /\.sslip\.io$/i,
  /\.xip\.io$/i,
  /(^|\.)localtest\.me$/i,
  /(^|\.)lvh\.me$/i,
  /(^|\.)vcap\.me$/i,
  /(^|\.)traefik\.me$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^192\.0\.0\./,
  /^198\.1[89]\./,
  /^(22[4-9]|2[3-5]\d)\./,
  /^\[?::1\]?$/,
];

export function validateWebhookUrl(
  rawUrl: string,
  selfHost = ""
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid URL format. Provide a valid https:// endpoint." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Webhook URL must use HTTPS for secure alert delivery." };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "URL credentials are not allowed." };
  }

  if (parsed.port && parsed.port !== "443") {
    return { ok: false, error: "Only standard HTTPS port 443 is permitted." };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host || !host.includes(".") || host.includes(":") || host.startsWith("[")) {
    return {
      ok: false,
      error: "Public domain or IPv4 HTTPS host required (raw IPv6 and single-label hosts blocked).",
    };
  }

  if (selfHost && host === selfHost.toLowerCase().replace(/\.+$/, "")) {
    return { ok: false, error: "Self-referential gateway URLs are not permitted." };
  }

  if (BLOCKED_HOST_PATTERNS.some((re) => re.test(host))) {
    return { ok: false, error: "Private, loopback, or reserved hosts are not allowed." };
  }

  return { ok: true, url: parsed.toString() };
}

export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  maxRedirects = 3,
  selfHost = ""
): Promise<{ res: Response; finalUrl: string }> {
  let cur = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const chk = validateWebhookUrl(cur, selfHost);
    if (!chk.ok) {
      throw new Error(hop === 0 ? chk.error : "Redirected to a disallowed host.");
    }
    const res = await fetch(chk.url, { ...init, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return { res, finalUrl: chk.url };
      if (hop === maxRedirects) {
        throw new Error("Too many upstream redirects.");
      }
      try {
        cur = new URL(loc, chk.url).toString();
      } catch {
        throw new Error("Invalid upstream redirect location.");
      }
      continue;
    }
    return { res, finalUrl: chk.url };
  }
  throw new Error("Too many upstream redirects.");
}

export async function readCappedBytes(
  res: { headers: Headers; body: ReadableStream<Uint8Array> | null },
  maxBytes: number
): Promise<Uint8Array> {
  const cl = Number(res.headers.get("content-length"));
  if (Number.isFinite(cl) && cl > maxBytes) {
    throw new Error("UPSTREAM_TOO_LARGE");
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("UPSTREAM_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release errors
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function readJsonBody(
  req: { headers: Headers; body: ReadableStream<Uint8Array> | null },
  maxBytes = 32_768
): Promise<
  | { kind: "ok"; data: Record<string, unknown> }
  | { kind: "empty" }
  | { kind: "invalid" }
  | { kind: "too_large" }
> {
  let bytes: Uint8Array;
  try {
    bytes = await readCappedBytes(req, maxBytes);
  } catch (err) {
    if (err instanceof Error && err.message === "UPSTREAM_TOO_LARGE") {
      return { kind: "too_large" };
    }
    return { kind: "invalid" };
  }
  const text = new TextDecoder().decode(bytes).trim();
  if (!text) return { kind: "empty" };
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { kind: "ok", data: parsed as Record<string, unknown> };
    }
    return { kind: "invalid" };
  } catch {
    return { kind: "invalid" };
  }
}

export async function dispatchWebhookAlerts(
  whales: WhaleAlert[],
  tokens: TokenActivityItem[]
): Promise<void> {
  const subs = await listActiveWebhookSubscriptions();
  if (subs.length === 0) return;

  const liveWhales = whales
    .filter((w) => w.isLiveOnChain)
    .sort((a, b) => String(b.timestampIso || "").localeCompare(String(a.timestampIso || "")));
  const liveTokens = tokens
    .slice()
    .sort((a, b) => String(b.timestampIso || "").localeCompare(String(a.timestampIso || "")));

  await Promise.allSettled(
    subs.map(async (sub) => {
      const check = validateWebhookUrl(sub.url);
      if (!check.ok) return;

      const watermark = String(sub.lastTriggeredAt || sub.createdAt || "");
      let eventName: "whale_alert" | "token_activity" | null = null;
      let eventTxid: string | null = null;
      let eventTimestamp = "";
      let payload: Record<string, unknown> | null = null;

      if (sub.eventType === "whale_alert" || sub.eventType === "all") {
        const match = liveWhales.find(
          (w) =>
            w.amountNexa >= sub.minAmountNexa &&
            w.txid !== sub.lastTriggeredTxid &&
            String(w.timestampIso || "") > watermark
        );
        if (match) {
          eventName = "whale_alert";
          eventTxid = match.txid;
          eventTimestamp = String(match.timestampIso || "");
          payload = {
            event: "whale_alert",
            subscription_id: sub.id,
            label: sub.label,
            txid: match.txid,
            amount_nexa: match.amountNexa,
            amount_usd: match.amountUsd,
            confirmations: match.confirmations,
            direction: match.direction,
            explorer_url: `https://explorer.nexa.org/tx/${match.txid}`,
            timestamp: match.timestampIso,
          };
        }
      }

      if (!payload && (sub.eventType === "token_activity" || sub.eventType === "all")) {
        const tok = liveTokens.find(
          (t) =>
            t.txid !== sub.lastTriggeredTxid &&
            String(t.timestampIso || "") > watermark
        );
        if (tok) {
          eventName = "token_activity";
          eventTxid = tok.txid;
          eventTimestamp = String(tok.timestampIso || "");
          payload = {
            event: "token_activity",
            subscription_id: sub.id,
            label: sub.label,
            txid: tok.txid,
            token_id_hex: tok.tokenIdHex,
            ticker: tok.ticker,
            name: tok.name,
            quantity: tok.quantity,
            explorer_url: `https://explorer.nexa.org/tx/${tok.txid}`,
            timestamp: tok.timestampIso,
          };
        }
      }

      if (!payload || !eventName || !eventTxid) return;

      try {
        const res = await fetch(check.url, {
          method: "POST",
          redirect: "manual",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "NexaRail-Webhook/2.0",
            "X-NexaRail-Event": eventName,
            "X-NexaRail-TxId": eventTxid,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(4500),
        });

        if (res.ok) {
          await markWebhookTriggered(sub.id, eventTxid, eventTimestamp);
        } else {
          await recordWebhookFailure(sub.id, sub.failCount ?? 0);
        }
      } catch {
        await recordWebhookFailure(sub.id, sub.failCount ?? 0);
      }
    })
  );
}
