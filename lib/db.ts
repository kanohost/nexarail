import fs from "node:fs";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import type {
  BazaarRouteRecord,
  SessionPassRecord,
  WebhookSubscriptionRecord,
} from "./types";

export interface UsedTxidRecord {
  txid: string;
  txidem?: string;
  recipientAddress: string;
  paidSatoshis: number;
  paidNexa: number;
  confirmations: number;
  endpoint: string;
  verifiedVia: string;
}

interface GlobalDbState {
  client: Client | null;
  initPromise: Promise<void> | null;
}

const globalForDb = globalThis as unknown as { __nexapulseDb?: GlobalDbState };
const dbState: GlobalDbState =
  globalForDb.__nexapulseDb ??
  (globalForDb.__nexapulseDb = { client: null, initPromise: null });

function resolveDbUrl(): string {
  const configured = process.env.LIBSQL_URL?.trim();
  if (configured && configured.length > 0) {
    if (configured.startsWith("file:") && configured !== "file::memory:") {
      const filePath = configured.slice("file:".length);
      const absolutePath = path.isAbsolute(filePath)
        ? filePath
        : path.resolve(/*turbopackIgnore: true*/ process.cwd(), filePath);
      const dir = path.dirname(absolutePath);
      if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) {
        fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
      }
      return `file:${absolutePath}`;
    }
    return configured;
  }

  const defaultDir = path.join(/*turbopackIgnore: true*/ process.cwd(), "data");
  if (!fs.existsSync(/*turbopackIgnore: true*/ defaultDir)) {
    fs.mkdirSync(/*turbopackIgnore: true*/ defaultDir, { recursive: true });
  }
  return `file:${path.join(defaultDir, "nexapulse.db")}`;
}

async function getClient(): Promise<Client> {
  if (!dbState.client) {
    const url = resolveDbUrl();
    const authToken = process.env.LIBSQL_AUTH_TOKEN?.trim() || undefined;
    dbState.client = createClient({ url, authToken });
  }

  if (!dbState.initPromise) {
    dbState.initPromise = initializeSchema(dbState.client).catch((err) => {
      dbState.initPromise = null;
      throw err;
    });
  }

  await dbState.initPromise;
  return dbState.client;
}

async function initializeSchema(client: Client): Promise<void> {
  await client.batch(
    [
      `CREATE TABLE IF NOT EXISTS used_txids (
        txid TEXT PRIMARY KEY,
        txidem TEXT,
        recipient_address TEXT NOT NULL,
        paid_satoshis INTEGER NOT NULL,
        paid_nexa REAL NOT NULL,
        confirmations INTEGER NOT NULL DEFAULT 0,
        endpoint TEXT NOT NULL,
        verified_via TEXT NOT NULL,
        used_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_used_txids_txidem ON used_txids (txidem)`,
      `CREATE TABLE IF NOT EXISTS market_cache (
        cache_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        cached_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS webhook_subscriptions (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        label TEXT,
        min_amount_nexa REAL NOT NULL DEFAULT 1000000,
        event_type TEXT NOT NULL DEFAULT 'whale_alert',
        payment_txid TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_triggered_at TEXT,
        last_triggered_txid TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        fail_count INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS session_passes (
        token_hash TEXT PRIMARY KEY,
        token_prefix TEXT NOT NULL,
        txid TEXT NOT NULL UNIQUE,
        txidem TEXT,
        paid_satoshis INTEGER NOT NULL,
        paid_nexa REAL NOT NULL,
        unit_price_nexa REAL NOT NULL,
        credits_total INTEGER NOT NULL,
        credits_remaining INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_used_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_session_passes_expires ON session_passes (expires_at)`,
      `CREATE TABLE IF NOT EXISTS facilitator_verifications (
        txid TEXT NOT NULL,
        txidem TEXT,
        recipient_address TEXT NOT NULL,
        paid_satoshis INTEGER NOT NULL,
        paid_nexa REAL NOT NULL,
        confirmations INTEGER NOT NULL DEFAULT 0,
        verified_via TEXT NOT NULL,
        resource_slug TEXT,
        verified_at TEXT NOT NULL,
        PRIMARY KEY (txid, recipient_address)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_fac_txidem ON facilitator_verifications (txidem, recipient_address)`,
      `CREATE TABLE IF NOT EXISTS bazaar_routes (
        slug TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        target_url TEXT NOT NULL,
        http_method TEXT NOT NULL DEFAULT 'GET',
        merchant_address TEXT NOT NULL,
        price_nexa REAL NOT NULL,
        min_confirmations INTEGER NOT NULL DEFAULT 0,
        category TEXT NOT NULL DEFAULT 'api',
        listing_txid TEXT NOT NULL,
        calls_count INTEGER NOT NULL DEFAULT 0,
        total_nexa_earned REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active'
      )`,
      `CREATE INDEX IF NOT EXISTS idx_bazaar_status ON bazaar_routes (status, calls_count DESC)`,
      `CREATE TABLE IF NOT EXISTS whale_events (
        txid TEXT PRIMARY KEY,
        txidem TEXT,
        amount_nexa REAL NOT NULL,
        amount_usd REAL NOT NULL,
        size_bytes INTEGER,
        direction TEXT NOT NULL,
        confirmations INTEGER NOT NULL DEFAULT 0,
        height INTEGER,
        timestamp_iso TEXT NOT NULL,
        from_label TEXT NOT NULL,
        to_label TEXT NOT NULL,
        seen_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_whale_events_ts ON whale_events (timestamp_iso DESC)`,
    ],
    "write"
  );

  try {
    await client.execute(
      `ALTER TABLE webhook_subscriptions ADD COLUMN fail_count INTEGER NOT NULL DEFAULT 0`
    );
  } catch {
    // Column already exists on migrated databases
  }
  try {
    await client.execute(
      `ALTER TABLE bazaar_routes ADD COLUMN min_confirmations INTEGER NOT NULL DEFAULT 0`
    );
  } catch {
    // Column already exists on migrated databases
  }
}

/**
 * Checks whether a Nexa transaction (by txid or txidem) has already been
 * redeemed against this gateway to prevent replay attacks.
 */
export async function isTxidUsed(txid: string, txidem?: string): Promise<boolean> {
  const normalizedTxid = txid.toLowerCase();
  const normalizedTxidem = txidem?.toLowerCase() ?? normalizedTxid;
  const client = await getClient();

  const result = await client.execute({
    sql: `SELECT txid FROM used_txids WHERE txid = ? OR txidem = ? OR txid = ? LIMIT 1`,
    args: [normalizedTxid, normalizedTxid, normalizedTxidem],
  });

  return result.rows.length > 0;
}

/**
 * Atomically records a verified payment transaction ID so it cannot be replayed.
 * Returns false if a concurrent request inserted the same txid first.
 */
export async function recordUsedTxid(record: UsedTxidRecord): Promise<boolean> {
  const client = await getClient();
  const normalizedTxid = record.txid.toLowerCase();
  const normalizedTxidem = record.txidem?.toLowerCase() ?? null;

  try {
    const result = await client.execute({
      sql: `INSERT OR IGNORE INTO used_txids (
        txid,
        txidem,
        recipient_address,
        paid_satoshis,
        paid_nexa,
        confirmations,
        endpoint,
        verified_via,
        used_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        normalizedTxid,
        normalizedTxidem,
        record.recipientAddress,
        record.paidSatoshis,
        record.paidNexa,
        record.confirmations,
        record.endpoint,
        record.verifiedVia,
        new Date().toISOString(),
      ],
    });
    return (result.rowsAffected ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function getGatewayStats(): Promise<{
  settledPayments: number;
  totalNexaEarned: number;
  activeWebhooks: number;
}> {
  try {
    const client = await getClient();
    const [txRes, whRes] = await Promise.all([
      client.execute(
        `SELECT COUNT(*) AS count, COALESCE(SUM(paid_nexa), 0) AS total_nexa FROM used_txids`
      ),
      client.execute(
        `SELECT COUNT(*) AS count FROM webhook_subscriptions WHERE status = 'active'`
      ),
    ]);
    const txRow = txRes.rows[0];
    const whRow = whRes.rows[0];
    return {
      settledPayments: Number(txRow?.count ?? 0),
      totalNexaEarned: Number(txRow?.total_nexa ?? 0),
      activeWebhooks: Number(whRow?.count ?? 0),
    };
  } catch {
    return { settledPayments: 0, totalNexaEarned: 0, activeWebhooks: 0 };
  }
}

export async function createWebhookSubscription(
  sub: WebhookSubscriptionRecord
): Promise<void> {
  const client = await getClient();
  await client.execute({
    sql: `INSERT INTO webhook_subscriptions (
      id, url, label, min_amount_nexa, event_type, payment_txid, created_at, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      sub.id,
      sub.url,
      sub.label,
      sub.minAmountNexa,
      sub.eventType,
      sub.paymentTxid,
      sub.createdAt,
      sub.status,
    ],
  });
}

export async function listActiveWebhookSubscriptions(): Promise<
  WebhookSubscriptionRecord[]
> {
  try {
    const client = await getClient();
    const res = await client.execute(
      `SELECT id, url, label, min_amount_nexa, event_type, payment_txid, created_at,
              last_triggered_at, last_triggered_txid, status, COALESCE(fail_count, 0) AS fail_count
       FROM webhook_subscriptions
       WHERE status = 'active'
       ORDER BY created_at DESC
       LIMIT 25`
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      url: String(r.url),
      label: String(r.label ?? "Whale Alert"),
      minAmountNexa: Number(r.min_amount_nexa ?? 1_000_000),
      eventType:
        r.event_type === "token_activity" || r.event_type === "all"
          ? r.event_type
          : "whale_alert",
      paymentTxid: String(r.payment_txid),
      createdAt: String(r.created_at),
      lastTriggeredAt: r.last_triggered_at ? String(r.last_triggered_at) : null,
      lastTriggeredTxid: r.last_triggered_txid ? String(r.last_triggered_txid) : null,
      failCount: Number(r.fail_count ?? 0),
      status: r.status === "paused" ? "paused" : "active",
    }));
  } catch {
    return [];
  }
}

export async function markWebhookTriggered(
  id: string,
  txid: string,
  eventTimestampIso?: string
): Promise<void> {
  try {
    const client = await getClient();
    const trigIso = new Date(
      Math.max(Date.now(), eventTimestampIso ? Date.parse(eventTimestampIso) || 0 : 0)
    ).toISOString();
    await client.execute({
      sql: `UPDATE webhook_subscriptions
            SET last_triggered_at = ?, last_triggered_txid = ?, fail_count = 0
            WHERE id = ?`,
      args: [trigIso, txid, id],
    });
  } catch {
    // Non-fatal
  }
}

export async function recordWebhookFailure(id: string, currentFailCount = 0): Promise<void> {
  try {
    const client = await getClient();
    const nextFail = currentFailCount + 1;
    await client.execute({
      sql: `UPDATE webhook_subscriptions
            SET fail_count = ?,
                status = CASE WHEN ? >= 10 THEN 'paused' ELSE status END
            WHERE id = ?`,
      args: [nextFail, nextFail, id],
    });
  } catch {
    // Non-fatal
  }
}

export async function readPersistedCache<T>(
  cacheKey: string
): Promise<{ payload: T; cachedAt: number; expiresAt: number } | null> {
  try {
    const client = await getClient();
    const res = await client.execute({
      sql: `SELECT payload_json, cached_at, expires_at FROM market_cache WHERE cache_key = ? LIMIT 1`,
      args: [cacheKey],
    });
    const row = res.rows[0];
    if (!row || typeof row.payload_json !== "string") return null;
    return {
      payload: JSON.parse(row.payload_json) as T,
      cachedAt: Number(row.cached_at),
      expiresAt: Number(row.expires_at),
    };
  } catch {
    return null;
  }
}

export async function writePersistedCache<T>(
  cacheKey: string,
  payload: T,
  cachedAt: number,
  expiresAt: number
): Promise<void> {
  try {
    const client = await getClient();
    await client.execute({
      sql: `INSERT INTO market_cache (cache_key, payload_json, cached_at, expires_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET
              payload_json = excluded.payload_json,
              cached_at = excluded.cached_at,
              expires_at = excluded.expires_at`,
      args: [cacheKey, JSON.stringify(payload), cachedAt, expiresAt],
    });
  } catch {
    // Non-fatal: in-memory cache remains authoritative when disk is read-only.
  }
}

export async function createSessionPass(record: SessionPassRecord): Promise<void> {
  const client = await getClient();
  await client.execute({
    sql: `INSERT INTO session_passes (
      token_hash, token_prefix, txid, txidem, paid_satoshis, paid_nexa,
      unit_price_nexa, credits_total, credits_remaining, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      record.tokenHash,
      record.tokenPrefix,
      record.txid.toLowerCase(),
      record.txidem ? record.txidem.toLowerCase() : null,
      record.paidSatoshis,
      record.paidNexa,
      record.unitPriceNexa,
      record.creditsTotal,
      record.creditsRemaining,
      record.createdAt,
      record.expiresAt,
    ],
  });
}

export async function getSessionPassByHash(
  tokenHash: string
): Promise<SessionPassRecord | null> {
  const client = await getClient();
  const res = await client.execute({
    sql: `SELECT token_hash, token_prefix, txid, txidem, paid_satoshis, paid_nexa,
                 unit_price_nexa, credits_total, credits_remaining, created_at, expires_at, last_used_at
          FROM session_passes WHERE token_hash = ? LIMIT 1`,
    args: [tokenHash],
  });
  const r = res.rows[0];
  if (!r) return null;
  return {
    tokenHash: String(r.token_hash),
    tokenPrefix: String(r.token_prefix),
    txid: String(r.txid),
    txidem: r.txidem ? String(r.txidem) : null,
    paidSatoshis: Number(r.paid_satoshis),
    paidNexa: Number(r.paid_nexa),
    unitPriceNexa: Number(r.unit_price_nexa),
    creditsTotal: Number(r.credits_total),
    creditsRemaining: Number(r.credits_remaining),
    createdAt: String(r.created_at),
    expiresAt: String(r.expires_at),
    lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
  };
}

export async function consumeSessionCredit(
  tokenHash: string,
  creditCost = 1
): Promise<
  | { ok: true; session: SessionPassRecord }
  | { ok: false; reason: "not_found" | "expired" | "exhausted" }
> {
  const client = await getClient();
  const cost = Math.max(1, Math.round(creditCost));
  const nowIso = new Date().toISOString();
  const upd = await client.execute({
    sql: `UPDATE session_passes
          SET credits_remaining = credits_remaining - ?, last_used_at = ?
          WHERE token_hash = ? AND credits_remaining >= ? AND expires_at > ?`,
    args: [cost, nowIso, tokenHash, cost, nowIso],
  });

  const session = await getSessionPassByHash(tokenHash);
  if ((upd.rowsAffected ?? 0) > 0 && session) {
    return { ok: true, session };
  }
  if (!session) return { ok: false, reason: "not_found" };
  if (session.expiresAt <= nowIso) return { ok: false, reason: "expired" };
  return { ok: false, reason: "exhausted" };
}

export async function refundSessionCredit(
  tokenHash: string,
  creditCost = 1
): Promise<boolean> {
  try {
    const client = await getClient();
    const cost = Math.max(1, Math.round(creditCost));
    const upd = await client.execute({
      sql: `UPDATE session_passes
            SET credits_remaining = MIN(credits_total, credits_remaining + ?)
            WHERE token_hash = ?`,
      args: [cost, tokenHash],
    });
    return (upd.rowsAffected ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function isFacilitatorTxSettled(
  txid: string,
  recipientAddress: string,
  txidem?: string
): Promise<boolean> {
  const client = await getClient();
  const normTx = txid.toLowerCase();
  const normIdem = txidem?.toLowerCase() ?? normTx;
  const normAddr = recipientAddress.toLowerCase();
  const res = await client.execute({
    sql: `SELECT txid FROM facilitator_verifications
          WHERE recipient_address = ? AND (txid = ? OR txidem = ? OR txid = ?)
          LIMIT 1`,
    args: [normAddr, normTx, normTx, normIdem],
  });
  return res.rows.length > 0;
}

export async function recordFacilitatorSettlement(record: {
  txid: string;
  txidem?: string | null;
  recipientAddress: string;
  paidSatoshis: number;
  paidNexa: number;
  confirmations: number;
  verifiedVia: string;
  resourceSlug?: string | null;
}): Promise<boolean> {
  const client = await getClient();
  try {
    const res = await client.execute({
      sql: `INSERT OR IGNORE INTO facilitator_verifications (
        txid, txidem, recipient_address, paid_satoshis, paid_nexa,
        confirmations, verified_via, resource_slug, verified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        record.txid.toLowerCase(),
        record.txidem ? record.txidem.toLowerCase() : null,
        record.recipientAddress.toLowerCase(),
        record.paidSatoshis,
        record.paidNexa,
        record.confirmations,
        record.verifiedVia,
        record.resourceSlug ?? null,
        new Date().toISOString(),
      ],
    });
    return (res.rowsAffected ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function createBazaarRoute(route: {
  slug: string;
  title: string;
  description: string;
  targetUrl: string;
  httpMethod?: string;
  merchantAddress: string;
  priceNexa: number;
  minConfirmations?: number;
  category?: string;
  listingTxid: string;
}): Promise<boolean> {
  const client = await getClient();
  try {
    const res = await client.execute({
      sql: `INSERT INTO bazaar_routes (
        slug, title, description, target_url, http_method,
        merchant_address, price_nexa, min_confirmations, category, listing_txid, created_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
      args: [
        route.slug.toLowerCase(),
        route.title,
        route.description,
        route.targetUrl,
        route.httpMethod || "GET",
        route.merchantAddress.toLowerCase(),
        route.priceNexa,
        Math.min(6, Math.max(0, Math.round(route.minConfirmations ?? 0))),
        route.category || "api",
        route.listingTxid.toLowerCase(),
        new Date().toISOString(),
      ],
    });
    return (res.rowsAffected ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function getBazaarRoute(slug: string): Promise<BazaarRouteRecord | null> {
  const client = await getClient();
  const res = await client.execute({
    sql: `SELECT slug, title, description, target_url, http_method, merchant_address,
                 price_nexa, COALESCE(min_confirmations, 0) AS min_confirmations, category, listing_txid, calls_count, total_nexa_earned, created_at, status
          FROM bazaar_routes WHERE slug = ? LIMIT 1`,
    args: [slug.toLowerCase()],
  });
  const r = res.rows[0];
  if (!r) return null;
  return {
    slug: String(r.slug),
    title: String(r.title),
    description: String(r.description),
    targetUrl: String(r.target_url),
    httpMethod: String(r.http_method || "GET"),
    merchantAddress: String(r.merchant_address),
    priceNexa: Number(r.price_nexa),
    minConfirmations: Number(r.min_confirmations ?? 0),
    category: String(r.category || "api"),
    listingTxid: String(r.listing_txid),
    callsCount: Number(r.calls_count ?? 0),
    totalNexaEarned: Number(r.total_nexa_earned ?? 0),
    createdAt: String(r.created_at),
    status: r.status === "paused" ? "paused" : "active",
  };
}

export async function listBazaarRoutes(limit = 50): Promise<BazaarRouteRecord[]> {
  try {
    const client = await getClient();
    const res = await client.execute({
      sql: `SELECT slug, title, description, target_url, http_method, merchant_address,
                   price_nexa, COALESCE(min_confirmations, 0) AS min_confirmations, category, listing_txid, calls_count, total_nexa_earned, created_at, status
            FROM bazaar_routes WHERE status = 'active'
            ORDER BY calls_count DESC, created_at DESC LIMIT ?`,
      args: [limit],
    });
    return res.rows.map((r) => ({
      slug: String(r.slug),
      title: String(r.title),
      description: String(r.description),
      targetUrl: String(r.target_url),
      httpMethod: String(r.http_method || "GET"),
      merchantAddress: String(r.merchant_address),
      priceNexa: Number(r.price_nexa),
      minConfirmations: Number(r.min_confirmations ?? 0),
      category: String(r.category || "api"),
      listingTxid: String(r.listing_txid),
      callsCount: Number(r.calls_count ?? 0),
      totalNexaEarned: Number(r.total_nexa_earned ?? 0),
      createdAt: String(r.created_at),
      status: r.status === "paused" ? "paused" : "active",
    }));
  } catch {
    return [];
  }
}

export async function recordBazaarCall(slug: string, paidNexa: number): Promise<void> {
  try {
    const client = await getClient();
    await client.execute({
      sql: `UPDATE bazaar_routes
            SET calls_count = calls_count + 1,
                total_nexa_earned = total_nexa_earned + ?
            WHERE slug = ?`,
      args: [paidNexa, slug.toLowerCase()],
    });
  } catch {
    // Non-fatal
  }
}

export async function upsertAndListRecentWhales(
  liveWhales: Array<{
    txid: string;
    txidem?: string;
    amountNexa: number;
    amountUsd: number;
    sizeBytes?: number;
    direction: "consolidation" | "mempool_0conf" | "whale_transfer" | "mining_payout" | "utxo_flow";
    confirmations: number;
    height?: number;
    timestampIso: string;
    fromLabel: string;
    toLabel: string;
    isLiveOnChain: boolean;
  }>,
  tipHeight: number,
  priceUsd: number,
  minNexa = 99_000_000
) {
  try {
    const client = await getClient();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cutoff24h = new Date(nowMs - 86_400_000).toISOString();
    const cutoff48h = new Date(nowMs - 172_800_000).toISOString();

    const trueWhales = liveWhales.filter(
      (w) => w.isLiveOnChain && w.direction !== "mining_payout" && w.amountNexa >= minNexa
    );
    for (const w of trueWhales) {
      await client.execute({
        sql: `INSERT INTO whale_events (
                txid, txidem, amount_nexa, amount_usd, size_bytes, direction,
                confirmations, height, timestamp_iso, from_label, to_label, seen_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(txid) DO UPDATE SET
                confirmations = MAX(whale_events.confirmations, excluded.confirmations),
                amount_usd = excluded.amount_usd,
                height = COALESCE(excluded.height, whale_events.height),
                direction = CASE
                  WHEN excluded.confirmations > 0 AND whale_events.direction = 'mempool_0conf'
                  THEN 'whale_transfer'
                  ELSE whale_events.direction
                END`,
        args: [
          w.txid,
          w.txidem ?? null,
          w.amountNexa,
          w.amountUsd,
          w.sizeBytes ?? null,
          w.direction,
          w.confirmations,
          w.height ?? null,
          w.timestampIso,
          w.fromLabel,
          w.toLabel,
          nowIso,
        ],
      });
    }

    await client.execute({
      sql: `DELETE FROM whale_events WHERE seen_at < ?`,
      args: [cutoff48h],
    });

    const res = await client.execute({
      sql: `SELECT txid, txidem, amount_nexa, size_bytes, direction, confirmations, height, timestamp_iso, from_label, to_label
            FROM whale_events
            WHERE timestamp_iso >= ? AND amount_nexa >= ?
            ORDER BY timestamp_iso DESC, amount_nexa DESC
            LIMIT 8`,
      args: [cutoff24h, minNexa],
    });

    return res.rows.map((r) => {
      const amt = Number(r.amount_nexa);
      const h = r.height != null ? Number(r.height) : undefined;
      const confs =
        h && tipHeight >= h
          ? tipHeight - h + 1
          : Math.max(0, Number(r.confirmations ?? 0));
      const rawDir = String(r.direction);
      const direction = (
        confs > 0 && rawDir === "mempool_0conf" ? "whale_transfer" : rawDir
      ) as "consolidation" | "mempool_0conf" | "whale_transfer" | "mining_payout" | "utxo_flow";
      return {
        txid: String(r.txid),
        txidem: r.txidem ? String(r.txidem) : undefined,
        amountNexa: amt,
        amountUsd: Number((amt * priceUsd).toFixed(2)),
        sizeBytes: r.size_bytes != null ? Number(r.size_bytes) : undefined,
        direction,
        confirmations: confs,
        height: h,
        timestampIso: String(r.timestamp_iso),
        fromLabel: String(r.from_label),
        toLabel: String(r.to_label),
        isLiveOnChain: true,
      };
    });
  } catch {
    return [];
  }
}


