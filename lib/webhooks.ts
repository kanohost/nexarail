import { listActiveWebhookSubscriptions, markWebhookTriggered } from "./db";
import type { TokenActivityItem, WhaleAlert } from "./types";

const BLOCKED_HOST_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^\[?::1\]?$/,
];

export function validateWebhookUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid URL format. Provide a valid https:// webhook endpoint." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Webhook URL must use HTTPS for secure alert delivery." };
  }

  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_HOST_PATTERNS.some((re) => re.test(host))) {
    return { ok: false, error: "Private, loopback, or local webhook hosts are not allowed." };
  }

  return { ok: true, url: parsed.toString() };
}

export async function dispatchWebhookAlerts(
  whales: WhaleAlert[],
  tokens: TokenActivityItem[]
): Promise<void> {
  const subs = await listActiveWebhookSubscriptions();
  if (subs.length === 0) return;

  const liveWhales = whales.filter((w) => w.isLiveOnChain);

  await Promise.allSettled(
    subs.map(async (sub) => {
      let eventName: "whale_alert" | "token_activity" | null = null;
      let eventTxid: string | null = null;
      let payload: Record<string, unknown> | null = null;

      if (sub.eventType === "whale_alert" || sub.eventType === "all") {
        const match = liveWhales.find(
          (w) => w.amountNexa >= sub.minAmountNexa && w.txid !== sub.lastTriggeredTxid
        );
        if (match) {
          eventName = "whale_alert";
          eventTxid = match.txid;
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
        const tok = tokens.find((t) => t.txid !== sub.lastTriggeredTxid);
        if (tok) {
          eventName = "token_activity";
          eventTxid = tok.txid;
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

      const check = validateWebhookUrl(sub.url);
      if (!check.ok) return;

      const res = await fetch(check.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "NexaPulse-Webhook/2.0",
          "X-NexaPulse-Event": eventName,
          "X-NexaPulse-TxId": eventTxid,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(4500),
      });

      if (res.ok) {
        await markWebhookTriggered(sub.id, eventTxid);
      }
    })
  );
}
