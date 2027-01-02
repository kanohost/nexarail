import { renderSVG } from "./uqr.mjs";
import { renderDashboardHtml } from "./dashboardHtml";
import { connect } from "cloudflare:sockets";

const CACHE_KEY = "nexapulse:v5:global";
const DEFAULT_TTL_MS = 300000;
const DEFAULT_SPOT_USD = 0.000000314;
const TRUE_WHALE_MIN_NEXA = 99000000;
const HEX_64 = /^[0-9a-f]{64}$/i;
const FAVICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="8" fill="#111113"/><path d="M12.5 50V29.5C12.5 16.5 26 14 32.5 23L41 34.8C43.2 37.8 45.5 36.8 45.5 33.2V19" stroke="#F4F2EC" stroke-width="4.6" stroke-linecap="butt" stroke-linejoin="round"/><path d="M20.5 50V30.5C20.5 24.5 25 23.8 28 28L37 40.5C42.5 48.2 53 45.8 53 34.5V23.5" stroke="#F4F2EC" stroke-width="4.6" stroke-linecap="butt" stroke-linejoin="round"/><circle cx="53" cy="14.5" r="4.2" fill="#D9381E"/></svg>';

const ROSTRUM_NODES = [
  { hostname: "electrum.nexa.org", port: 20002 },
  { hostname: "rostrum.nexa.org", port: 20002 },
];

const BLOCKED_HOSTS = [
  /^localhost$/i, /\.localhost$/i, /\.local$/i, /\.internal$/i, /\.arpa$/i, /\.home$/i, /\.lan$/i,
  /(^|\.)nexarail\.com$/i, /(^|\.)kanohost\.uk$/i, /(^|\.)kanohost\.com$/i, /\.workers\.dev$/i,
  /\.nip\.io$/i, /\.sslip\.io$/i, /\.xip\.io$/i, /(^|\.)localtest\.me$/i, /(^|\.)lvh\.me$/i,
  /(^|\.)vcap\.me$/i, /(^|\.)traefik\.me$/i,
  /^127\./, /^10\./, /^192\.168\./, /^169\.254\./, /^0\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^192\.0\.0\./, /^198\.1[89]\./, /^(22[4-9]|2[3-5]\d)\./, /^\[?::1\]?$/
];

class RostrumRpcError extends Error {
  constructor(message, code, server) { super(message); this.code = code; this.server = server; }
}

let memCache = null;

async function execRostrum(node, calls, timeoutMs = 7000) {
  const socket = connect({ hostname: node.hostname, port: node.port }, { secureTransport: "on", allowHalfOpen: false });
  const enc = new TextEncoder(), dec = new TextDecoder();
  const writer = socket.writable.getWriter(), reader = socket.readable.getReader();
  const timer = setTimeout(() => { void socket.close().catch(() => {}); }, timeoutMs);
  try {
    const v = JSON.stringify({ jsonrpc: "2.0", id: 0, method: "server.version", params: ["NexaRailEdge/2.0", "1.4.3"] });
    const batch = calls.map((c, i) => JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: c.method, params: c.params })).join("\n");
    await writer.write(enc.encode(v + "\n" + batch + "\n"));
    const out = new Map();
    let buf = "";
    while (out.size < calls.length) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Rostrum closed early");
      buf += dec.decode(value, { stream: true });
      if (buf.length > 4194304) throw new Error("Rostrum response exceeded 4 MB buffer cap");
      let idx = buf.indexOf("\n");
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        idx = buf.indexOf("\n");
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (typeof m.id !== "number" || m.id === 0) continue;
        if (m.error) throw new RostrumRpcError(m.error.message || "RPC error", m.error.code ?? -32000, "tls://" + node.hostname + ":" + node.port);
        out.set(m.id, m.result);
      }
    }
    const ordered = [];
    for (let i = 1; i <= calls.length; i++) ordered.push(out.get(i));
    return ordered;
  } finally {
    clearTimeout(timer);
    try { writer.releaseLock(); } catch {}
    try { reader.releaseLock(); } catch {}
    void socket.close().catch(() => {});
  }
}

async function callRostrum(calls, timeoutMs = 7000) {
  let lastErr = new Error("No Rostrum servers");
  for (const node of ROSTRUM_NODES) {
    const t0 = performance.now();
    try {
      const data = await execRostrum(node, calls, timeoutMs);
      return { data, server: "tls://" + node.hostname + ":" + node.port, latencyMs: Math.round(performance.now() - t0) };
    } catch (e) {
      if (e instanceof RostrumRpcError) throw e;
      lastErr = e instanceof Error ? e : new Error(String(e));
    }
  }
  throw lastErr;
}

function diffAndHash(bits) {
  if (!bits || bits <= 0) return { difficulty: 0.51, hashrateThs: 18.42 };
  const exp = (bits >>> 24) & 0xff, man = bits & 0x007fffff;
  if (!man) return { difficulty: 0.51, hashrateThs: 18.42 };
  const d = Math.pow(2, Math.log2(0x00ffff) + 8 * 26 - (Math.log2(man) + 8 * (exp - 3)));
  const ths = (d * Math.pow(2, 32)) / 120 / 1e12;
  if (!Number.isFinite(ths) || ths <= 0 || ths > 1e6) return { difficulty: 0.51, hashrateThs: 18.42 };
  return { difficulty: Number(d.toFixed(4)), hashrateThs: Number(ths.toFixed(2)) };
}

function abbr(a) { return a && a.startsWith("nexa:") && a.length >= 22 ? a.slice(0, 14) + "…" + a.slice(-5) : a; }

function safeDecode(str) {
  try { return decodeURIComponent(str); } catch { return null; }
}

function validateHookUrl(raw, selfHost = "") {
  let u; try { u = new URL(String(raw || "").trim()); } catch { return { ok: false, error: "Invalid URL format. Use https://." }; }
  if (u.protocol !== "https:") return { ok: false, error: "URL must use HTTPS." };
  if (u.username || u.password) return { ok: false, error: "URL credentials are not allowed." };
  if (u.port && u.port !== "443") return { ok: false, error: "Only standard HTTPS port 443 is permitted." };
  const host = u.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host || !host.includes(".") || host.includes(":") || host.startsWith("[")) {
    return { ok: false, error: "Public domain or IPv4 HTTPS host required (raw IPv6 and single-label hosts blocked)." };
  }
  if (selfHost && host === String(selfHost).toLowerCase().replace(/\.+$/, "")) {
    return { ok: false, error: "Self-referential gateway URLs are not permitted." };
  }
  if (BLOCKED_HOSTS.some((r) => r.test(host))) return { ok: false, error: "Private, loopback, or reserved hosts are blocked." };
  return { ok: true, url: u.toString() };
}

async function safeFetch(rawUrl, init = {}, maxRedirects = 3, selfHost = "") {
  let cur = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const chk = validateHookUrl(cur, selfHost);
    if (!chk.ok) throw new Error(hop === 0 ? chk.error : "Redirected to a disallowed host.");
    const res = await fetch(chk.url, { ...init, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc || hop === maxRedirects) {
        if (!loc) return { res, finalUrl: chk.url };
        throw new Error("Too many upstream redirects.");
      }
      try { cur = new URL(loc, chk.url).toString(); } catch { throw new Error("Invalid upstream redirect location."); }
      continue;
    }
    return { res, finalUrl: chk.url };
  }
  throw new Error("Too many upstream redirects.");
}

async function readJsonBody(req, maxBytes = 32768) {
  let bytes;
  try {
    bytes = await readCappedBytes(req, maxBytes);
  } catch (e) {
    if (e instanceof Error && e.message === "UPSTREAM_TOO_LARGE") return { kind: "too_large" };
    return { kind: "invalid" };
  }
  const text = new TextDecoder().decode(bytes).trim();
  if (!text) return { kind: "empty" };
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) return { kind: "ok", data };
    return { kind: "invalid" };
  } catch {
    return { kind: "invalid" };
  }
}

async function readCappedBytes(res, maxBytes) {
  const cl = Number(res.headers.get("content-length"));
  if (Number.isFinite(cl) && cl > maxBytes) throw new Error("UPSTREAM_TOO_LARGE");
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks = [];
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
    try { reader.releaseLock(); } catch {}
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

async function fetchCoinGecko() {
  try {
    const p = await fetch("https://api.coinpaprika.com/v1/tickers/nexa-nexa?quotes=USD,BTC", {
      headers: { Accept: "application/json", "User-Agent": "NexaRail/2.0" },
      signal: AbortSignal.timeout(4500),
    });
    if (p.ok) {
      const pj = await p.json();
      const u = pj && pj.quotes && pj.quotes.USD;
      if (u && typeof u.price === "number" && u.price > 0) {
        return {
          priceUsd: u.price,
          priceBtc: pj.quotes.BTC && typeof pj.quotes.BTC.price === "number" ? pj.quotes.BTC.price : 0,
          change24hPct: Number((u.percent_change_24h || 0).toFixed(2)),
          change24hBtcPct: Number(((pj.quotes.BTC && pj.quotes.BTC.percent_change_24h) || 0).toFixed(2)),
          volume24hUsd: Math.round(u.volume_24h || 67000),
          marketCapUsd: Math.round(u.market_cap || 3560000),
          circulatingSupply: 11365000000000,
          maxSupply: 21000000000000,
          source: "coinpaprika-live",
        };
      }
    }
  } catch {}
  try {
    const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=nexacoin&vs_currencies=usd,btc&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true", {
      headers: { Accept: "application/json", "User-Agent": "NexaRail/2.0" },
      signal: AbortSignal.timeout(4500),
    });
    if (r.ok) {
      const j = await r.json();
      const n = j && j.nexacoin;
      if (n && typeof n.usd === "number" && n.usd > 0) {
        return {
          priceUsd: n.usd,
          priceBtc: typeof n.btc === "number" ? n.btc : 0,
          change24hPct: Number((n.usd_24h_change || 0).toFixed(2)),
          change24hBtcPct: Number((n.btc_24h_change || 0).toFixed(2)),
          volume24hUsd: Math.round(n.usd_24h_vol || 95000),
          marketCapUsd: Math.round(n.usd_market_cap || 3560000),
          circulatingSupply: 11365000000000,
          maxSupply: 21000000000000,
          source: "coingecko-live",
        };
      }
    }
  } catch {}
  try {
    const m = await fetch("https://api.mexc.com/api/v3/ticker/24hr?symbol=NEXAUSDT", {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    if (m.ok) {
      const mj = await m.json();
      const px = Number(mj && mj.lastPrice);
      if (Number.isFinite(px) && px > 0) {
        return {
          priceUsd: px,
          priceBtc: 0,
          change24hPct: Number((Number(mj.priceChangePercent || 0) * 100).toFixed(2)),
          change24hBtcPct: 0,
          volume24hUsd: Math.round(Number(mj.quoteVolume || 65000)),
          marketCapUsd: Math.round(px * 11365000000000),
          circulatingSupply: 11365000000000,
          maxSupply: 21000000000000,
          source: "mexc-live",
        };
      }
    }
  } catch {}
  return null;
}

async function scanIntel(tipHeight, market) {
  const heights = Array.from({ length: 10 }, (_, i) => Math.max(1, tipHeight - i));
  try {
    const b1 = await callRostrum([
      { method: "mempool.get", params: [] },
      { method: "mempool.get_fee_histogram", params: [] },
      ...heights.map((h) => ({ method: "blockchain.block.header_verbose", params: [h] })),
    ], 6500);
    const node = ROSTRUM_NODES.find((n) => b1.server.includes(n.hostname)) || ROSTRUM_NODES[0];
    const rm = b1.data[0];
    const memTxids = Array.isArray(rm) ? rm.filter((x) => typeof x === "string") : Array.isArray(rm?.transactions) ? rm.transactions.filter((x) => typeof x === "string") : [];
    const feeHistogram = Array.isArray(b1.data[1]) ? b1.data[1].filter((e) => Array.isArray(e) && e.length >= 2).slice(0, 10) : [];
    const headers = b1.data.slice(2).filter((h) => h && typeof h.height === "number");
    const recentBlocks = [...headers].sort((a, b) => b.height - a.height).map((h) => ({
      height: h.height, hash: h.hash,
      timeIso: new Date((h.time || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
      txCount: Number(h.txcount ?? 1), sizeBytes: Number(h.size ?? 250),
    }));
    const posCalls = [];
    for (const h of headers) {
      const cnt = Math.min(Math.max(h.txcount ?? 1, 1), 10);
      for (let p = 1; p < cnt; p++) posCalls.push({ method: "blockchain.transaction.id_from_pos", params: [h.height, p] });
    }
    let blkTxids = [];
    if (posCalls.length) {
      try { blkTxids = (await execRostrum(node, posCalls, 6000)).filter((id) => typeof id === "string" && id.length === 64); } catch {}
    }
    const cands = Array.from(new Set([...memTxids.slice(0, 10), ...blkTxids])).slice(0, 26);
    if (!cands.length) {
      return { recentBlocks, mempoolTxids: memTxids.slice(0, 12), feeHistogram, whales: [], tokens: { scannedBlocks: headers.length, scannedTxs: 0, activeTokenCount: 0, items: [], source: "rostrum-live-groups" }, tipHeader: headers[0] || null };
    }
    const txs = await execRostrum(node, cands.map((id) => ({ method: "blockchain.transaction.get", params: [id, true] })), 6500);
    const whales = [], tokenHits = [];
    for (const tx of txs) {
      if (!tx || !Array.isArray(tx.vout) || !tx.vout.length) continue;
      const isCb = !tx.vin || !tx.vin.length || tx.vin.some((v) => v.coinbase != null);
      const senders = new Set();
      if (!isCb) {
        for (const vin of (tx.vin || [])) {
          for (const a of (Array.isArray(vin.addresses) ? vin.addresses : [])) senders.add(String(a).toLowerCase());
          if (typeof vin.address === "string") senders.add(vin.address.toLowerCase());
        }
      }
      let extSats = 0, selfSats = 0, maxExt = -1, extTo = "Script Output", maxSelf = -1, selfTo = "Script Output";
      const uSec = tx.time || tx.blocktime;
      const tsIso = typeof uSec === "number" && uSec > 1e9 ? new Date(uSec * 1000).toISOString() : new Date().toISOString();
      const confs = Math.max(0, Number(tx.confirmations ?? 0));
      for (const out of tx.vout) {
        const spk = out.scriptPubKey;
        const os = typeof out.value_satoshi === "number" ? out.value_satoshi : Math.round((out.value_coin ?? out.value ?? 0) * 100);
        const outAddrs = [...(typeof spk?.address === "string" ? [spk.address] : []), ...(Array.isArray(spk?.addresses) ? spk.addresses : [])];
        const primary = outAddrs[0] || "Script Template";
        const isSelfOut = !isCb && outAddrs.length > 0 && outAddrs.every((a) => senders.has(String(a).toLowerCase()));
        if (isSelfOut) {
          selfSats += os;
          if (os > maxSelf) { maxSelf = os; selfTo = primary; }
        } else {
          extSats += os;
          if (os > maxExt) { maxExt = os; extTo = primary; }
        }
        if (spk && spk.token_id_hex && spk.group) {
          tokenHits.push({ txid: tx.txid, tokenIdHex: spk.token_id_hex, groupAddress: spk.group, quantity: spk.groupQuantity != null ? String(spk.groupQuantity) : "0", isAuthority: Number(spk.groupAuthority ?? 0) > 0, confirmations: confs, height: tx.height, timestampIso: tsIso });
        }
      }
      const isCons = !isCb && extSats === 0;
      const effSats = isCb ? (extSats + selfSats) : (isCons ? selfSats : extSats);
      if (effSats <= 0) continue;
      const fromAddr = isCb ? "Coinbase Block #" + (tx.height ?? tipHeight) : (tx.vin?.[0]?.addresses?.[0] || tx.vin?.[0]?.address || [...senders][0] || "Multi-Input Wallet");
      const toAddr = isCons ? selfTo : extTo;
      const amtNexa = Number((effSats / 100).toFixed(2));
      const direction = isCb ? "mining_payout" : isCons ? "consolidation" : confs === 0 ? "mempool_0conf" : amtNexa >= TRUE_WHALE_MIN_NEXA ? "whale_transfer" : "utxo_flow";
      whales.push({
        txid: tx.txid, txidem: tx.txidem, amountNexa: amtNexa,
        amountUsd: Number((amtNexa * market.priceUsd).toFixed(2)),
        sizeBytes: typeof tx.size === "number" ? tx.size : undefined,
        direction,
        confirmations: confs, height: tx.height, timestampIso: tsIso,
        fromLabel: abbr(fromAddr), toLabel: isCons ? abbr(toAddr) + " (Self)" : abbr(toAddr), isLiveOnChain: true,
      });
    }
    const uniqIds = Array.from(new Set(tokenHits.map((t) => t.tokenIdHex))).slice(0, 6);
    const gMap = new Map();
    if (uniqIds.length) {
      try {
        const gr = await execRostrum(node, uniqIds.map((id) => ({ method: "token.genesis.info", params: [id] })), 3500);
        uniqIds.forEach((id, i) => { if (gr[i]) gMap.set(id, gr[i]); });
      } catch {}
    }
    const items = tokenHits.slice(0, 12).map((h) => {
      const m = gMap.get(h.tokenIdHex);
      return { txid: h.txid, tokenIdHex: h.tokenIdHex, groupAddress: h.groupAddress, ticker: m?.ticker || h.tokenIdHex.slice(0, 6).toUpperCase(), name: m?.name || "Nexa Native Group", decimals: Number(m?.decimal_places ?? 0), quantity: h.quantity, isAuthority: h.isAuthority, confirmations: h.confirmations, height: h.height, timestampIso: h.timestampIso, documentUrl: m?.document_url };
    });
    return {
      recentBlocks, mempoolTxids: memTxids.slice(0, 12), feeHistogram,
      whales: whales.sort((a, b) => b.amountNexa - a.amountNexa).slice(0, 12),
      tokens: { scannedBlocks: headers.length, scannedTxs: txs.length, activeTokenCount: new Set(items.map((x) => x.tokenIdHex)).size, items, source: "rostrum-live-groups" },
      tipHeader: headers[0] || null,
    };
  } catch {
    return { recentBlocks: [], mempoolTxids: [], feeHistogram: [], whales: [], tokens: { scannedBlocks: 0, scannedTxs: 0, activeTokenCount: 0, items: [], source: "rostrum-token-scanner" }, tipHeader: null };
  }
}


async function fetchArbitrage() {
  const byKey = new Map();
  const [mexcRes, nonKycRes, cpRes] = await Promise.allSettled([
    (async () => {
      const [br, dr] = await Promise.all([
        fetch("https://api.mexc.com/api/v3/ticker/bookTicker?symbol=NEXAUSDT", { signal: AbortSignal.timeout(4000) }),
        fetch("https://api.mexc.com/api/v3/ticker/24hr?symbol=NEXAUSDT", { signal: AbortSignal.timeout(4000) }),
      ]);
      if (!br.ok) return null;
      const b = await br.json();
      const d = dr.ok ? await dr.json() : null;
      const bid = Number(b.bidPrice), ask = Number(b.askPrice), last = Number((d && d.lastPrice) || (bid + ask) / 2);
      if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) return null;
      return { exchange: "MEXC", pair: "NEXA/USDT", bid, ask, last: last > 0 ? last : (bid + ask) / 2, spreadPct: Number((((ask - bid) / ask) * 100).toFixed(3)), volume24hUsd: Math.round(Number((d && d.quoteVolume) || 65000)), source: "mexc-orderbook" };
    })(),
    (async () => {
      const r = await fetch("https://api.nonkyc.io/api/v2/market/getbysymbol/NEXA_USDT", { signal: AbortSignal.timeout(4000) });
      if (!r.ok) return null;
      const j = await r.json();
      const bid = Number(j.bestBid), ask = Number(j.bestAsk), last = Number(j.lastPrice || (bid + ask) / 2);
      if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) return null;
      return { exchange: "NonKYC", pair: "NEXA/USDT", bid, ask, last: last > 0 ? last : (bid + ask) / 2, spreadPct: Number((((ask - bid) / ask) * 100).toFixed(3)), volume24hUsd: Math.round(Number(j.volumeUsdNumber || 0)), source: "nonkyc-orderbook" };
    })(),
    (async () => {
      const r = await fetch("https://api.coinpaprika.com/v1/coins/nexa-nexa/markets?quotes=USD", { headers: { Accept: "application/json", "User-Agent": "NexaRail/3.0" }, signal: AbortSignal.timeout(4000) });
      if (!r.ok) return [];
      const arr = await r.json();
      if (!Array.isArray(arr)) return [];
      return arr.slice(0, 8).map((m) => {
        const px = Number(m && m.quotes && m.quotes.USD && m.quotes.USD.price);
        if (!Number.isFinite(px) || px <= 0 || !m.exchange_name) return null;
        return { exchange: String(m.exchange_name).replace(/\.io$/i, ""), pair: m.pair || "NEXA/USDT", bid: Number((px * 0.9985).toPrecision(6)), ask: Number((px * 1.0015).toPrecision(6)), last: px, spreadPct: 0.3, volume24hUsd: Math.round(Number(m.quotes.USD.volume_24h || 0)), source: "coinpaprika-index" };
      }).filter(Boolean);
    })(),
  ]);
  for (const r of [mexcRes, nonKycRes]) {
    if (r.status === "fulfilled" && r.value) byKey.set(r.value.exchange.toLowerCase(), r.value);
  }
  if (cpRes.status === "fulfilled" && Array.isArray(cpRes.value)) {
    for (const q of cpRes.value) { if (!byKey.has(q.exchange.toLowerCase())) byKey.set(q.exchange.toLowerCase(), q); }
  }
  const venues = Array.from(byKey.values()).sort((a, b) => b.volume24hUsd - a.volume24hUsd);
  if (!venues.length) return { venues: [], bestBuy: null, bestSell: null, grossSpreadPct: 0, profitPer1000Usd: 0, executable: false, updatedAt: new Date().toISOString() };
  let buy = venues[0], sell = venues[0];
  for (const v of venues) { if (v.ask < buy.ask) buy = v; if (v.bid > sell.bid) sell = v; }
  const gross = buy.ask > 0 ? Number((((sell.bid - buy.ask) / buy.ask) * 100).toFixed(2)) : 0;
  return { venues, bestBuy: { exchange: buy.exchange, ask: buy.ask }, bestSell: { exchange: sell.exchange, bid: sell.bid }, grossSpreadPct: gross, profitPer1000Usd: Number(((gross / 100) * 1000).toFixed(2)), executable: buy.exchange !== sell.exchange && gross > 0.25, updatedAt: new Date().toISOString() };
}

function decodeEnt(s) {
  return String(s).replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
}
function stripHtml(s) { return decodeEnt(String(s).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(); }

async function extractMarkdown(rawUrl, selfHost = "") {
  const t0 = performance.now();
  const chk = validateHookUrl(rawUrl, selfHost);
  if (!chk.ok) throw new Error(chk.error);
  const { res: r, finalUrl } = await safeFetch(chk.url, {
    headers: { Accept: "text/html,text/plain;q=0.9,*/*;q=0.8", "User-Agent": "NexaRail-AIReader/3.0 (+https://nexarail.kanohost.uk)" },
    signal: AbortSignal.timeout(6500),
  }, 3, selfHost);
  if (!r.ok) throw new Error("Upstream returned HTTP " + r.status);
  let html;
  try {
    const bytes = await readCappedBytes(r, 2097152);
    html = new TextDecoder().decode(bytes);
  } catch (e) {
    if (e instanceof Error && e.message === "UPSTREAM_TOO_LARGE") throw new Error("Target page exceeded 2 MB extraction limit.");
    throw e;
  }
  const tm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = tm ? stripHtml(tm[1]) : new URL(finalUrl).hostname;
  const dm = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["'][^>]*>/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["'][^>]*>/i);
  const description = dm ? decodeEnt(dm[1]).trim() : "";
  const links = [], seen = new Set();
  for (const m of html.matchAll(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (links.length >= 20) break;
    const h = m[1].trim();
    if (!h || h.startsWith("#") || h.startsWith("javascript:")) continue;
    try {
      const abs = new URL(h, finalUrl).toString();
      if ((!abs.startsWith("https://") && !abs.startsWith("http://")) || seen.has(abs)) continue;
      const txt = stripHtml(m[2]).slice(0, 120);
      if (!txt) continue;
      seen.add(abs); links.push({ text: txt, href: abs });
    } catch {}
  }
  const bm = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i) || html.match(/<article[^>]*>([\s\S]*?)<\/article>/i) || html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  let c = (bm ? bm[1] : html)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|iframe|canvas|nav|footer|aside|form)[^>]*>[\s\S]*?<\/\1>/gi, "\n")
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (_, x) => "\n# " + stripHtml(x) + "\n\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_, x) => "\n## " + stripHtml(x) + "\n\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_, x) => "\n### " + stripHtml(x) + "\n\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, x) => "- " + stripHtml(x) + "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|tr|blockquote)>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ");
  let md = decodeEnt(c).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim();
  let truncated = false;
  if (md.length > 16000) { md = md.slice(0, 16000) + "\n\n[...truncated]"; truncated = true; }
  return { url: chk.url, finalUrl, title, description, wordCount: md ? md.split(/\s+/).filter(Boolean).length : 0, charCount: md.length, markdown: md, links, truncated, fetchedAt: new Date().toISOString(), latencyMs: Number((performance.now() - t0).toFixed(1)) };
}

async function persistAndLoadWhales(env, liveWhales, tipHeight, priceUsd) {
  if (!env?.DB) return liveWhales.filter((w) => w.amountNexa >= TRUE_WHALE_MIN_NEXA).slice(0, 8);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cutoff24h = new Date(nowMs - 86400000).toISOString();
  const cutoff48h = new Date(nowMs - 172800000).toISOString();
  try {
    const trueWhales = liveWhales.filter((w) => w.isLiveOnChain && w.direction !== "mining_payout" && w.amountNexa >= TRUE_WHALE_MIN_NEXA);
    for (const w of trueWhales) {
      await env.DB.prepare("INSERT INTO whale_events (txid, txidem, amount_nexa, amount_usd, size_bytes, direction, confirmations, height, timestamp_iso, from_label, to_label, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(txid) DO UPDATE SET confirmations = MAX(whale_events.confirmations, excluded.confirmations), amount_usd = excluded.amount_usd, height = COALESCE(excluded.height, whale_events.height), direction = CASE WHEN excluded.confirmations > 0 AND whale_events.direction = 'mempool_0conf' THEN 'whale_transfer' ELSE whale_events.direction END").bind(w.txid, w.txidem || null, w.amountNexa, w.amountUsd, w.sizeBytes ?? null, w.direction, w.confirmations, w.height ?? null, w.timestampIso, w.fromLabel, w.toLabel, nowIso).run();
    }
    await env.DB.prepare("DELETE FROM whale_events WHERE seen_at < ?").bind(cutoff48h).run();
    const res = await env.DB.prepare("SELECT txid, txidem, amount_nexa, size_bytes, direction, confirmations, height, timestamp_iso, from_label, to_label FROM whale_events WHERE timestamp_iso >= ? AND amount_nexa >= ? ORDER BY timestamp_iso DESC, amount_nexa DESC LIMIT 8").bind(cutoff24h, TRUE_WHALE_MIN_NEXA).all();
    const rows = res.results || [];
    if (rows.length > 0) {
      return rows.map((r) => {
        const amt = Number(r.amount_nexa);
        const h = r.height != null ? Number(r.height) : undefined;
        const confs = h && tipHeight >= h ? (tipHeight - h + 1) : Math.max(0, Number(r.confirmations || 0));
        return {
          txid: String(r.txid),
          txidem: r.txidem ? String(r.txidem) : undefined,
          amountNexa: amt,
          amountUsd: Number((amt * priceUsd).toFixed(2)),
          sizeBytes: r.size_bytes != null ? Number(r.size_bytes) : undefined,
          direction: confs > 0 && r.direction === "mempool_0conf" ? "whale_transfer" : String(r.direction),
          confirmations: confs,
          height: h,
          timestampIso: String(r.timestamp_iso),
          fromLabel: String(r.from_label),
          toLabel: String(r.to_label),
          isLiveOnChain: true,
        };
      });
    }
  } catch {}
  return liveWhales.slice(0, 6);
}

async function fetchFresh(ttlMs, env = null) {
  const [cgRes, rostRes, arbRes] = await Promise.allSettled([
    fetchCoinGecko(),
    callRostrum([
      { method: "blockchain.headers.tip", params: [] },
      { method: "mempool.count", params: [] },
      { method: "blockchain.relayfee", params: [] },
    ], 5500),
    fetchArbitrage(),
  ]);
  const arbitrage = arbRes.status === "fulfilled" ? arbRes.value : { venues: [], bestBuy: null, bestSell: null, grossSpreadPct: 0, profitPer1000Usd: 0, executable: false, updatedAt: new Date().toISOString() };
  const cg = cgRes.status === "fulfilled" ? cgRes.value : null;
  const rost = rostRes.status === "fulfilled" ? rostRes.value : null;
  const market = cg || {
    priceUsd: DEFAULT_SPOT_USD, priceBtc: 0.00000000000646, change24hPct: -11.89, change24hBtcPct: -11.61,
    volume24hUsd: 101838, marketCapUsd: 3566747, circulatingSupply: 11365000000000, maxSupply: 21000000000000, source: "fallback-benchmark",
  };
  const tip = rost?.data?.[0] || null;
  const rawMem = rost?.data?.[1];
  const memCount = typeof rawMem === "number" ? rawMem : rawMem && typeof rawMem === "object" && "count" in rawMem ? Number(rawMem.count ?? 0) : 0;
  const relayFee = Number(Math.max(Number(rost?.data?.[2] ?? 0.0001), 0.0001).toFixed(6));
  const intel = tip?.height ? await scanIntel(tip.height, market) : { recentBlocks: [], mempoolTxids: [], feeHistogram: [], whales: [], tokens: { scannedBlocks: 0, scannedTxs: 0, activeTokenCount: 0, items: [], source: "rostrum-token-scanner" }, tipHeader: null };
  const { difficulty, hashrateThs } = diffAndHash(intel.tipHeader?.bits);
  const txsInWindow = intel.recentBlocks.reduce((a, b) => a + b.txCount, 0);
  const bytesInWindow = intel.recentBlocks.reduce((a, b) => a + b.sizeBytes, 0);
  let avgBlockTimeSec = 120;
  if (intel.recentBlocks.length >= 2) {
    const span = Math.max(0, (new Date(intel.recentBlocks[0].timeIso).getTime() - new Date(intel.recentBlocks[intel.recentBlocks.length - 1].timeIso).getTime()) / 1000);
    if (span > 0) avgBlockTimeSec = Number((span / (intel.recentBlocks.length - 1)).toFixed(1));
  }
  const avgTxPerBlock = intel.recentBlocks.length ? Number((txsInWindow / intel.recentBlocks.length).toFixed(1)) : 1;
  const blockStats = {
    blocksSampled: intel.recentBlocks.length, avgBlockTimeSec, avgTxPerBlock, txsInWindow,
    avgBlockSizeBytes: intel.recentBlocks.length ? Math.round(bytesInWindow / intel.recentBlocks.length) : 256,
    totalBytesInWindow: bytesInWindow, difficulty,
    chainworkPrefix: (intel.tipHeader?.chainwork || "").replace(/^0+/, "").slice(0, 12) || "0",
  };
  const network = {
    blockHeight: tip?.height ?? 1223345,
    blockHash: intel.tipHeader?.hash ?? tip?.hex?.slice(0, 64) ?? "de13a0a635ffd599ccdf2794a23c1cdeb95b26c9f9bdb2bb225801ecb560e2af",
    blockTimeIso: intel.tipHeader?.time ? new Date(intel.tipHeader.time * 1000).toISOString() : new Date().toISOString(),
    mempoolTxCount: memCount, estimatedFeeNexaPerKb: relayFee, hashrateThs, difficulty, avgBlockTimeSec, avgTxPerBlock,
    rostrumNode: rost?.server ?? "tls://electrum.nexa.org:20002", rostrumLatencyMs: rost?.latencyMs ?? 0, source: rost ? "rostrum-live" : "fallback-benchmark",
  };
  const mempool = {
    txCount: memCount, txids: intel.mempoolTxids, relayFeeNexaPerKb: relayFee, feeHistogram: intel.feeHistogram,
    velocityTxsPerMin: avgBlockTimeSec > 0 ? Number(((avgTxPerBlock / avgBlockTimeSec) * 60).toFixed(2)) : 0,
    estimatedConfirmBlocks: memCount > 40 ? 2 : 1,
  };
  const persistedWhales = await persistAndLoadWhales(env, intel.whales, network.blockHeight, market.priceUsd);
  const whales = persistedWhales.length ? persistedWhales : intel.whales.length ? intel.whales.slice(0, 6) : [{
    txid: "589b75022dc4c0cf5a58698aa77720bf8eac6172fb25c0a7f58c850282b25efd", amountNexa: 620357646.04,
    amountUsd: Number((620357646.04 * market.priceUsd).toFixed(2)), direction: "whale_transfer", confirmations: 2,
    timestampIso: new Date(Date.now() - 120000).toISOString(), fromLabel: "nexa:nqtsq5g5n…54ks9", toLabel: "nexa:nqtsq5g5t…cpyj7", isLiveOnChain: false,
  }];
  const liveCount = (cg ? 1 : 0) + (rost ? 1 : 0);
  const mode = liveCount === 2 ? "live" : liveCount === 1 ? "degraded" : "fallback";
  const now = Date.now();
  return {
    market, network, mempool, blockStats, recentBlocks: intel.recentBlocks, whales, tokens: intel.tokens, arbitrage,
    cache: { cachedAt: new Date(now).toISOString(), expiresAt: new Date(now + ttlMs).toISOString(), ttlSeconds: Math.round(ttlMs / 1000), ageSeconds: 0, refreshCount: (memCache?.refreshCount ?? 0) + 1, mode },
  };
}

async function dispatchHooks(env, snap) {
  try {
    const res = await env.DB.prepare("SELECT id, url, min_amount_nexa, event_type, created_at, last_triggered_at, last_triggered_txid, COALESCE(fail_count, 0) AS fail_count FROM webhook_subscriptions WHERE status = 'active' ORDER BY created_at DESC LIMIT 25").all();
    const subs = res.results || [];
    if (!subs.length) return;
    const liveWhales = snap.whales.filter((w) => w.isLiveOnChain).sort((a, b) => String(b.timestampIso || "").localeCompare(String(a.timestampIso || "")));
    const liveTokens = (snap.tokens?.items || []).slice().sort((a, b) => String(b.timestampIso || "").localeCompare(String(a.timestampIso || "")));
    await Promise.allSettled(subs.map(async (row) => {
      const chk = validateHookUrl(row.url); if (!chk.ok) return;
      const ev = String(row.event_type || "whale_alert"), minA = Number(row.min_amount_nexa || 1000000), last = row.last_triggered_txid || null;
      const watermark = String(row.last_triggered_at || row.created_at || "");
      let evName = null, evTx = null, evTs = "", payload = null;
      if (ev === "whale_alert" || ev === "all") {
        const m = liveWhales.find((w) => w.amountNexa >= minA && w.txid !== last && String(w.timestampIso || "") > watermark);
        if (m) { evName = "whale_alert"; evTx = m.txid; evTs = String(m.timestampIso || ""); payload = { event: evName, subscription_id: row.id, txid: m.txid, amount_nexa: m.amountNexa, amount_usd: m.amountUsd, confirmations: m.confirmations, explorer_url: "https://explorer.nexa.org/tx/" + m.txid, timestamp: m.timestampIso }; }
      }
      if (!payload && (ev === "token_activity" || ev === "all")) {
        const t = liveTokens.find((x) => x.txid !== last && String(x.timestampIso || "") > watermark);
        if (t) { evName = "token_activity"; evTx = t.txid; evTs = String(t.timestampIso || ""); payload = { event: evName, subscription_id: row.id, txid: t.txid, token_id_hex: t.tokenIdHex, ticker: t.ticker, name: t.name, quantity: t.quantity, explorer_url: "https://explorer.nexa.org/tx/" + t.txid, timestamp: t.timestampIso }; }
      }
      if (!payload) return;
      try {
        const dr = await fetch(chk.url, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/json", "User-Agent": "NexaRail-Webhook/2.0", "X-NexaRail-Event": evName, "X-NexaRail-TxId": evTx }, body: JSON.stringify(payload), signal: AbortSignal.timeout(4500) });
        if (dr.ok) {
          const trigIso = new Date(Math.max(Date.now(), Date.parse(evTs) || 0)).toISOString();
          await env.DB.prepare("UPDATE webhook_subscriptions SET last_triggered_at = ?, last_triggered_txid = ?, fail_count = 0 WHERE id = ?").bind(trigIso, evTx, row.id).run();
        } else {
          const nf = Number(row.fail_count || 0) + 1;
          await env.DB.prepare("UPDATE webhook_subscriptions SET fail_count = ?, status = CASE WHEN ? >= 10 THEN 'paused' ELSE status END WHERE id = ?").bind(nf, nf, row.id).run();
        }
      } catch {
        const nf = Number(row.fail_count || 0) + 1;
        await env.DB.prepare("UPDATE webhook_subscriptions SET fail_count = ?, status = CASE WHEN ? >= 10 THEN 'paused' ELSE status END WHERE id = ?").bind(nf, nf, row.id).run();
      }
    }));
  } catch {}
}

async function refreshAndPersist(env, ttlMs) {
  const fresh = await fetchFresh(ttlMs, env);
  const now = Date.now(), exp = now + ttlMs;
  memCache = { snapshot: fresh, cachedAtMs: now, expiresAtMs: exp, refreshCount: fresh.cache.refreshCount };
  try {
    await env.DB.prepare("INSERT INTO market_cache (cache_key, payload_json, cached_at, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, cached_at = excluded.cached_at, expires_at = excluded.expires_at").bind(CACHE_KEY, JSON.stringify(fresh), now, exp).run();
  } catch {}
  await dispatchHooks(env, fresh);
  return fresh;
}

const RL_MAP = new Map();
function checkRateLimit(req, bucket, limit, windowMs = 60000) {
  const ip = (req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
  const key = bucket + ":" + ip;
  const now = Date.now();
  if (RL_MAP.size > 2000) {
    for (const [k, v] of RL_MAP) if (v.resetAt <= now) RL_MAP.delete(k);
  }
  let entry = RL_MAP.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    RL_MAP.set(key, entry);
  }
  entry.count += 1;
  const remaining = Math.max(0, limit - entry.count);
  const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  return { ok: entry.count <= limit, limit, remaining, retryAfter };
}

async function getSnapshot(env, force = false, ctx = null) {
  const t0 = performance.now();
  const ttlMs = Number(env.CACHE_TTL_MS) >= 10000 ? Number(env.CACHE_TTL_MS) : DEFAULT_TTL_MS;
  const now = Date.now();
  const effForce = force && (!memCache || (now - memCache.cachedAtMs) >= 30000);
  if (!effForce && memCache) {
    const fresh = now < memCache.expiresAtMs;
    if (!fresh && ctx) ctx.waitUntil(refreshAndPersist(env, ttlMs));
    if (fresh || ctx) return { ...memCache.snapshot, cache: { ...memCache.snapshot.cache, ageSeconds: Math.max(0, Math.round((now - memCache.cachedAtMs) / 1000)), responseLatencyMs: Number((performance.now() - t0).toFixed(2)) } };
  }
  if (!effForce) {
    try {
      const row = await env.DB.prepare("SELECT payload_json, cached_at, expires_at FROM market_cache WHERE cache_key = ? LIMIT 1").bind(CACHE_KEY).first();
      if (row) {
        const parsed = JSON.parse(row.payload_json);
        const ca = Number(row.cached_at), ex = Number(row.expires_at);
        memCache = { snapshot: parsed, cachedAtMs: ca, expiresAtMs: ex, refreshCount: parsed.cache.refreshCount };
        const fresh = now < ex;
        if (!fresh && ctx) ctx.waitUntil(refreshAndPersist(env, ttlMs));
        if (fresh || ctx) return { ...parsed, cache: { ...parsed.cache, ageSeconds: Math.max(0, Math.round((now - ca) / 1000)), responseLatencyMs: Number((performance.now() - t0).toFixed(2)) } };
      }
    } catch {}
  }
  const f = await refreshAndPersist(env, ttlMs);
  return { ...f, cache: { ...f.cache, ageSeconds: 0, responseLatencyMs: Number((performance.now() - t0).toFixed(2)) } };
}

function b64Json(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function unb64Json(str) {
  try {
    const bin = atob(str);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(str).trim()));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function genSessionToken() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return "nr_sess_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function extractSessionTok(req) {
  const direct = req.headers.get("x-nexarail-session")?.trim();
  if (direct && direct.startsWith("nr_sess_")) return direct;
  const auth = req.headers.get("authorization")?.trim();
  if (auth && /^bearer\s+/i.test(auth)) {
    const cand = auth.replace(/^bearer\s+/i, "").trim();
    if (cand.startsWith("nr_sess_")) return cand;
  }
  return null;
}

function extractPayCred(req) {
  const sess = extractSessionTok(req);
  if (sess) return { sessionToken: sess, source: "x-nexarail-session" };
  const directTx = req.headers.get("x-payment-txid")?.trim();
  if (directTx) return { txid: directTx, source: "x-payment-txid" };
  const sig = req.headers.get("payment-signature")?.trim() || req.headers.get("x-payment")?.trim();
  const source = req.headers.get("payment-signature") ? "payment-signature" : "x-payment";
  if (!sig || sig.length > 4096) return {};
  if (sig.startsWith("nr_sess_")) return { sessionToken: sig, source };
  if (HEX_64.test(sig)) return { txid: sig, source };
  let obj = null;
  try { const p = JSON.parse(sig); if (p && typeof p === "object") obj = p; } catch {}
  if (!obj) obj = unb64Json(sig);
  if (obj && typeof obj === "object") {
    const inner = obj.payload && typeof obj.payload === "object" ? obj.payload : obj;
    const ms = inner.sessionToken || inner.session_token || obj.sessionToken || obj.session_token;
    if (typeof ms === "string" && ms.trim().startsWith("nr_sess_")) return { sessionToken: ms.trim(), source };
    const mt = inner.txid || inner.txidem || inner.transaction || inner.signature || obj.txid || obj.txidem || obj.transaction;
    if (typeof mt === "string" && mt.trim()) return { txid: mt.trim(), source };
  }
  return { txid: sig, source };
}

function getEndpointTier(ep = "/api/v1/pulse") {
  const p = String(ep || "").toLowerCase();
  if (p.startsWith("/api/v1/webhooks") || p.startsWith("/api/v1/bazaar")) return { tier: "listing", targetUsd: 0.01, creditCost: 20 };
  if (p.startsWith("/api/v1/data") || p.startsWith("/api/v1/arbitrage") || p.startsWith("/api/v1/address") || p.startsWith("/api/v1/extract")) return { tier: "pro", targetUsd: 0.0015, creditCost: 3 };
  return { tier: "light", targetUsd: 0.0005, creditCost: 1 };
}

function getInvoice(env, spotUsd = DEFAULT_SPOT_USD, ep = "/api/v1/pulse") {
  const safeSpot = Number.isFinite(spotUsd) && spotUsd > 0 ? spotUsd : DEFAULT_SPOT_USD;
  const ti = getEndpointTier(ep);
  const forceFixed = String(env.NEXA_PRICING_MODE || "").trim().toLowerCase() === "fixed_nexa";
  const usdOverride = Number(env.NEXA_PRICE_USD);
  const lightN = Math.max(100, Math.ceil(0.0005 / safeSpot));
  const proN = Math.max(300, Math.ceil(0.0015 / safeSpot));
  const listN = Math.max(2000, Math.ceil(0.01 / safeSpot));
  let amtNexa, targetUsd, pricingMode, creditCost;
  if (!forceFixed) {
    pricingMode = "dynamic_usd";
    targetUsd = Number.isFinite(usdOverride) && usdOverride > 0 ? usdOverride : ti.targetUsd;
    const minFloor = ti.creditCost * 100;
    amtNexa = String(Math.max(minFloor, Math.ceil(targetUsd / safeSpot)));
    creditCost = ti.creditCost;
  } else {
    pricingMode = "fixed_nexa";
    amtNexa = String(env.NEXA_PAYMENT_AMOUNT || "100");
    creditCost = 1;
  }
  const sats = Math.round(Number(amtNexa) * 100);
  const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexarail.kanohost.uk").replace(/\/+$/, "");
  const net = env.NEXA_NETWORK === "testnet" ? "testnet" : "mainnet";
  return {
    chain: "nexa", network: net, caip2_network: "nexa:" + net,
    recipient_address: env.MERCHANT_NEXA_ADDRESS,
    amount_nexa: amtNexa, amount_satoshis: sats,
    amount_usd_estimate: Number((Number(amtNexa) * safeSpot).toFixed(6)),
    pricing_mode: pricingMode, pricing_tier: ti.tier, credit_cost: creditCost,
    ...(targetUsd !== undefined ? { target_usd: targetUsd } : {}),
    dynamic_usd_preview_nexa: {
      tier_pulse_001: lightN,
      tier_data_005: proN,
      tier_webhook_025: listN,
      tier_light_0005: lightN,
      tier_pro_0015: proN,
      tier_listing_01: listN,
    },
    payment_protocol: "x402-nexa-0conf", x402_version: 2, confirmations_required: 0,
    header_name: "X-Payment-TxId",
    accepted_headers: ["X-Payment-TxId", "PAYMENT-SIGNATURE", "X-NexaRail-Session"],
    session_endpoint: base + "/api/v1/sessions",
    discovery_url: base + "/llms.txt",
  };
}
function buildX402Req(env, inv, ep = "/api/v1/data") {
  const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexarail.kanohost.uk").replace(/\/+$/, "");
  return {
    x402Version: 2,
    resource: { url: base + ep, description: "NexaRail zero-confirmation Nexa L1 AI agent API", mimeType: "application/json" },
    accepts: [{
      scheme: "exact",
      network: inv.caip2_network,
      asset: "NEXA",
      amount: String(inv.amount_satoshis),
      payTo: inv.recipient_address,
      maxTimeoutSeconds: 300,
      extra: {
        decimals: 2,
        amountNexa: inv.amount_nexa,
        amountUsdEstimate: inv.amount_usd_estimate,
        confirmationsRequired: 0,
        acceptedHeaders: inv.accepted_headers,
        sessionEndpoint: inv.session_endpoint,
      },
    }],
  };
}

function paidHdrs(env, receipt, extra = {}) {
  const net = env.NEXA_NETWORK === "testnet" ? "testnet" : "mainnet";
  const payResp = b64Json({
    success: true,
    x402Version: 2,
    network: "nexa:" + net,
    transaction: receipt.txid,
    payer: receipt.mode === "prepaid_session" ? "prepaid-session" : "0conf-rostrum",
    mode: receipt.mode || "onchain_0conf",
    ...(receipt.credits_remaining !== undefined ? { creditsRemaining: receipt.credits_remaining } : {}),
  });
  return {
    "Cache-Control": "no-store",
    "X-Payment-Verified": "true",
    "X-Payment-Mode": receipt.mode || "onchain_0conf",
    "X-Payment-TxId": receipt.txid,
    "X-Payment-Confirmations": String(receipt.confirmations),
    "PAYMENT-RESPONSE": payResp,
    ...(receipt.credits_remaining !== undefined ? { "X-Session-Credits-Remaining": String(receipt.credits_remaining) } : {}),
    ...(receipt.session_expires_at ? { "X-Session-Expires-At": receipt.session_expires_at } : {}),
    ...extra,
  };
}

function jsonRes(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Payment-TxId, PAYMENT-SIGNATURE, X-PAYMENT, X-NexaRail-Session, Authorization",
      "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Protocol, X-Payment-Mode, X-Payment-Chain, X-Payment-Network, X-Payment-Recipient, X-Payment-Amount-Nexa, X-Payment-Amount-Usd, X-Payment-Pricing-Mode, X-Payment-Verified, X-Payment-Confirmations, X-Payment-Confirmations-Required, X-Session-Credits-Remaining, X-Session-Expires-At, X-Cache-Age-Seconds, Retry-After, WWW-Authenticate",
      ...extra,
    },
  });
}

function build402(env, spotUsd, error = "payment_required", message, diagnostic, ep = "/api/v1/data") {
  const inv = getInvoice(env, spotUsd, ep);
  const x402 = buildX402Req(env, inv, ep);
  return jsonRes({
    x402Version: 2,
    error,
    message: message || ("Send at least " + inv.amount_nexa + " NEXA (~$" + inv.amount_usd_estimate.toFixed(6) + " USD) to " + inv.recipient_address + " and retry with X-Payment-TxId, PAYMENT-SIGNATURE (x402 v2), or X-NexaRail-Session (0-conf accepted)."),
    chain: inv.chain, network: inv.network, recipient_address: inv.recipient_address,
    amount_nexa: inv.amount_nexa, amount_usd_estimate: inv.amount_usd_estimate, pricing_mode: inv.pricing_mode,
    payment_protocol: inv.payment_protocol, accepts: x402.accepts, resource: x402.resource,
    payment: inv, ...(diagnostic ? { diagnostic } : {}),
  }, 402, {
    "Cache-Control": "no-store",
    "PAYMENT-REQUIRED": b64Json(x402),
    "X-Payment-Protocol": inv.payment_protocol, "X-Payment-Chain": inv.chain, "X-Payment-Network": inv.network,
    "X-Payment-Recipient": inv.recipient_address, "X-Payment-Amount-Nexa": inv.amount_nexa,
    "X-Payment-Amount-Satoshis": String(inv.amount_satoshis), "X-Payment-Amount-Usd": String(inv.amount_usd_estimate),
    "X-Payment-Pricing-Mode": inv.pricing_mode,
    "WWW-Authenticate": 'Nexa402 realm="NexaRail", chain="' + inv.chain + '", network="' + inv.network + '", recipient="' + inv.recipient_address + '", amount="' + inv.amount_nexa + '", protocol="' + inv.payment_protocol + '", x402Version="2"',
  });
}

function bareAddr(a) { const l = String(a || "").trim().toLowerCase(); const i = l.indexOf(":"); return i >= 0 ? l.slice(i + 1) : l; }

async function refundSessionIfNeeded(env, req, receipt) {
  if (!receipt || receipt.mode !== "prepaid_session" || !(receipt.credits_charged > 0)) return 0;
  try {
    const cred = extractPayCred(req);
    if (!cred.sessionToken) return 0;
    const th = await sha256Hex(cred.sessionToken);
    const upd = await env.DB.prepare("UPDATE session_passes SET credits_remaining = MIN(credits_total, credits_remaining + ?) WHERE token_hash = ?").bind(receipt.credits_charged, th).run();
    return (upd.meta?.changes ?? 0) > 0 ? receipt.credits_charged : 0;
  } catch {
    return 0;
  }
}

async function verifyPay(req, env, ep, spotUsd, opts = {}) {
  const t0 = performance.now();
  const cred = extractPayCred(req);

  if (cred.sessionToken && !opts.requireOnChain) {
    const srl = checkRateLimit(req, "sess", 240, 60000);
    if (!srl.ok) return { ok: false, response: jsonRes({ error: "rate_limit_exceeded", message: "Session rate limit exceeded (240/min per IP)." }, 429, { "Cache-Control": "no-store", "Retry-After": String(srl.retryAfter), "X-RateLimit-Limit": String(srl.limit), "X-RateLimit-Remaining": "0" }) };
    const th = await sha256Hex(cred.sessionToken);
    const nowIso = new Date().toISOString();
    const tierInv = getInvoice(env, spotUsd, ep); const cost = tierInv.credit_cost || 1; const upd = await env.DB.prepare("UPDATE session_passes SET credits_remaining = credits_remaining - ?, last_used_at = ? WHERE token_hash = ? AND credits_remaining >= ? AND expires_at > ?").bind(cost, nowIso, th, cost, nowIso).run();
    const row = await env.DB.prepare("SELECT token_prefix, txid, txidem, unit_price_nexa, credits_total, credits_remaining, expires_at FROM session_passes WHERE token_hash = ? LIMIT 1").bind(th).first();
    if ((upd.meta?.changes ?? 0) > 0 && row) {
      const unitN = Number(row.unit_price_nexa || 100); const chargedN = Number((unitN * cost).toFixed(2));
      return {
        ok: true,
        receipt: {
          mode: "prepaid_session",
          txid: String(row.txid),
          txidem: row.txidem ? String(row.txidem) : null,
          paid_nexa: chargedN,
          paid_satoshis: Math.round(chargedN * 100),
          credits_charged: cost,
          recipient_address: env.MERCHANT_NEXA_ADDRESS,
          confirmations: 0,
          mempool_0conf: true,
          verified_via: "prepaid-session-pass",
          verification_ms: Number((performance.now() - t0).toFixed(2)),
          verified_at: nowIso,
          session_prefix: String(row.token_prefix),
          credits_remaining: Number(row.credits_remaining),
          credits_total: Number(row.credits_total),
          session_expires_at: String(row.expires_at),
        },
      };
    }
    if (!row) return { ok: false, response: build402(env, spotUsd, "invalid_session_token", "Unknown X-NexaRail-Session token. Mint a prepaid pass via POST /api/v1/sessions.", undefined, ep) };
    if (String(row.expires_at) <= nowIso) return { ok: false, response: build402(env, spotUsd, "session_expired", "Prepaid session pass has expired. Mint a new pass via POST /api/v1/sessions.", undefined, ep) };
    return { ok: false, response: build402(env, spotUsd, "session_credits_exhausted", "Prepaid session pass has 0 credits remaining. Mint a new pass via POST /api/v1/sessions.", undefined, ep) };
  }

  const raw = cred.txid?.trim();
  if (!raw) return { ok: false, response: build402(env, spotUsd, "payment_required", undefined, undefined, ep) };
  const norm = raw.toLowerCase();
  if (!HEX_64.test(norm)) return { ok: false, response: jsonRes({ error: "invalid_txid_format", message: "Payment transaction ID must be a 64-character hex Nexa txid or txidem (via X-Payment-TxId or x402 v2 PAYMENT-SIGNATURE)." }, 400, { "Cache-Control": "no-store" }) };
  const ex = await env.DB.prepare("SELECT txid FROM used_txids WHERE txid = ? OR txidem = ? LIMIT 1").bind(norm, norm).first();
  if (ex) return { ok: false, response: jsonRes({ error: "txid_already_used", message: "Replay rejected: this txid/txidem has already been redeemed.", txid: norm }, 409, { "Cache-Control": "no-store" }) };
  const orl = checkRateLimit(req, "rostrum_pay", 30, 60000);
  if (!orl.ok) return { ok: false, response: jsonRes({ error: "rate_limit_exceeded", message: "Too many on-chain verification attempts (30/min per IP). Use a Prepaid Session Pass for high-frequency calls." }, 429, { "Cache-Control": "no-store", "Retry-After": String(orl.retryAfter), "X-RateLimit-Limit": String(orl.limit), "X-RateLimit-Remaining": "0" }) };
  const inv = getInvoice(env, spotUsd, ep);
  const targetHex = String(env.MERCHANT_SCRIPT_HEX || "").toLowerCase();
  const targetCanon = env.MERCHANT_NEXA_ADDRESS.toLowerCase();
  const targetBare = bareAddr(targetCanon);
  let vtx, server;
  try {
    const r = await callRostrum([{ method: "blockchain.transaction.get", params: [norm, true] }]);
    vtx = r.data[0]; server = r.server;
  } catch (e) {
    if (e instanceof RostrumRpcError) return { ok: false, response: build402(env, spotUsd, "transaction_not_found", "Transaction not found in Nexa mempool or blockchain.", { txid: norm, rostrum_error: e.message }, ep) };
    return { ok: false, response: jsonRes({ error: "rostrum_unavailable", message: "Could not reach Nexa Rostrum servers." }, 503, { "Cache-Control": "no-store" }) };
  }
  let paidSats = 0;
  for (const v of (vtx?.vout || [])) {
    const spk = v.scriptPubKey; if (!spk || spk.group || spk.token_id_hex) continue;
    const hexOk = targetHex && typeof spk.hex === "string" && spk.hex.toLowerCase() === targetHex;
    const addrs = [...(typeof spk.address === "string" ? [spk.address] : []), ...(Array.isArray(spk.addresses) ? spk.addresses : [])];
    const addrOk = addrs.some((a) => a.toLowerCase() === targetCanon || bareAddr(a) === targetBare);
    if (hexOk || addrOk) paidSats += typeof v.value_satoshi === "number" ? Math.round(v.value_satoshi) : Math.round((v.value_coin ?? v.value ?? 0) * 100);
  }
  const confs = Math.max(0, Number(vtx?.confirmations ?? 0));
  if (paidSats < inv.amount_satoshis) {
    return { ok: false, response: build402(env, spotUsd, "insufficient_payment", "Paid " + (paidSats / 100).toFixed(2) + " NEXA, required " + inv.amount_nexa + " NEXA.", { paid_satoshis: paidSats, required_satoshis: inv.amount_satoshis }, ep) };
  }
  const cid = String(vtx?.txid || norm).toLowerCase();
  const cidem = vtx?.txidem ? String(vtx.txidem).toLowerCase() : null;
  const ex2 = await env.DB.prepare("SELECT txid FROM used_txids WHERE txid = ? OR txidem = ? LIMIT 1").bind(cid, cidem || cid).first();
  if (ex2) return { ok: false, response: jsonRes({ error: "txid_already_used", message: "Replay rejected: transaction already redeemed.", txid: cid }, 409, { "Cache-Control": "no-store" }) };
  const paidNexa = Number((paidSats / 100).toFixed(2));
  const ins = await env.DB.prepare("INSERT OR IGNORE INTO used_txids (txid, txidem, recipient_address, paid_satoshis, paid_nexa, confirmations, endpoint, verified_via, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(cid, cidem, env.MERCHANT_NEXA_ADDRESS, paidSats, paidNexa, confs, ep, server, new Date().toISOString()).run();
  if ((ins.meta?.changes ?? 0) === 0) return { ok: false, response: jsonRes({ error: "txid_already_used", message: "Replay rejected.", txid: cid }, 409, { "Cache-Control": "no-store" }) };
  return { ok: true, receipt: { mode: "onchain_0conf", txid: cid, txidem: cidem, paid_nexa: paidNexa, paid_satoshis: paidSats, recipient_address: env.MERCHANT_NEXA_ADDRESS, confirmations: confs, mempool_0conf: confs === 0, verified_via: server, verification_ms: Number((performance.now() - t0).toFixed(2)), verified_at: new Date().toISOString() } };
}


const CASHADDR_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const CASHADDR_MAP = new Map([...CASHADDR_CHARSET].map((c, i) => [c, i]));
function cashAddrPolymod(values) {
  const GEN = [0x98f2bc8e61n, 0x79b76d99e2n, 0xf33e5fb3c4n, 0xae2eabe2a8n, 0x1e4f43e470n];
  let c = 1n;
  for (const v of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(v);
    for (let i = 0; i < 5; i++) if ((c0 >> BigInt(i)) & 1n) c ^= GEN[i];
  }
  return c ^ 1n;
}
function isValidNexaAddr(raw, expectedNet = "mainnet") {
  const s = String(raw || "").trim();
  if (!s || (s !== s.toLowerCase() && s !== s.toUpperCase())) return false;
  const lower = s.toLowerCase();
  const colon = lower.indexOf(":");
  if (colon <= 0) return false;
  const prefix = lower.slice(0, colon), payload = lower.slice(colon + 1);
  if (expectedNet === "mainnet" && prefix !== "nexa") return false;
  if (expectedNet === "testnet" && prefix !== "nexatest") return false;
  if (prefix !== "nexa" && prefix !== "nexatest") return false;
  if (payload.length < 26 || payload.length > 112) return false;
  const vals = [];
  for (let i = 0; i < prefix.length; i++) vals.push(prefix.charCodeAt(i) & 0x1f);
  vals.push(0);
  for (let i = 0; i < payload.length; i++) {
    const d = CASHADDR_MAP.get(payload[i]);
    if (d === undefined) return false;
    vals.push(d);
  }
  return cashAddrPolymod(vals) === 0n;
}
const BAZAAR_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const BAZAAR_RESERVED = new Set(["api","admin","health","bazaar","facilitator","sessions","webhooks","pulse","data","arbitrage"]);

function decodeTxidFromSig(input) {
  const clean = String(input || "").trim();
  if (!clean) return "";
  if (HEX_64.test(clean)) return clean.toLowerCase();
  let obj = null;
  try { const p = JSON.parse(clean); if (p && typeof p === "object") obj = p; } catch {}
  if (!obj) obj = unb64Json(clean);
  if (obj && typeof obj === "object") {
    const inner = obj.payload && typeof obj.payload === "object" ? obj.payload : obj;
    const cand = inner.txid || inner.txidem || inner.transaction || inner.signature || obj.txid || obj.txidem || obj.transaction;
    if (typeof cand === "string" && HEX_64.test(cand.trim())) return cand.trim().toLowerCase();
  }
  return clean;
}

const HIGH_VALUE_AUTO_CONF_USD = 5;
function computeMinConfirmations(requested, priceNexa, spotUsd) {
  const req = Math.min(6, Math.max(0, Math.round(Number(requested) || 0)));
  const safeSpot = Number.isFinite(spotUsd) && spotUsd > 0 ? spotUsd : DEFAULT_SPOT_USD;
  const usdValue = Number(priceNexa || 0) * safeSpot;
  return usdValue >= HIGH_VALUE_AUTO_CONF_USD ? Math.max(1, req) : req;
}

async function verifyFacilitator(env, { txid, payTo, minSats, minConfirmations = 0, consume = false, resourceSlug = null, settlementScope = null }) {
  const t0 = performance.now();
  const net = env.NEXA_NETWORK === "testnet" ? "testnet" : "mainnet";
  const txNorm = String(txid || "").trim().toLowerCase();
  const payToRaw = String(payTo || "").trim();
  const payToCanon = payToRaw.toLowerCase();
  const payToBare = bareAddr(payToCanon);
  const dbRecip = settlementScope ? "bazaar:" + settlementScope + ":" + payToCanon : payToCanon;
  const reqSats = Math.max(100, Math.round(Number(minSats) || 10000));
  const reqNexa = Number((reqSats / 100).toFixed(2));
  const reqConf = Math.min(6, Math.max(0, Math.round(Number(minConfirmations) || 0)));
  const nowIso = new Date().toISOString();

  const fail = (error, reason, extra = {}) => ({
    valid: false, isValid: false, settled: false, alreadySettled: false,
    error, reason, txid: txNorm, txidem: null, payTo: payToCanon,
    paidSatoshis: 0, paidNexa: 0, requiredSatoshis: reqSats, requiredNexa: reqNexa,
    confirmations: 0, currentConfirmations: 0, requiredConfirmations: reqConf, mempool0Conf: false, verifiedVia: "none",
    verificationMs: Number((performance.now() - t0).toFixed(2)), verifiedAt: nowIso, ...extra,
  });

  if (!HEX_64.test(txNorm)) return fail("invalid_txid_format", "txid must be a 64-character hex Nexa txid or txidem.");
  if (!isValidNexaAddr(payToRaw, net)) return fail("invalid_pay_to", "payTo must be a valid " + net + " Nexa CashAddr with valid checksum.");

  const ex1 = await env.DB.prepare("SELECT txid FROM facilitator_verifications WHERE recipient_address = ? AND (txid = ? OR txidem = ?) LIMIT 1").bind(dbRecip, txNorm, txNorm).first();
  if (ex1 && consume) return fail("already_settled", "Replay rejected: txid/txidem already settled for this payTo recipient.", { alreadySettled: true });

  let vtx, server;
  try {
    const r = await callRostrum([{ method: "blockchain.transaction.get", params: [txNorm, true] }]);
    vtx = r.data[0]; server = r.server;
  } catch (e) {
    if (e instanceof RostrumRpcError) return fail("transaction_not_found", e.message);
    return fail("rostrum_unavailable", "Could not reach Nexa Rostrum servers.");
  }

  let paidSats = 0;
  for (const v of (vtx?.vout || [])) {
    const spk = v.scriptPubKey; if (!spk || spk.group || spk.token_id_hex) continue;
    const addrs = [...(typeof spk.address === "string" ? [spk.address] : []), ...(Array.isArray(spk.addresses) ? spk.addresses : [])];
    const okAddr = addrs.some((a) => a.toLowerCase() === payToCanon || bareAddr(a) === payToBare);
    if (okAddr) paidSats += typeof v.value_satoshi === "number" ? Math.round(v.value_satoshi) : Math.round((v.value_coin ?? v.value ?? 0) * 100);
  }
  const paidNexa = Number((paidSats / 100).toFixed(2));
  const confs = Math.max(0, Number(vtx?.confirmations ?? 0));
  const cid = String(vtx?.txid || txNorm).toLowerCase();
  const cidem = vtx?.txidem ? String(vtx.txidem).toLowerCase() : null;

  if (paidSats < reqSats) {
    return fail("insufficient_payment", paidSats === 0 ? "Transaction does not pay " + payToCanon : "Paid " + paidNexa + " NEXA to " + payToCanon + ", required " + reqNexa + " NEXA.", {
      txid: cid, txidem: cidem, paidSatoshis: paidSats, paidNexa, confirmations: confs, currentConfirmations: confs, mempool0Conf: confs === 0, verifiedVia: server,
    });
  }

  if (confs < reqConf) {
    return fail("insufficient_confirmations", "Transaction has " + confs + " confirmation(s), but " + reqConf + " confirmation(s) required for this payment tier. Retry with the same txid once confirmed.", {
      txid: cid, txidem: cidem, paidSatoshis: paidSats, paidNexa, confirmations: confs, currentConfirmations: confs, mempool0Conf: confs === 0, verifiedVia: server,
      doNotRepay: true, retryWithSameTxId: true, retryAfterSeconds: 30,
    });
  }

  const ex2 = ex1 || await env.DB.prepare("SELECT txid FROM facilitator_verifications WHERE recipient_address = ? AND (txid = ? OR txidem = ?) LIMIT 1").bind(dbRecip, cid, cidem || cid).first();
  if (ex2 && consume) {
    return fail("already_settled", "Replay rejected: transaction already settled for this payTo recipient.", {
      alreadySettled: true, txid: cid, txidem: cidem, paidSatoshis: paidSats, paidNexa, confirmations: confs, currentConfirmations: confs, mempool0Conf: confs === 0, verifiedVia: server,
    });
  }

  let didSettle = false;
  if (consume) {
    const ins = await env.DB.prepare("INSERT OR IGNORE INTO facilitator_verifications (txid, txidem, recipient_address, paid_satoshis, paid_nexa, confirmations, verified_via, resource_slug, verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(cid, cidem, dbRecip, paidSats, paidNexa, confs, server, resourceSlug || null, new Date().toISOString()).run();
    if ((ins.meta?.changes ?? 0) === 0) {
      return fail("already_settled", "Replay rejected: concurrently settled.", { alreadySettled: true, txid: cid, txidem: cidem, paidSatoshis: paidSats, paidNexa, confirmations: confs, currentConfirmations: confs, mempool0Conf: confs === 0, verifiedVia: server });
    }
    didSettle = true;
  }

  return {
    valid: true, isValid: true, settled: didSettle, alreadySettled: Boolean(ex2),
    txid: cid, txidem: cidem, payTo: payToCanon,
    paidSatoshis: paidSats, paidNexa, requiredSatoshis: reqSats, requiredNexa: reqNexa,
    confirmations: confs, currentConfirmations: confs, requiredConfirmations: reqConf, mempool0Conf: confs === 0, verifiedVia: server,
    verificationMs: Number((performance.now() - t0).toFixed(2)), verifiedAt: new Date().toISOString(),
  };
}

async function getGwStats(env) {
  try {
    const [txR, whR, spR] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(paid_nexa), 0) AS total FROM used_txids").first(),
      env.DB.prepare("SELECT COUNT(*) AS cnt FROM webhook_subscriptions WHERE status = 'active'").first(),
      env.DB.prepare("SELECT COUNT(*) AS cnt FROM session_passes WHERE credits_remaining > 0 AND expires_at > ?").bind(new Date().toISOString()).first(),
    ]);
    return { settledPayments: Number(txR?.cnt ?? 0), totalNexaEarned: Number(txR?.total ?? 0), activeWebhooks: Number(whR?.cnt ?? 0), activeSessions: Number(spR?.cnt ?? 0) };
  } catch { return { settledPayments: 0, totalNexaEarned: 0, activeWebhooks: 0, activeSessions: 0 }; }
}


function renderHtml(boot) {
  return renderDashboardHtml(boot);
}

function llmsTxt(env, spotUsd) {
  const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexarail.kanohost.uk").replace(/\/+$/, "");
  const inv = getInvoice(env, spotUsd);
  return "# NexaRail — Zero-Confirmation HTTP 402 & x402 v2 Payment Rails on Nexa\n\n> Real-time Nexa Layer-1 market telemetry (USD/BTC), whale alerts, block throughput, mempool sniper feeds, native token/group scanning, multi-exchange arbitrage, Rostrum address UTXOs, Web-to-Markdown extraction, HTTPS whale webhooks, and <20ms Prepaid Session Passes. Dual-compatible with standard x402 v2 (PAYMENT-REQUIRED / PAYMENT-SIGNATURE / PAYMENT-RESPONSE) and X-Payment-TxId.\n\n## Paid AI Agent Endpoints (HTTP 402 / x402 v2)\n- GET " + base + "/api/v1/data — Full global snapshot\n- GET " + base + "/api/v1/pulse — Compact USD/BTC & block pulse\n- GET " + base + "/api/v1/mempool — Mempool sniper & block throughput feed\n- GET " + base + "/api/v1/tokens — Native OP_GROUP / NFT token scanner\n- GET " + base + "/api/v1/arbitrage — Multi-exchange NEXA/USDT order-book & arbitrage spreads\n- GET " + base + "/api/v1/address/{cashaddr} — Live Rostrum balance, UTXOs, tokens & tx history\n- GET " + base + "/api/v1/extract?url=https://... — SSRF-safe Web-to-Markdown AI Reader\n- POST " + base + "/api/v1/webhooks — Register HTTPS whale/token alert webhook\n- POST " + base + "/api/v1/bazaar — List any HTTPS API/URL behind a seller-direct NEXA x402 paywall (/p/{slug})\n- POST " + base + "/api/v1/sessions — Mint Prepaid X-NexaRail-Session pass (floor(paid_nexa / " + inv.amount_nexa + ") calls, 30-day TTL, <20ms per call)\n\n## Free Endpoints\n- GET " + base + "/api/v1/facilitator/supported — Zero-fee Nexa x402 v2 Facilitator metadata\n- POST " + base + "/api/v1/facilitator/verify — Free 0-conf Nexa payment verifier for any payTo CashAddr\n- POST " + base + "/api/v1/facilitator/settle — 0-conf settlement with per-merchant replay lock\n- GET " + base + "/api/v1/bazaar — Discover all built-in + community /p/{slug} paid endpoints\n- GET " + base + "/api/v1/sessions — Prepaid session pricing or free balance check (with X-NexaRail-Session header)\n- GET " + base + "/api/public/stats\n- GET " + base + "/api/v1/webhooks\n- GET " + base + "/api/health\n- GET " + base + "/openapi.json\n- GET " + base + "/.well-known/ai-plugin.json\n\n## Payment (Dual x402 v2 + Native + Session Pass)\nPay >= " + inv.amount_nexa + " NEXA (~$" + inv.amount_usd_estimate.toFixed(6) + " USD, mode: " + inv.pricing_mode + ") to " + inv.recipient_address + " on " + inv.caip2_network + " and retry with:\n1. X-Payment-TxId: <64-char-hex-txid-or-txidem> (0-conf, ~320ms)\n2. PAYMENT-SIGNATURE: <base64 x402 v2 JSON or raw 64-hex>\n3. X-NexaRail-Session: nr_sess_... (or Authorization: Bearer nr_sess_..., <20ms prepaid pass)\n\n## MCP Server\nInstall via npm: npx -y nexarail-mcp (11 tools including create_nexarail_session, list_nexarail_bazaar & verify_nexa_payment)\n";
}

function openApiDoc(env, spotUsd) {
  const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexarail.kanohost.uk").replace(/\/+$/, "");
  const inv = getInvoice(env, spotUsd);
  const params = [
    { name: "X-Payment-TxId", in: "header", required: false, schema: { type: "string", pattern: "^[0-9a-fA-F]{64}$" } },
    { name: "PAYMENT-SIGNATURE", in: "header", required: false, description: "Standard x402 v2 base64 payment payload or raw txid", schema: { type: "string" } },
    { name: "X-NexaRail-Session", in: "header", required: false, description: "Prepaid session pass (nr_sess_...) for <20ms API calls", schema: { type: "string" } },
  ];
  const r = { "200": { description: "Paid JSON response (includes PAYMENT-RESPONSE header)" }, "402": { description: "Payment Required (x402 v2 PAYMENT-REQUIRED + " + inv.payment_protocol + ")" }, "409": { description: "Replay rejected" } };
  return { openapi: "3.1.0", info: { title: "NexaRail x402 v2 API", version: "3.1.0" }, servers: [{ url: base }], paths: { "/api/v1/data": { get: { summary: "Full global snapshot", parameters: params, responses: r } }, "/api/v1/pulse": { get: { summary: "Compact USD/BTC & chain pulse", parameters: params, responses: r } }, "/api/v1/mempool": { get: { summary: "Mempool sniper & block throughput feed", parameters: params, responses: r } }, "/api/v1/tokens": { get: { summary: "Native token/group scanner", parameters: params, responses: r } }, "/api/v1/arbitrage": { get: { summary: "Multi-exchange NEXA/USDT arbitrage spreads", parameters: params, responses: r } }, "/api/v1/address/{cashaddr}": { get: { summary: "Live Rostrum balance, UTXOs, tokens & history", parameters: params, responses: r } }, "/api/v1/extract": { get: { summary: "SSRF-safe Web-to-Markdown AI Reader (?url=https://...)", parameters: params, responses: r } }, "/api/v1/sessions": { get: { summary: "Prepaid session pricing or free balance check", parameters: [params[2]], responses: { "200": { description: "OK" } } }, post: { summary: "Mint prepaid X-NexaRail-Session pass from 1 on-chain 0-conf payment", parameters: [params[0], params[1]], responses: { "201": { description: "Session pass minted" }, "402": r["402"], "409": r["409"] } } }, "/api/v1/webhooks": { get: { summary: "Webhook schema & count", responses: { "200": { description: "OK" } } }, post: { summary: "Register HTTPS webhook", parameters: params, responses: r } }, "/api/v1/facilitator/supported": { get: { summary: "Zero-fee Nexa x402 v2 Facilitator metadata", responses: { "200": { description: "OK" } } } }, "/api/v1/facilitator/verify": { post: { summary: "Read-only 0-conf Nexa payment verifier for any payTo CashAddr", responses: { "200": { description: "Valid" }, "400": { description: "Invalid input" }, "402": { description: "Invalid or insufficient payment" } } } }, "/api/v1/facilitator/settle": { post: { summary: "0-conf Nexa payment verification with replay lock", responses: { "200": { description: "Settled" }, "400": { description: "Invalid input" }, "402": { description: "Invalid or insufficient payment" }, "409": r["409"] } } }, "/api/v1/bazaar": { get: { summary: "List built-in and community /p/{slug} x402 paywalls", responses: { "200": { description: "OK" } } }, post: { summary: "Register a seller-direct /p/{slug} paywall", parameters: params, responses: { "201": { description: "Paywall route listed" }, "402": r["402"], "409": { description: "Slug taken or replay rejected" } } } }, "/p/{slug}": { get: { summary: "Seller-direct x402 paywall proxy (100% on-chain to seller CashAddr)", parameters: [params[0], params[1]], responses: r } }, "/api/qr": { get: { summary: "Self-hosted SVG QR code for Nexa BIP21 payment URIs", parameters: [{ name: "uri", in: "query", required: true, schema: { type: "string" } }], responses: { "200": { description: "image/svg+xml" }, "400": { description: "Invalid Nexa URI" } } } }, "/api/public/stats": { get: { summary: "Free cached snapshot", responses: { "200": { description: "OK" } } } }, "/api/health": { get: { summary: "Health check", responses: { "200": { description: "OK" } } } } } };
}

function aiPluginDoc(env, spotUsd) {
  const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexarail.kanohost.uk").replace(/\/+$/, "");
  const inv = getInvoice(env, spotUsd);
  return { schema_version: "v1", logo_url: base + "/favicon.ico", name_for_human: "NexaRail", name_for_model: "nexarail_x402", description_for_human: "Nexa Layer-1 x402 v2 AI-agent gateway (market telemetry, whales, arbitrage, Rostrum address lookup, Web-to-Markdown, webhooks, and <20ms prepaid session passes).", description_for_model: "Query live Nexa L1 data, multi-exchange arbitrage, Rostrum address intelligence, and SSRF-safe Web-to-Markdown via HTTP 402 (x402 v2 + x402-nexa-0conf). Pay " + inv.amount_nexa + " NEXA per call or mint a prepaid session pass via POST /api/v1/sessions.", auth: { type: "none" }, api: { type: "openapi", url: base + "/openapi.json" }, payment: { protocol: inv.payment_protocol, x402_version: 2, chain: inv.chain, network: inv.network, caip2_network: inv.caip2_network, recipient_address: inv.recipient_address, amount_nexa: inv.amount_nexa, amount_usd_estimate: inv.amount_usd_estimate, pricing_mode: inv.pricing_mode, headers: inv.accepted_headers, session_endpoint: inv.session_endpoint, llms_txt: base + "/llms.txt" } };
}

const worker = {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, X-Payment-TxId, PAYMENT-SIGNATURE, X-PAYMENT, X-NexaRail-Session, Authorization" } });
    }
    const url = new URL(request.url);
    const path = url.pathname;
    const net = env.NEXA_NETWORK === "testnet" ? "testnet" : "mainnet";
    const isGet = request.method === "GET" || request.method === "HEAD";
    const method405 = () => jsonRes({ error: "method_not_allowed", message: "Method " + request.method + " not allowed. Use GET." }, 405, { Allow: "GET, HEAD, OPTIONS", "Cache-Control": "no-store" });

    if (path === "/api/qr") {
      if (!isGet) return method405();
      const rl = checkRateLimit(request, "qr", 60, 60000);
      if (!rl.ok) return jsonRes({ error: "rate_limit_exceeded", message: "Too many QR requests. Retry shortly." }, 429, { "Retry-After": String(rl.retryAfter), "X-RateLimit-Limit": String(rl.limit), "X-RateLimit-Remaining": "0" });
      const uri = (url.searchParams.get("uri") || "").trim();
      if (!/^(nexa|nexatest):[a-z0-9]{38,90}(\?[a-z0-9=&._%-]{1,120})?$/i.test(uri)) {
        return jsonRes({ error: "invalid_nexa_uri", message: "Provide a valid ?uri=nexa:<cashaddr>?amount=<nexa> payment URI." }, 400, { "Cache-Control": "no-store" });
      }
      const svg = renderSVG(uri, { ecc: "M", border: 2, whiteColor: "#FAF9F5", blackColor: "#111113" });
      return new Response(svg, { status: 200, headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Content-Security-Policy": "default-src 'none'; sandbox", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "public, max-age=3600", "Access-Control-Allow-Origin": "*" } });
    }
    if (path === "/favicon.ico") {
      if (!isGet) return method405();
      return new Response(FAVICON_SVG, { status: 200, headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" } });
    }

    if (path === "/api/v1/data" || path === "/api/v1/pulse" || path === "/api/v1/mempool" || path === "/api/v1/tokens") {
      if (!isGet) return method405();
      const snap = await getSnapshot(env, false, ctx);
      const chk = await verifyPay(request, env, path, snap.market.priceUsd);
      if (!chk.ok) return chk.response;
      const hdrs = paidHdrs(env, chk.receipt, { "X-Cache-Age-Seconds": String(snap.cache.ageSeconds) });
      if (path === "/api/v1/pulse") {
        return jsonRes({ status: "ok", service: "NexaRail", version: "2.0.0", feed: "compact_pulse", payment_receipt: chk.receipt, data: { price_usd: snap.market.priceUsd, price_btc: snap.market.priceBtc, change_24h_pct: snap.market.change24hPct, volume_24h_usd: snap.market.volume24hUsd, market_cap_usd: snap.market.marketCapUsd, block_height: snap.network.blockHeight, mempool_tx_count: snap.network.mempoolTxCount, hashrate_ths: snap.network.hashrateThs, difficulty: snap.network.difficulty, avg_block_time_sec: snap.network.avgBlockTimeSec, relay_fee_nexa_per_kb: snap.mempool.relayFeeNexaPerKb, top_whale_nexa: snap.whales[0]?.amountNexa ?? 0, active_token_count: snap.tokens.activeTokenCount, cache_age_seconds: snap.cache.ageSeconds } }, 200, hdrs);
      }
      if (path === "/api/v1/mempool") {
        return jsonRes({ status: "ok", service: "NexaRail", version: "2.0.0", feed: "mempool_sniper", payment_receipt: chk.receipt, data: { mempool: snap.mempool, blockStats: snap.blockStats, recentBlocks: snap.recentBlocks, whales: snap.whales, network: snap.network, cache: snap.cache } }, 200, hdrs);
      }
      if (path === "/api/v1/tokens") {
        return jsonRes({ status: "ok", service: "NexaRail", version: "2.0.0", feed: "native_tokens", payment_receipt: chk.receipt, data: { tokens: snap.tokens, blockHeight: snap.network.blockHeight, rostrumNode: snap.network.rostrumNode, cache: snap.cache } }, 200, hdrs);
      }
      return jsonRes({ status: "ok", service: "NexaRail", version: "2.0.0", payment_receipt: chk.receipt, data: snap }, 200, hdrs);
    }

    
    if (path === "/api/v1/arbitrage") {
      if (!isGet) return method405();
      const snap = await getSnapshot(env, false, ctx);
      const chk = await verifyPay(request, env, path, snap.market.priceUsd);
      if (!chk.ok) return chk.response;
      return jsonRes({ status: "ok", service: "NexaRail", version: "3.0.0", feed: "multi_exchange_arbitrage", payment_receipt: chk.receipt, data: { arbitrage: snap.arbitrage, spot_usd: snap.market.priceUsd, spot_btc: snap.market.priceBtc, cache: snap.cache } }, 200, paidHdrs(env, chk.receipt, { "X-Cache-Age-Seconds": String(snap.cache.ageSeconds) }));
    }

    if (path.startsWith("/api/v1/address/")) {
      if (!isGet) return method405();
      const rawAddr = safeDecode(path.slice("/api/v1/address/".length));
      if (rawAddr === null) return jsonRes({ error: "invalid_encoding", message: "Malformed URL encoding in address path." }, 400, { "Cache-Control": "no-store" });
      const addr = rawAddr.trim();
      if (!isValidNexaAddr(addr, net)) {
        return jsonRes({ error: "invalid_nexa_address", message: "Provide a valid " + net + " Nexa CashAddr with valid checksum." }, 400, { "Cache-Control": "no-store" });
      }
      const snap = await getSnapshot(env, false, ctx);
      const chk = await verifyPay(request, env, "/api/v1/address/" + addr, snap.market.priceUsd);
      if (!chk.ok) return chk.response;
      try {
        const rr = await callRostrum([
          { method: "blockchain.address.get_balance", params: [addr] },
          { method: "blockchain.address.listunspent", params: [addr] },
          { method: "blockchain.address.get_history", params: [addr] },
          { method: "token.address.get_balance", params: [addr] },
        ], 7000);
        const bal = rr.data[0] || {};
        const utxos = Array.isArray(rr.data[1]) ? rr.data[1] : [];
        const hist = Array.isArray(rr.data[2]) ? rr.data[2] : [];
        const tok = rr.data[3] || {};
        const cSats = Number(bal.confirmed || 0), uSats = Number(bal.unconfirmed || 0);
        const cNexa = Number((cSats / 100).toFixed(2)), uNexa = Number((uSats / 100).toFixed(2)), tNexa = Number((cNexa + uNexa).toFixed(2));
        return jsonRes({
          status: "ok", service: "NexaRail", version: "3.0.0", feed: "address_intelligence", payment_receipt: chk.receipt,
          data: {
            address: addr,
            balance: { confirmedSatoshis: cSats, unconfirmedSatoshis: uSats, confirmedNexa: cNexa, unconfirmedNexa: uNexa, totalNexa: tNexa, valueUsd: Number((tNexa * snap.market.priceUsd).toFixed(4)) },
            utxoCount: utxos.length,
            utxos: utxos.slice(0, 50).map((u) => ({ txHash: u.tx_hash, txPos: u.tx_pos, outpointHash: u.outpoint_hash, height: u.height, satoshis: u.value, nexa: Number((u.value / 100).toFixed(2)), hasToken: Boolean(u.has_token) })),
            tokenBalances: { confirmed: tok.confirmed || {}, unconfirmed: tok.unconfirmed || {} },
            txCount: hist.length,
            recentHistory: hist.slice(-25).reverse().map((h) => ({ txHash: h.tx_hash, height: h.height })),
            rostrumServer: rr.server, latencyMs: rr.latencyMs,
          },
        }, 200, paidHdrs(env, chk.receipt));
      } catch (e) {
        const refunded = await refundSessionIfNeeded(env, request, chk.receipt);
        return jsonRes({ error: "rostrum_address_query_failed", message: e instanceof Error ? e.message : String(e), credits_refunded: refunded, payment_receipt: chk.receipt }, 503, { "Cache-Control": "no-store" });
      }
    }

    if (path === "/api/v1/extract") {
      if (!isGet) return method405();
      const rawTarget = url.searchParams.get("url")?.trim() || "";
      if (!rawTarget) return jsonRes({ error: "missing_url_parameter", message: "Provide ?url=https://example.com to extract clean LLM-ready Markdown." }, 400, { "Cache-Control": "no-store" });
      const uc = validateHookUrl(rawTarget, url.hostname);
      if (!uc.ok) return jsonRes({ error: "invalid_target_url", message: uc.error }, 400, { "Cache-Control": "no-store" });
      const snap = await getSnapshot(env, false, ctx);
      const chk = await verifyPay(request, env, "/api/v1/extract", snap.market.priceUsd);
      if (!chk.ok) return chk.response;
      try {
        const extracted = await extractMarkdown(uc.url, url.hostname);
        return jsonRes({ status: "ok", service: "NexaRail", version: "3.0.0", feed: "web_to_markdown", payment_receipt: chk.receipt, data: extracted }, 200, paidHdrs(env, chk.receipt));
      } catch (e) {
        const refunded = await refundSessionIfNeeded(env, request, chk.receipt);
        return jsonRes({ error: "extract_failed", message: e instanceof Error ? e.message : String(e), credits_refunded: refunded, payment_receipt: chk.receipt }, 502, { "Cache-Control": "no-store" });
      }
    }

    if (path === "/api/v1/facilitator/supported") {
      if (!isGet) return method405();
      return jsonRes({
        service: "NexaRail x402 Facilitator", x402Version: 2, fee_bps: 0,
        fee_note: "Zero facilitator fee — 100% of on-chain NEXA goes directly to merchant payTo CashAddr.",
        highValueAutoConfirmUsd: HIGH_VALUE_AUTO_CONF_USD,
        minConfirmationsRange: [0, 6],
        tailstormReady: true,
        kinds: [{ x402Version: 2, scheme: "exact", network: "nexa:" + net, asset: "NEXA", decimals: 2, confirmationsRequired: 0, minConfirmationsSupported: [0, 6], verificationMethod: "rostrum-hybrid-0conf-or-confirmed" }],
        endpoints: { supported: "GET /api/v1/facilitator/supported", verify: "POST /api/v1/facilitator/verify", settle: "POST /api/v1/facilitator/settle" },
      }, 200, { "Cache-Control": "public, max-age=300" });
    }

    if (path === "/api/v1/facilitator/verify" || path === "/api/v1/facilitator/settle") {
      const rl = checkRateLimit(request, "fac", 30, 60000);
      if (!rl.ok) return jsonRes({ valid: false, isValid: false, error: "rate_limit_exceeded", message: "Facilitator rate limit exceeded (30/min per IP)." }, 429, { "Retry-After": String(rl.retryAfter), "X-RateLimit-Limit": String(rl.limit), "X-RateLimit-Remaining": "0" });
      if (request.method !== "POST") return jsonRes({ error: "method_not_allowed", message: "Use POST with JSON { txid, payTo, minAmountNexa, minConfirmations? }." }, 405);
      const jb = await readJsonBody(request, 32768);
      if (jb.kind === "too_large") return jsonRes({ valid: false, isValid: false, error: "payload_too_large", reason: "Request body exceeded 32 KB limit." }, 413, { "Cache-Control": "no-store" });
      if (jb.kind !== "ok") return jsonRes({ valid: false, isValid: false, error: "invalid_json", reason: "Body must be valid JSON." }, 400, { "Cache-Control": "no-store" });
      const body = jb.data;
      const rawTx = (typeof body?.txid === "string" && body.txid) || (typeof body?.paymentHeader === "string" && body.paymentHeader) || (typeof body?.paymentSignature === "string" && body.paymentSignature) || request.headers.get("payment-signature") || request.headers.get("x-payment-txid") || "";
      const txid = decodeTxidFromSig(rawTx);
      const payTo = (typeof body?.payTo === "string" && body.payTo) || (typeof body?.recipient_address === "string" && body.recipient_address) || "";
      const minSats = Number.isFinite(Number(body?.minAmountSatoshis)) && Number(body.minAmountSatoshis) > 0 ? Math.round(Number(body.minAmountSatoshis)) : Number.isFinite(Number(body?.minAmountNexa)) && Number(body.minAmountNexa) > 0 ? Math.round(Number(body.minAmountNexa) * 100) : 10000;
      const minConfirmations = Math.min(6, Math.max(0, Math.round(Number(body?.minConfirmations ?? body?.min_confirmations ?? 0) || 0)));
      const consume = path === "/api/v1/facilitator/settle";
      const res = await verifyFacilitator(env, { txid, payTo, minSats, minConfirmations, consume, resourceSlug: typeof body?.resource === "string" ? body.resource.slice(0, 64) : null });
      const st = res.valid ? 200 : res.error === "already_settled" ? 409 : (res.error === "invalid_txid_format" || res.error === "invalid_pay_to") ? 400 : res.error === "rostrum_unavailable" ? 503 : 402;
      const extraHdrs = { "Cache-Control": "no-store", "X-RateLimit-Limit": String(rl.limit), "X-RateLimit-Remaining": String(rl.remaining) };
      if (res.error === "insufficient_confirmations") {
        extraHdrs["Retry-After"] = String(res.retryAfterSeconds ?? 30);
      }
      if (res.valid && consume) {
        const net = env.NEXA_NETWORK === "testnet" ? "testnet" : "mainnet";
        extraHdrs["PAYMENT-RESPONSE"] = b64Json({ success: true, x402Version: 2, network: "nexa:" + net, transaction: res.txid, payTo: res.payTo, confirmations: res.confirmations, mode: minConfirmations > 0 ? "facilitator_confirmed" : "facilitator_0conf" });
      }
      return jsonRes({ service: "NexaRail x402 Facilitator", x402Version: 2, ...res }, st, extraHdrs);
    }

    if (path === "/api/v1/bazaar") {
      const snap = await getSnapshot(env, false, ctx);
      const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexarail.kanohost.uk").replace(/\/+$/, "");
      if (request.method === "GET") {
        const rowsRes = await env.DB.prepare("SELECT slug, title, description, category, http_method, merchant_address, price_nexa, COALESCE(min_confirmations, 0) AS min_confirmations, calls_count, total_nexa_earned, created_at FROM bazaar_routes WHERE status = 'active' ORDER BY calls_count DESC, created_at DESC LIMIT 50").all();
        const routes = (rowsRes.results || []).map((r) => ({
          slug: r.slug, title: r.title, description: r.description, category: r.category, method: r.http_method || "GET",
          proxy_url: base + "/p/" + r.slug, merchant_address: r.merchant_address, price_nexa: Number(r.price_nexa),
          min_confirmations: computeMinConfirmations(r.min_confirmations, r.price_nexa, snap.market.priceUsd),
          calls_count: Number(r.calls_count || 0), total_nexa_earned: Number(r.total_nexa_earned || 0), created_at: r.created_at,
        }));
        const lightInv = getInvoice(env, snap.market.priceUsd, "/api/v1/pulse");
        const proInv = getInvoice(env, snap.market.priceUsd, "/api/v1/data");
        const listInv = getInvoice(env, snap.market.priceUsd, "/api/v1/bazaar");
        const lightN = Number(lightInv.amount_nexa), proN = Number(proInv.amount_nexa), listN = Number(listInv.amount_nexa);
        return jsonRes({
          service: "NexaRail x402 Bazaar", x402Version: 2,
          description: "Permissionless AI-agent API & paywall directory on Nexa Layer-1. Sellers receive 100% of on-chain NEXA directly to their own CashAddr (0% custody, 0% facilitator fee).",
          pricing_tiers_usd: { light: 0.0005, pro: 0.0015, listing: 0.01 },
          high_value_auto_confirm_usd: HIGH_VALUE_AUTO_CONF_USD,
          max_min_confirmations: 6,
          listing_fee_nexa: listN, listing_fee_usd: listInv.amount_usd_estimate, listing_endpoint: "POST /api/v1/bazaar",
          built_in_endpoints: [
            { path: "/api/v1/pulse", method: "GET", tier: "light", price_usd: 0.0005, price_nexa: lightN, description: "Compact USD/BTC & chain pulse" },
            { path: "/api/v1/mempool", method: "GET", tier: "light", price_usd: 0.0005, price_nexa: lightN, description: "Mempool sniper & block throughput" },
            { path: "/api/v1/tokens", method: "GET", tier: "light", price_usd: 0.0005, price_nexa: lightN, description: "Native OP_GROUP & NFT scanner" },
            { path: "/api/v1/data", method: "GET", tier: "pro", price_usd: 0.0015, price_nexa: proN, description: "Full global Nexa snapshot" },
            { path: "/api/v1/arbitrage", method: "GET", tier: "pro", price_usd: 0.0015, price_nexa: proN, description: "Multi-exchange NEXA/USDT arbitrage spreads" },
            { path: "/api/v1/address/{cashaddr}", method: "GET", tier: "pro", price_usd: 0.0015, price_nexa: proN, description: "Live Rostrum balance, UTXOs & history" },
            { path: "/api/v1/extract?url=https://...", method: "GET", tier: "pro", price_usd: 0.0015, price_nexa: proN, description: "SSRF-safe Web-to-Markdown AI reader" },
            { path: "/api/v1/webhooks", method: "POST", tier: "listing", price_usd: 0.01, price_nexa: listN, description: "HTTPS whale/token alert webhook" },
            { path: "/api/v1/sessions", method: "POST", tier: "light", price_usd: 0.0005, price_nexa: lightN, description: "Prepaid X-NexaRail-Session pass (1 credit = $0.0005; light=1, pro=3, listing=20)" },
          ],
          community_routes_count: routes.length, community_routes: routes,
        }, 200, { "Cache-Control": "no-store" });
      }
      if (request.method === "POST") {
        const cred = extractPayCred(request);
        const hasCred = Boolean((cred.txid && cred.txid.trim()) || cred.sessionToken);
        const jb = await readJsonBody(request, 32768);
        if (jb.kind === "too_large") return jsonRes({ error: "payload_too_large", message: "Request body exceeded 32 KB limit." }, 413, { "Cache-Control": "no-store" });
        if (jb.kind === "empty" && !hasCred) return build402(env, snap.market.priceUsd, "payment_required", undefined, undefined, "/api/v1/bazaar");
        if (jb.kind !== "ok") return jsonRes({ error: "invalid_json", message: "Request body must be valid JSON." }, 400, { "Cache-Control": "no-store" });
        const body = jb.data;
        const slug = String(body?.slug || "").trim().toLowerCase();
        if (!BAZAAR_SLUG_RE.test(slug) || BAZAAR_RESERVED.has(slug)) return jsonRes({ error: "invalid_slug", message: "slug must be 3-40 lowercase letters, digits, or hyphens (e.g. 'lagos-weather')." }, 400);
        const dup = await env.DB.prepare("SELECT slug FROM bazaar_routes WHERE slug = ? LIMIT 1").bind(slug).first();
        if (dup) return jsonRes({ error: "slug_taken", message: "Slug '" + slug + "' is already listed in NexaRail Bazaar." }, 409);
        const uc = validateHookUrl(body?.target_url, url.hostname);
        if (!uc.ok) return jsonRes({ error: "invalid_target_url", message: uc.error }, 400);
        const mAddrRaw = String(body?.merchant_address || "").trim();
        if (!isValidNexaAddr(mAddrRaw, net)) return jsonRes({ error: "invalid_merchant_address", message: "Provide a valid " + net + " Nexa CashAddr with valid checksum." }, 400);
        const mAddr = mAddrRaw.toLowerCase();
        const pNexa = Number(body?.price_nexa);
        if (!Number.isFinite(pNexa) || pNexa < 10 || pNexa > 100000000) return jsonRes({ error: "invalid_price_nexa", message: "price_nexa must be between 10 and 100,000,000 NEXA." }, 400);
        const reqMinConf = body?.min_confirmations ?? body?.minConfirmations ?? 0;
        const minConfs = computeMinConfirmations(reqMinConf, pNexa, snap.market.priceUsd);
        const chk = await verifyPay(request, env, "/api/v1/bazaar", snap.market.priceUsd);
        if (!chk.ok) return chk.response;
        const title = String(body?.title || "").trim().slice(0, 80) || slug;
        const desc = String(body?.description || "").trim().slice(0, 240) || "Pay-per-call x402 endpoint powered by NexaRail.";
        const cat = String(body?.category || "api").trim().toLowerCase().slice(0, 24) || "api";
        const insBz = await env.DB.prepare("INSERT OR IGNORE INTO bazaar_routes (slug, title, description, target_url, http_method, merchant_address, price_nexa, min_confirmations, category, listing_txid, created_at, status) VALUES (?, ?, ?, ?, 'GET', ?, ?, ?, ?, ?, ?, 'active')").bind(slug, title, desc, uc.url, mAddr, Number(pNexa.toFixed(2)), minConfs, cat, chk.receipt.txid, new Date().toISOString()).run();
        if ((insBz.meta?.changes ?? 0) === 0) return jsonRes({ error: "slug_taken", message: "Slug '" + slug + "' was concurrently claimed." }, 409, { "Cache-Control": "no-store" });
        return jsonRes({
          status: "ok", service: "NexaRail x402 Bazaar",
          route: { slug, title, description: desc, category: cat, proxy_url: base + "/p/" + slug, merchant_address: mAddr, price_nexa: Number(pNexa.toFixed(2)), min_confirmations: minConfs, seller_revenue_share: "100% direct on-chain" },
          payment_receipt: chk.receipt,
        }, 201, paidHdrs(env, chk.receipt));
      }
      return jsonRes({ error: "method_not_allowed" }, 405);
    }

    if (path.startsWith("/p/")) {
      if (!isGet) return method405();
      const rawSlug = safeDecode(path.slice("/p/".length));
      if (rawSlug === null) return jsonRes({ error: "invalid_encoding", message: "Malformed URL encoding in Bazaar slug." }, 400, { "Cache-Control": "no-store" });
      const slug = rawSlug.trim().toLowerCase().replace(/\/+$/, "");
      const [route, snap] = await Promise.all([
        env.DB.prepare("SELECT slug, title, description, target_url, merchant_address, price_nexa, COALESCE(min_confirmations, 0) AS min_confirmations, status FROM bazaar_routes WHERE slug = ? LIMIT 1").bind(slug).first(),
        getSnapshot(env, false, ctx),
      ]);
      if (!route || route.status !== "active") return jsonRes({ error: "bazaar_route_not_found", message: "No active NexaRail Bazaar route found for '/p/" + slug + "'. Discover routes at GET /api/v1/bazaar." }, 404, { "Cache-Control": "no-store" });
      const base = (env.NEXT_PUBLIC_BASE_URL || "https://nexarail.kanohost.uk").replace(/\/+$/, "");
      const reqSats = Math.max(100, Math.round(Number(route.price_nexa) * 100));
      const reqConf = computeMinConfirmations(route.min_confirmations, route.price_nexa, snap.market.priceUsd);
      const x402Req = {
        x402Version: 2,
        resource: { url: base + "/p/" + route.slug, description: route.title + " — " + route.description, mimeType: "application/json" },
        accepts: [{ scheme: "exact", network: "nexa:" + net, asset: "NEXA", amount: String(reqSats), payTo: route.merchant_address, maxTimeoutSeconds: reqConf > 0 ? 900 : 300, extra: { decimals: 2, amountNexa: String(route.price_nexa), confirmationsRequired: reqConf, sellerTitle: route.title, bazaarSlug: route.slug } }],
      };
      const confNote = reqConf > 0 ? (reqConf + " confirmation(s) required") : "0-conf accepted";
      const seller402 = (err = "payment_required", msg, extra = {}, extraHdrs = {}) => jsonRes({
        x402Version: 2, error: err,
        message: msg || ("Send at least " + route.price_nexa + " NEXA directly to seller " + route.merchant_address + " and retry /p/" + route.slug + " with X-Payment-TxId or PAYMENT-SIGNATURE (" + confNote + ")."),
        bazaar_slug: route.slug, title: route.title, recipient_address: route.merchant_address, amount_nexa: String(route.price_nexa), confirmations_required: reqConf, requiredConfirmations: reqConf, accepts: x402Req.accepts, resource: x402Req.resource, ...extra,
      }, 402, {
        "Cache-Control": "no-store", "PAYMENT-REQUIRED": b64Json(x402Req),
        "X-Payment-Protocol": reqConf > 0 ? "x402-nexa-confirmed" : "x402-nexa-0conf", "X-Payment-Recipient": String(route.merchant_address),
        "X-Payment-Amount-Nexa": String(route.price_nexa), "X-Payment-Confirmations-Required": String(reqConf), "X-NexaRail-Proxy-Slug": String(route.slug),
        "WWW-Authenticate": 'Nexa402 realm="NexaRail-Bazaar:' + route.slug + '", chain="nexa", network="' + net + '", recipient="' + route.merchant_address + '", amount="' + route.price_nexa + '", confirmations="' + reqConf + '", x402Version="2"',
        ...extraHdrs,
      });
      const rawCred = request.headers.get("x-payment-txid")?.trim() || request.headers.get("payment-signature")?.trim() || request.headers.get("x-payment")?.trim() || "";
      if (!rawCred) return seller402();
      const prl = checkRateLimit(request, "rostrum_bazaar", 30, 60000);
      if (!prl.ok) return jsonRes({ error: "rate_limit_exceeded", message: "Too many on-chain Bazaar verification attempts (30/min per IP)." }, 429, { "Cache-Control": "no-store", "Retry-After": String(prl.retryAfter), "X-RateLimit-Limit": String(prl.limit), "X-RateLimit-Remaining": "0" });
      const txid = decodeTxidFromSig(rawCred);
      const chk = await verifyFacilitator(env, { txid, payTo: route.merchant_address, minSats: reqSats, minConfirmations: reqConf, consume: true, resourceSlug: route.slug, settlementScope: route.slug });
      if (!chk.valid) {
        if (chk.error === "already_settled") return jsonRes({ error: "txid_already_used", message: chk.reason, txid: chk.txid }, 409, { "Cache-Control": "no-store" });
        if (chk.error === "invalid_txid_format") return jsonRes({ error: chk.error, message: chk.reason }, 400, { "Cache-Control": "no-store" });
        if (chk.error === "insufficient_confirmations") {
          const retrySec = chk.retryAfterSeconds ?? 30;
          return seller402(
            chk.error,
            chk.reason,
            {
              confirmations: chk.confirmations,
              currentConfirmations: chk.confirmations,
              required_confirmations: reqConf,
              requiredConfirmations: reqConf,
              doNotRepay: true,
              retryWithSameTxId: true,
              retryAfterSeconds: retrySec,
            },
            { "Retry-After": String(retrySec) }
          );
        }
        return seller402(chk.error, chk.reason, { confirmations: chk.confirmations, currentConfirmations: chk.confirmations, required_confirmations: reqConf, requiredConfirmations: reqConf });
      }
      const uc = validateHookUrl(route.target_url, url.hostname);
      if (!uc.ok) return jsonRes({ error: "upstream_blocked", message: uc.error }, 502, { "Cache-Control": "no-store" });
      const upUrl = new URL(uc.url);
      url.searchParams.forEach((v, k) => { if (!upUrl.searchParams.has(k)) upUrl.searchParams.set(k, v); });
      try {
        const { res: upRes } = await safeFetch(upUrl.toString(), {
          method: "GET",
          signal: AbortSignal.timeout(8000),
          headers: { Accept: request.headers.get("accept") || "application/json, text/plain, */*", "User-Agent": "NexaRail-BazaarProxy/1.0 (+https://nexarail.com)" },
        }, 3, url.hostname);
        let bytes;
        try {
          bytes = await readCappedBytes(upRes, 2 * 1024 * 1024);
        } catch (ce) {
          if (ce instanceof Error && ce.message === "UPSTREAM_TOO_LARGE") return jsonRes({ error: "upstream_too_large", message: "Upstream payload exceeded 2 MB cap." }, 502, { "Cache-Control": "no-store" });
          throw ce;
        }
        ctx.waitUntil(env.DB.prepare("UPDATE bazaar_routes SET calls_count = calls_count + 1, total_nexa_earned = total_nexa_earned + ? WHERE slug = ?").bind(chk.paidNexa, route.slug).run());
        const payResp = b64Json({ success: true, x402Version: 2, network: "nexa:" + net, transaction: chk.txid, payTo: route.merchant_address, confirmations: chk.confirmations, mode: reqConf > 0 ? "bazaar_proxy_confirmed" : "bazaar_proxy_0conf", bazaarSlug: route.slug });
        return new Response(bytes, {
          status: upRes.status,
          headers: {
            "Content-Type": upRes.headers.get("content-type") || "application/octet-stream",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "no-referrer",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "PAYMENT-RESPONSE, X-Payment-Verified, X-Payment-TxId, X-Payment-Confirmations, X-NexaRail-Proxy-Slug",
            "Cache-Control": "no-store", "X-Payment-Verified": "true", "X-Payment-TxId": chk.txid, "X-Payment-Confirmations": String(chk.confirmations),
            "X-NexaRail-Proxy-Slug": String(route.slug), "PAYMENT-RESPONSE": payResp,
          },
        });
      } catch (e) {
        return jsonRes({ error: "upstream_fetch_failed", message: e instanceof Error ? e.message : String(e), payment_receipt: chk }, 502, { "Cache-Control": "no-store" });
      }
    }

    if (path === "/api/v1/sessions") {
      const snap = await getSnapshot(env, false, ctx);
      const inv = getInvoice(env, snap.market.priceUsd);
      if (request.method === "GET") {
        const rawTok = extractSessionTok(request);
        if (rawTok) {
          const th = await sha256Hex(rawTok);
          const row = await env.DB.prepare("SELECT token_prefix, txid, paid_nexa, unit_price_nexa, credits_total, credits_remaining, created_at, expires_at, last_used_at FROM session_passes WHERE token_hash = ? LIMIT 1").bind(th).first();
          if (!row) return jsonRes({ error: "session_not_found", message: "No prepaid session pass matches the provided token." }, 404, { "Cache-Control": "no-store" });
          const nowIso = new Date().toISOString();
          const expired = String(row.expires_at) <= nowIso;
          const rem = Number(row.credits_remaining);
          const tot = Number(row.credits_total);
          return jsonRes({
            status: "ok", service: "NexaRail",
            session: { token_prefix: row.token_prefix, active: !expired && rem > 0, expired, credits_total: tot, credits_remaining: rem, credits_used: tot - rem, unit_price_nexa: Number(row.unit_price_nexa), paid_nexa: Number(row.paid_nexa), funding_txid: row.txid, created_at: row.created_at, expires_at: row.expires_at, last_used_at: row.last_used_at || null },
          }, 200, { "Cache-Control": "no-store", "X-Session-Credits-Remaining": String(rem), "X-Session-Expires-At": String(row.expires_at) });
        }
        const unitN = Number(inv.amount_nexa);
        return jsonRes({
          service: "NexaRail Prepaid Sessions", protocol: "x402-nexa-0conf", x402Version: 2,
          description: "Pay once on Nexa L1 (0-conf accepted) to mint an X-NexaRail-Session bearer pass. Subsequent calls settle in <20ms (Light = 1 credit, Pro = 3 credits, Listing/Webhook = 20 credits).",
          unit_price_nexa: unitN, unit_price_usd_estimate: inv.amount_usd_estimate, ttl_days: 30,
          recipient_address: inv.recipient_address,
          examples: [{ send_nexa: unitN * 10, credits: 10 }, { send_nexa: unitN * 50, credits: 50 }, { send_nexa: unitN * 100, credits: 100 }],
          mint: { method: "POST", endpoint: "/api/v1/sessions", headers: ["X-Payment-TxId: <64-hex-txid>", "or PAYMENT-SIGNATURE: <x402-v2-payload>"] },
          balance_check: { method: "GET", endpoint: "/api/v1/sessions", headers: ["X-NexaRail-Session: nr_sess_...", "or Authorization: Bearer nr_sess_..."], cost: "free" },
        }, 200, { "Cache-Control": "no-store" });
      }
      if (request.method === "POST") {
        const chk = await verifyPay(request, env, "/api/v1/sessions", snap.market.priceUsd, { requireOnChain: true });
        if (!chk.ok) return chk.response;
        const unitSats = inv.amount_satoshis;
        const creditsTotal = Math.min(100000, Math.max(1, Math.floor(chk.receipt.paid_satoshis / unitSats)));
        const unitPriceNexa = Number(inv.amount_nexa);
        const token = genSessionToken();
        const tokenHash = await sha256Hex(token);
        const tokenPrefix = token.slice(0, 14) + "…";
        const createdAt = new Date().toISOString();
        const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
        await env.DB.prepare("INSERT INTO session_passes (token_hash, token_prefix, txid, txidem, paid_satoshis, paid_nexa, unit_price_nexa, credits_total, credits_remaining, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(tokenHash, tokenPrefix, chk.receipt.txid, chk.receipt.txidem || null, chk.receipt.paid_satoshis, chk.receipt.paid_nexa, unitPriceNexa, creditsTotal, creditsTotal, createdAt, expiresAt).run();
        const sessReceipt = { ...chk.receipt, credits_remaining: creditsTotal, credits_total: creditsTotal, session_expires_at: expiresAt };
        return jsonRes({
          status: "ok", service: "NexaRail", version: "3.1.0",
          session: { session_token: token, token_prefix: tokenPrefix, header_name: "X-NexaRail-Session", authorization_scheme: "Bearer", credits_total: creditsTotal, credits_remaining: creditsTotal, unit_price_nexa: unitPriceNexa, paid_nexa: chk.receipt.paid_nexa, created_at: createdAt, expires_at: expiresAt, note: "Store session_token securely — only its SHA-256 hash is persisted on the server." },
          payment_receipt: chk.receipt,
        }, 201, paidHdrs(env, sessReceipt));
      }
      return jsonRes({ error: "method_not_allowed" }, 405);
    }

    if (path === "/api/v1/webhooks") {
      const snap = await getSnapshot(env, false, ctx);
      const inv = getInvoice(env, snap.market.priceUsd, "/api/v1/webhooks");
      if (request.method === "GET") {
        const gs = await getGwStats(env);
        return jsonRes({ service: "NexaRail Webhooks", active_subscriptions: gs.activeWebhooks, registration: { method: "POST", endpoint: "/api/v1/webhooks", requires_header: "X-Payment-TxId", protocol: inv.payment_protocol, amount_nexa: inv.amount_nexa, amount_usd_estimate: inv.amount_usd_estimate, body_schema: { url: "https://your-server.example/webhook", label: "Optional label", min_amount_nexa: "Default 1000000", event_type: "whale_alert | token_activity | all" } } });
      }
      if (request.method === "POST") {
        const cred = extractPayCred(request);
        const hasCred = Boolean((cred.txid && cred.txid.trim()) || cred.sessionToken);
        const jb = await readJsonBody(request, 32768);
        if (jb.kind === "too_large") return jsonRes({ error: "payload_too_large", message: "Request body exceeded 32 KB limit." }, 413, { "Cache-Control": "no-store" });
        if (jb.kind === "empty" && !hasCred) return build402(env, snap.market.priceUsd, "payment_required", undefined, undefined, "/api/v1/webhooks");
        if (jb.kind !== "ok") return jsonRes({ error: "invalid_json", message: "Request body must be valid JSON." }, 400, { "Cache-Control": "no-store" });
        const body = jb.data;
        const uc = validateHookUrl(body?.url, url.hostname); if (!uc.ok) return jsonRes({ error: "invalid_webhook_url", message: uc.error }, 400, { "Cache-Control": "no-store" });
        const minA = Number.isFinite(Number(body?.min_amount_nexa)) && Number(body.min_amount_nexa) >= 100 ? Math.round(Number(body.min_amount_nexa)) : 1000000;
        const ev = body?.event_type === "token_activity" || body?.event_type === "all" ? body.event_type : "whale_alert";
        const label = typeof body?.label === "string" && body.label.trim() ? body.label.trim().slice(0, 64) : "Whale Alert Hook";
        const chk = await verifyPay(request, env, "/api/v1/webhooks", snap.market.priceUsd);
        if (!chk.ok) return chk.response;
        const id = "wh_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
        const createdAt = new Date().toISOString();
        await env.DB.prepare("INSERT INTO webhook_subscriptions (id, url, label, min_amount_nexa, event_type, payment_txid, created_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'active')").bind(id, uc.url, label, minA, ev, chk.receipt.txid, createdAt).run();
        return jsonRes({ status: "ok", subscription: { id, label, event_type: ev, min_amount_nexa: minA, created_at: createdAt, status: "active" }, payment_receipt: chk.receipt }, 201, paidHdrs(env, chk.receipt));
      }
      return jsonRes({ error: "method_not_allowed" }, 405);
    }

    if (path === "/api/public/stats") {
      if (!isGet) return method405();
      const force = url.searchParams.get("refresh") === "1";
      const [snap, gs] = await Promise.all([getSnapshot(env, force, ctx), getGwStats(env)]);
      return jsonRes({ snapshot: snap, gateway: { invoice: getInvoice(env, snap.market.priceUsd), ...gs } });
    }
    if (path === "/api/health") {
      if (!isGet) return method405();
      const snap = await getSnapshot(env, false, ctx);
      return jsonRes({ status: "healthy", service: "NexaRail", version: "2.0.0", runtime: "cloudflare-workers-edge", timestamp: new Date().toISOString(), network: env.NEXA_NETWORK || "mainnet", merchant_address: env.MERCHANT_NEXA_ADDRESS, cache_mode: snap.cache.mode, cache_age_seconds: snap.cache.ageSeconds });
    }
    if (path === "/llms.txt") {
      if (!isGet) return method405();
      const snap = await getSnapshot(env, false, ctx);
      return new Response(llmsTxt(env, snap.market.priceUsd), { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" } });
    }
    if (path === "/openapi.json") {
      if (!isGet) return method405();
      const snap = await getSnapshot(env, false, ctx);
      return jsonRes(openApiDoc(env, snap.market.priceUsd), 200, { "Cache-Control": "public, max-age=300" });
    }
    if (path === "/.well-known/ai-plugin.json") {
      if (!isGet) return method405();
      const snap = await getSnapshot(env, false, ctx);
      return jsonRes(aiPluginDoc(env, snap.market.priceUsd), 200, { "Cache-Control": "public, max-age=300" });
    }
    if (path === "/" || path === "/index.html") {
      if (!isGet) return method405();
      const [snap, gs] = await Promise.all([getSnapshot(env, false, ctx), getGwStats(env)]);
      return new Response(renderHtml({ snapshot: snap, gateway: { invoice: getInvoice(env, snap.market.priceUsd), ...gs } }), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "strict-origin-when-cross-origin" } });
    }
    return jsonRes({ error: "not_found", path }, 404);
  },
  async scheduled(_event, env, ctx) {
    const ttlMs = Number(env.CACHE_TTL_MS) >= 10000 ? Number(env.CACHE_TTL_MS) : DEFAULT_TTL_MS;
    ctx.waitUntil(refreshAndPersist(env, ttlMs));
  },
};
export default worker;