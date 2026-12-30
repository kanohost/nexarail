import fs from "node:fs";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";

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
    ],
    "write"
  );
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
}> {
  try {
    const client = await getClient();
    const res = await client.execute(
      `SELECT COUNT(*) AS count, COALESCE(SUM(paid_nexa), 0) AS total_nexa FROM used_txids`
    );
    const row = res.rows[0];
    return {
      settledPayments: Number(row?.count ?? 0),
      totalNexaEarned: Number(row?.total_nexa ?? 0),
    };
  } catch {
    return { settledPayments: 0, totalNexaEarned: 0 };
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
