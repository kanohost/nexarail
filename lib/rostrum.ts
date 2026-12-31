import WebSocket from "ws";
import type {
  RostrumTipHeader,
  RostrumVerboseHeader,
  RostrumVerboseTransaction,
} from "./types";

const DEFAULT_ROSTRUM_SERVERS = [
  "wss://electrum.nexa.org:20004",
  "wss://rostrum.nexa.org:20004",
];

interface JsonRpcResponse<T> {
  jsonrpc?: string;
  id: number;
  result?: T;
  error?: {
    code: number;
    message: string;
  };
}

export class RostrumRpcError extends Error {
  readonly code: number;
  readonly server: string;

  constructor(message: string, code: number, server: string) {
    super(message);
    this.name = "RostrumRpcError";
    this.code = code;
    this.server = server;
  }
}

export interface RostrumCallResult<T> {
  data: T;
  server: string;
  latencyMs: number;
}

export function getConfiguredRostrumServers(): string[] {
  const raw = process.env.NEXA_ROSTRUM_SERVERS?.trim();
  if (!raw) return DEFAULT_ROSTRUM_SERVERS;
  const parsed = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.startsWith("ws://") || s.startsWith("wss://"));
  return parsed.length > 0 ? parsed : DEFAULT_ROSTRUM_SERVERS;
}

function getRostrumTimeoutMs(): number {
  const parsed = Number(process.env.NEXA_ROSTRUM_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed >= 1500 ? parsed : 8000;
}

/**
 * Executes one or more JSON-RPC 2.0 requests over a single short-lived
 * WebSocket connection to a Nexa Rostrum server, with strict timeout and cleanup.
 */
async function executeOnServer<T>(
  serverUrl: string,
  calls: Array<{ method: string; params: unknown[] }>,
  timeoutMs: number
): Promise<T[]> {
  return new Promise<T[]>((resolve, reject) => {
    let settled = false;
    const responses = new Map<number, unknown>();
    let ws: WebSocket | null = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (ws) {
        ws.removeAllListeners();
        if (
          ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING
        ) {
          try {
            ws.terminate();
          } catch {
            // Ignore socket termination errors
          }
        }
        ws = null;
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (results: T[]) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(results);
    };

    const timer = setTimeout(() => {
      fail(new Error(`Rostrum WebSocket timeout after ${timeoutMs}ms (${serverUrl})`));
    }, timeoutMs);

    try {
      ws = new WebSocket(serverUrl, {
        handshakeTimeout: Math.min(timeoutMs, 5000),
      });
    } catch (err) {
      fail(
        err instanceof Error
          ? err
          : new Error(`Failed to initialize WebSocket for ${serverUrl}`)
      );
      return;
    }

    const totalExpected = calls.length;
    const versionRequestId = 0;

    ws.on("open", () => {
      if (!ws || settled) return;
      // Negotiate Electrum/Rostrum protocol version first (id 0), then issue calls (ids 1..N)
      const versionPayload = JSON.stringify({
        jsonrpc: "2.0",
        id: versionRequestId,
        method: "server.version",
        params: ["NexaRail/1.0", "1.4.3"],
      });
      ws.send(versionPayload);

      calls.forEach((call, index) => {
        ws?.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: index + 1,
            method: call.method,
            params: call.params,
          })
        );
      });
    });

    ws.on("message", (rawData: WebSocket.RawData) => {
      if (settled) return;
      const text = rawData.toString("utf8");
      if (text.length > 4_194_304) {
        fail(new Error(`Rostrum response exceeded 4 MB buffer cap (${serverUrl})`));
        return;
      }
      const lines = text.split("\n").filter((l) => l.trim().length > 0);

      for (const line of lines) {
        let parsed: JsonRpcResponse<unknown>;
        try {
          parsed = JSON.parse(line) as JsonRpcResponse<unknown>;
        } catch {
          continue;
        }

        if (typeof parsed.id !== "number") {
          continue;
        }

        if (parsed.id === versionRequestId) {
          // Version handshake reply; ignore errors on older servers
          continue;
        }

        if (parsed.error) {
          fail(
            new RostrumRpcError(
              parsed.error.message || "Unknown Rostrum RPC error",
              parsed.error.code ?? -32000,
              serverUrl
            )
          );
          return;
        }

        responses.set(parsed.id, parsed.result);
        if (responses.size === totalExpected) {
          const ordered: T[] = [];
          for (let i = 1; i <= totalExpected; i++) {
            ordered.push(responses.get(i) as T);
          }
          succeed(ordered);
          return;
        }
      }
    });

    ws.on("error", (err: Error) => {
      fail(new Error(`Rostrum WebSocket error (${serverUrl}): ${err.message}`));
    });

    ws.on("close", (code: number) => {
      if (!settled) {
        fail(
          new Error(
            `Rostrum WebSocket closed unexpectedly with code ${code} (${serverUrl})`
          )
        );
      }
    });
  });
}

/**
 * Executes a Rostrum RPC call with automatic multi-server failover.
 * Note: RPC-level application errors (e.g. transaction not found) are surfaced
 * immediately without wasting latency retrying another server unless transport failed.
 */
async function callWithFailover<T>(
  calls: Array<{ method: string; params: unknown[] }>,
  timeoutMs = getRostrumTimeoutMs()
): Promise<RostrumCallResult<T[]>> {
  const servers = getConfiguredRostrumServers();
  let lastError: Error = new Error("No Rostrum servers configured");

  for (const server of servers) {
    const start = performance.now();
    try {
      const data = await executeOnServer<T>(server, calls, timeoutMs);
      return {
        data,
        server,
        latencyMs: Math.round(performance.now() - start),
      };
    } catch (err) {
      if (err instanceof RostrumRpcError) {
        // Real protocol response from a healthy node (e.g., tx not in mempool/chain)
        throw err;
      }
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError;
}

/**
 * Queries a Nexa Rostrum server for a transaction (mempool 0-conf or confirmed).
 * Returns decoded verbose transaction JSON (including hex, vout, confirmations).
 */
export async function fetchRostrumTransaction(
  txHash: string
): Promise<RostrumCallResult<RostrumVerboseTransaction>> {
  const res = await callWithFailover<RostrumVerboseTransaction>([
    { method: "blockchain.transaction.get", params: [txHash, true] },
  ]);
  return {
    data: res.data[0],
    server: res.server,
    latencyMs: res.latencyMs,
  };
}

/**
 * Fetches raw hex transaction bytes as a fallback if verbose mode is unavailable.
 */
export async function fetchRostrumRawTransaction(
  txHash: string
): Promise<RostrumCallResult<string>> {
  const res = await callWithFailover<string>([
    { method: "blockchain.transaction.get", params: [txHash, false] },
  ]);
  return {
    data: res.data[0],
    server: res.server,
    latencyMs: res.latencyMs,
  };
}

export interface RostrumTelemetryBundle {
  tip: RostrumTipHeader;
  header: RostrumVerboseHeader | null;
  mempoolCount: number;
  relayFee: number;
  server: string;
  latencyMs: number;
}

/**
 * Retrieves live Nexa chain tip, verbose block header, mempool transaction count,
 * and relay fee from Rostrum.
 */
export async function fetchRostrumNetworkTelemetry(
  timeoutMs = 5500
): Promise<RostrumTelemetryBundle> {
  const initial = await callWithFailover<unknown>(
    [
      { method: "blockchain.headers.tip", params: [] },
      { method: "mempool.count", params: [] },
      { method: "blockchain.relayfee", params: [] },
    ],
    timeoutMs
  );

  const tip = initial.data[0] as RostrumTipHeader;
  const rawMempool = initial.data[1];
  const mempoolCount =
    typeof rawMempool === "number"
      ? rawMempool
      : typeof rawMempool === "object" &&
          rawMempool !== null &&
          "count" in rawMempool
        ? Number((rawMempool as { count: unknown }).count ?? 0)
        : 0;
  const relayFee = Number(initial.data[2] ?? 0.0001);

  let header: RostrumVerboseHeader | null = null;
  if (tip && typeof tip.height === "number") {
    try {
      const hdrRes = await executeOnServer<RostrumVerboseHeader>(
        initial.server,
        [{ method: "blockchain.block.header_verbose", params: [tip.height] }],
        Math.min(timeoutMs, 3500)
      );
      header = hdrRes[0] ?? null;
    } catch {
      header = null;
    }
  }

  return {
    tip,
    header,
    mempoolCount: Number.isFinite(mempoolCount) ? mempoolCount : 0,
    relayFee: Number.isFinite(relayFee) ? relayFee : 0.0001,
    server: initial.server,
    latencyMs: initial.latencyMs,
  };
}

export interface RawOnChainWhale {
  txid: string;
  txidem?: string;
  amountNexa: number;
  sizeBytes?: number;
  isCoinbase: boolean;
  isConsolidation: boolean;
  confirmations: number;
  height?: number;
  timestampIso: string;
  fromAddress: string;
  toAddress: string;
}

export interface RawTokenActivity {
  txid: string;
  tokenIdHex: string;
  groupAddress: string;
  ticker: string;
  name: string;
  decimals: number;
  quantity: string;
  isAuthority: boolean;
  confirmations: number;
  height?: number;
  timestampIso: string;
  documentUrl?: string;
}

export interface RostrumOnChainIntel {
  recentHeaders: RostrumVerboseHeader[];
  mempoolTxids: string[];
  feeHistogram: Array<[number, number]>;
  scannedBlocks: number;
  scannedTxs: number;
  whales: RawOnChainWhale[];
  tokens: RawTokenActivity[];
}

/**
 * Scans the live Nexa mempool and the most recent confirmed blocks via Rostrum
 * to extract recent block throughput, mempool fee histogram, top NEXA whale flows,
 * and native Nexa token/group transfers.
 */
export async function fetchRostrumOnChainIntel(
  tipHeight: number,
  options?: { blocksToScan?: number; maxWhales?: number; timeoutMs?: number }
): Promise<RostrumOnChainIntel> {
  const blocksToScan = options?.blocksToScan ?? 10;
  const maxWhales = options?.maxWhales ?? 6;
  const timeoutMs = options?.timeoutMs ?? 6500;

  const heights = Array.from({ length: blocksToScan }, (_, i) =>
    Math.max(1, tipHeight - i)
  );

  // Batch 1: current mempool txids, fee histogram, and recent verbose block headers
  const batch1 = await callWithFailover<unknown>(
    [
      { method: "mempool.get", params: [] },
      { method: "mempool.get_fee_histogram", params: [] },
      ...heights.map((h) => ({
        method: "blockchain.block.header_verbose",
        params: [h],
      })),
    ],
    timeoutMs
  );

  const mempoolRes = batch1.data[0] as { transactions?: string[] } | string[] | null;
  const mempoolTxids = Array.isArray(mempoolRes)
    ? mempoolRes.filter((id): id is string => typeof id === "string")
    : Array.isArray(mempoolRes?.transactions)
      ? mempoolRes.transactions.filter((id): id is string => typeof id === "string")
      : [];

  const rawHist = batch1.data[1];
  const feeHistogram: Array<[number, number]> = Array.isArray(rawHist)
    ? rawHist
        .filter(
          (entry): entry is [number, number] =>
            Array.isArray(entry) &&
            entry.length >= 2 &&
            typeof entry[0] === "number" &&
            typeof entry[1] === "number"
        )
        .slice(0, 10)
    : [];

  const recentHeaders = (batch1.data.slice(2) as Array<RostrumVerboseHeader | null>).filter(
    (h): h is RostrumVerboseHeader => Boolean(h && typeof h.height === "number")
  );

  const posCalls: Array<{ method: string; params: unknown[] }> = [];
  for (const hdr of recentHeaders) {
    const count = Math.min(Math.max(hdr.txcount ?? 1, 1), 10);
    for (let pos = 1; pos < count; pos++) {
      posCalls.push({
        method: "blockchain.transaction.id_from_pos",
        params: [hdr.height, pos],
      });
    }
  }

  let blockTxids: string[] = [];
  if (posCalls.length > 0) {
    try {
      const posRes = await executeOnServer<string>(batch1.server, posCalls, timeoutMs);
      blockTxids = posRes.filter(
        (id): id is string => typeof id === "string" && id.length === 64
      );
    } catch {
      blockTxids = [];
    }
  }

  const candidateIds = Array.from(
    new Set([...mempoolTxids.slice(0, 10), ...blockTxids])
  ).slice(0, 26);

  if (candidateIds.length === 0) {
    return {
      recentHeaders,
      mempoolTxids,
      feeHistogram,
      scannedBlocks: recentHeaders.length,
      scannedTxs: 0,
      whales: [],
      tokens: [],
    };
  }

  const txs = await executeOnServer<RostrumVerboseTransaction>(
    batch1.server,
    candidateIds.map((id) => ({
      method: "blockchain.transaction.get",
      params: [id, true],
    })),
    timeoutMs
  );

  const whales: RawOnChainWhale[] = [];
  const rawTokenHits: Array<{
    txid: string;
    tokenIdHex: string;
    groupAddress: string;
    quantity: string;
    isAuthority: boolean;
    confirmations: number;
    height?: number;
    timestampIso: string;
  }> = [];

  for (const tx of txs) {
    if (!tx || !Array.isArray(tx.vout) || tx.vout.length === 0) continue;
    const isCoinbase =
      !tx.vin || tx.vin.length === 0 || tx.vin.some((v) => v.coinbase != null);

    const senders = new Set<string>();
    if (!isCoinbase) {
      for (const vin of tx.vin ?? []) {
        for (const a of vin.addresses ?? []) senders.add(a.toLowerCase());
      }
    }

    let extSats = 0;
    let selfSats = 0;
    let maxExtSats = -1;
    let extTo = "Script Output";
    let maxSelfSats = -1;
    let selfTo = "Script Output";

    const unixSec = tx.time || tx.blocktime;
    const timestampIso =
      typeof unixSec === "number" && unixSec > 1_000_000_000
        ? new Date(unixSec * 1000).toISOString()
        : new Date().toISOString();
    const confirmations = Math.max(0, Number(tx.confirmations ?? 0));

    for (const out of tx.vout) {
      const spk = out.scriptPubKey;
      const sats =
        typeof out.value_satoshi === "number"
          ? out.value_satoshi
          : Math.round((out.value_coin ?? out.value ?? 0) * 100);
      const outAddrs = [
        ...(typeof spk?.address === "string" ? [spk.address] : []),
        ...(Array.isArray(spk?.addresses) ? spk.addresses : []),
      ];
      const primary = outAddrs[0] || "Script Template";
      const isSelfOut =
        !isCoinbase &&
        outAddrs.length > 0 &&
        outAddrs.every((a) => senders.has(a.toLowerCase()));

      if (isSelfOut) {
        selfSats += sats;
        if (sats > maxSelfSats) {
          maxSelfSats = sats;
          selfTo = primary;
        }
      } else {
        extSats += sats;
        if (sats > maxExtSats) {
          maxExtSats = sats;
          extTo = primary;
        }
      }

      if (spk && spk.token_id_hex && spk.group) {
        rawTokenHits.push({
          txid: tx.txid,
          tokenIdHex: spk.token_id_hex,
          groupAddress: spk.group,
          quantity: spk.groupQuantity != null ? String(spk.groupQuantity) : "0",
          isAuthority: Number(spk.groupAuthority ?? 0) > 0,
          confirmations,
          height: tx.height,
          timestampIso,
        });
      }
    }

    const isConsolidation = !isCoinbase && extSats === 0;
    const effectiveSats = isCoinbase
      ? extSats + selfSats
      : isConsolidation
        ? selfSats
        : extSats;

    if (effectiveSats <= 0) continue;

    const fromAddress = isCoinbase
      ? `Coinbase Block #${tx.height ?? tipHeight}`
      : tx.vin?.[0]?.addresses?.[0] || Array.from(senders)[0] || "Multi-Input Wallet";
    const toAddress = isConsolidation ? selfTo : extTo;

    whales.push({
      txid: tx.txid,
      txidem: tx.txidem,
      amountNexa: Number((effectiveSats / 100).toFixed(2)),
      sizeBytes: typeof tx.size === "number" ? tx.size : undefined,
      isCoinbase,
      isConsolidation,
      confirmations,
      height: tx.height,
      timestampIso,
      fromAddress,
      toAddress,
    });
  }

  // Enrich unique discovered token groups with genesis metadata
  const uniqueTokenIds = Array.from(new Set(rawTokenHits.map((t) => t.tokenIdHex))).slice(0, 6);
  const genesisMap = new Map<
    string,
    { ticker?: string; name?: string; decimal_places?: number; document_url?: string }
  >();

  if (uniqueTokenIds.length > 0) {
    try {
      const genesisRes = await executeOnServer<
        { ticker?: string; name?: string; decimal_places?: number; document_url?: string } | null
      >(
        batch1.server,
        uniqueTokenIds.map((id) => ({
          method: "token.genesis.info",
          params: [id],
        })),
        Math.min(timeoutMs, 3500)
      );
      uniqueTokenIds.forEach((id, idx) => {
        if (genesisRes[idx]) {
          genesisMap.set(id, genesisRes[idx]!);
        }
      });
    } catch {
      // Metadata lookup is best-effort
    }
  }

  const tokens: RawTokenActivity[] = rawTokenHits.slice(0, 12).map((hit) => {
    const meta = genesisMap.get(hit.tokenIdHex);
    return {
      txid: hit.txid,
      tokenIdHex: hit.tokenIdHex,
      groupAddress: hit.groupAddress,
      ticker: meta?.ticker || hit.tokenIdHex.slice(0, 6).toUpperCase(),
      name: meta?.name || "Nexa Native Group",
      decimals: Number(meta?.decimal_places ?? 0),
      quantity: hit.quantity,
      isAuthority: hit.isAuthority,
      confirmations: hit.confirmations,
      height: hit.height,
      timestampIso: hit.timestampIso,
      documentUrl: meta?.document_url,
    };
  });

  return {
    recentHeaders,
    mempoolTxids,
    feeHistogram,
    scannedBlocks: recentHeaders.length,
    scannedTxs: txs.length,
    whales: whales.sort((a, b) => b.amountNexa - a.amountNexa).slice(0, maxWhales),
    tokens,
  };
}

export async function fetchRostrumOnChainWhales(
  tipHeight: number,
  options?: { blocksToScan?: number; maxResults?: number; timeoutMs?: number }
): Promise<RawOnChainWhale[]> {
  const intel = await fetchRostrumOnChainIntel(tipHeight, {
    blocksToScan: options?.blocksToScan ?? 8,
    maxWhales: options?.maxResults ?? 6,
    timeoutMs: options?.timeoutMs ?? 6000,
  });
  return intel.whales;
}

export interface RawAddressIntel {
  balance: { confirmed: number; unconfirmed: number };
  utxos: Array<{
    tx_hash: string;
    tx_pos: number;
    outpoint_hash: string;
    height: number;
    value: number;
    has_token?: boolean;
  }>;
  history: Array<{ tx_hash: string; height: number }>;
  tokenBalances: {
    confirmed: Record<string, number | string>;
    unconfirmed: Record<string, number | string>;
  };
  server: string;
  latencyMs: number;
}

export async function fetchRostrumAddressIntel(
  address: string,
  timeoutMs = 7000
): Promise<RawAddressIntel> {
  const res = await callWithFailover<unknown>(
    [
      { method: "blockchain.address.get_balance", params: [address] },
      { method: "blockchain.address.listunspent", params: [address] },
      { method: "blockchain.address.get_history", params: [address] },
      { method: "token.address.get_balance", params: [address] },
    ],
    timeoutMs
  );

  const rawBal = (res.data[0] as { confirmed?: number; unconfirmed?: number } | null) ?? {};
  const rawUtxos = Array.isArray(res.data[1])
    ? (res.data[1] as RawAddressIntel["utxos"])
    : [];
  const rawHist = Array.isArray(res.data[2])
    ? (res.data[2] as Array<{ tx_hash: string; height: number }>)
    : [];
  const rawTok =
    (res.data[3] as {
      confirmed?: Record<string, number | string>;
      unconfirmed?: Record<string, number | string>;
    } | null) ?? {};

  return {
    balance: {
      confirmed: Number(rawBal.confirmed ?? 0),
      unconfirmed: Number(rawBal.unconfirmed ?? 0),
    },
    utxos: rawUtxos,
    history: rawHist,
    tokenBalances: {
      confirmed: rawTok.confirmed ?? {},
      unconfirmed: rawTok.unconfirmed ?? {},
    },
    server: res.server,
    latencyMs: res.latencyMs,
  };
}



