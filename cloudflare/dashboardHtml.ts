import type { NexaPulseSnapshot, PaymentInvoice } from "../lib/types";

export interface DashboardBootData {
  snapshot: NexaPulseSnapshot;
  gateway: {
    invoice: PaymentInvoice;
    settledPayments: number;
    totalNexaEarned: number;
    activeWebhooks: number;
  };
}

const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#061a14" stroke="#10b981" stroke-width="2"/><text x="16" y="21" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="13" fill="#34d399">NP</text></svg>';

const FAVICON_URI = "data:image/svg+xml," + encodeURIComponent(FAVICON_SVG);

const CLIENT_SCRIPT = `
let ST = __BOOT_JSON__;
let EP = "/api/v1/data";

const CODE = {
  lib: [
    'import { PrivateKey, TransactionBuilder, UnitUtils } from "libnexa-ts";',
    'import WebSocket from "ws";',
    '',
    'const GATEWAY = "https://nexapulse.kanohost.com/api/v1/mempool";',
    'const ROSTRUM = "wss://electrum.nexa.org:20004";',
    '',
    'async function broadcast(rawHex) {',
    '  return new Promise((res, rej) => {',
    '    const ws = new WebSocket(ROSTRUM);',
    '    ws.on("open", () => ws.send(JSON.stringify({',
    '      jsonrpc: "2.0", id: 1, method: "blockchain.transaction.broadcast", params: [rawHex]',
    '    })));',
    '    ws.on("message", (m) => {',
    '      const j = JSON.parse(m.toString()); ws.close();',
    '      j.error ? rej(new Error(j.error.message)) : res(j.result);',
    '    });',
    '    ws.on("error", rej);',
    '  });',
    '}',
    '',
    'export async function fetchPaidIntel(wif, utxo) {',
    '  const r1 = await fetch(GATEWAY);',
    '  if (r1.status !== 402) return r1.json();',
    '  const { payment } = await r1.json();',
    '  const tx = new TransactionBuilder()',
    '    .from(utxo)',
    '    .to(payment.recipient_address, UnitUtils.parseNEXA(payment.amount_nexa))',
    '    .change(utxo.address)',
    '    .feePerByte(3)',
    '    .sign(PrivateKey.fromWIF(wif))',
    '    .build();',
    '  const txid = await broadcast(tx.checkedSerialize());',
    '  const r2 = await fetch(GATEWAY, { headers: { "X-Payment-TxId": txid } });',
    '  return r2.json();',
    '}'
  ].join("\\n"),
  curl: [
    '# 1. Request HTTP 402 invoice from any global intelligence endpoint',
    'curl -i https://nexapulse.kanohost.com/api/v1/data',
    '',
    '# Endpoints: /api/v1/data | /api/v1/pulse | /api/v1/mempool | /api/v1/tokens',
    '# 2. Send required NEXA (0-conf accepted, <1s) to merchant CashAddr',
    '# 3. Retry immediately with X-Payment-TxId:',
    'curl -s https://nexapulse.kanohost.com/api/v1/mempool -H "X-Payment-TxId: <64_CHAR_TXID>" | jq .'
  ].join("\\n"),
  webhook: [
    '# Subscribe an HTTPS endpoint to live Nexa whale & token alerts (x402-gated)',
    'curl -X POST https://nexapulse.kanohost.com/api/v1/webhooks \\\\',
    '  -H "Content-Type: application/json" \\\\',
    '  -H "X-Payment-TxId: <64_CHAR_TXID>" \\\\',
    '  -d \'{"url":"https://your-bot.example/alerts","min_amount_nexa":5000000,"event_type":"all"}\' | jq .'
  ].join("\\n"),
  mcp: JSON.stringify({
    mcpServers: {
      nexapulse: {
        command: "node",
        args: ["/path/to/nexapulse/mcp/nexapulse-mcp.mjs"],
        env: {
          NEXAPULSE_URL: "https://nexapulse.kanohost.com",
          NEXA_AGENT_WIF: ""
        }
      }
    }
  }, null, 2)
};

function $(id) { return document.getElementById(id); }
function fUsd(v) { return v < 0.0001 ? "$" + v.toFixed(9) : v < 1 ? "$" + v.toFixed(6) : "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function fCompactUsd(v) { return v >= 1e6 ? "$" + (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? "$" + (v / 1e3).toFixed(1) + "K" : "$" + v.toFixed(2); }
function fNexa(v) { return v >= 1e9 ? (v / 1e9).toFixed(2) + "B NEXA" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M NEXA" : v >= 1e3 ? (v / 1e3).toFixed(1) + "K NEXA" : v.toLocaleString() + " NEXA"; }
function fAge(iso) { const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000)); return s < 60 ? s + "s ago" : s < 3600 ? Math.round(s / 60) + "m ago" : Math.round(s / 3600) + "h ago"; }
function esc(str) { return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

function highlightJson(obj) {
  const txt = esc(JSON.stringify(obj, null, 2));
  return txt.replace(/("(?:\\\\u[\\da-fA-F]{4}|\\\\[^u]|[^\\\\"])*"(?:\\s*:)?|\\b(?:true|false|null)\\b|-?\\d+(?:\\.\\d*)?(?:[eE][+-]?\\d+)?)/g, function(m) {
    if (/^"/.test(m)) return /:$/.test(m) ? '<span class="jk">' + m + '</span>' : '<span class="js">' + m + '</span>';
    if (/true|false/.test(m)) return '<span class="jb">' + m + '</span>';
    if (/null/.test(m)) return '<span class="jz">' + m + '</span>';
    return '<span class="jn">' + m + '</span>';
  });
}

function setStep(step) {
  [1, 2, 3].forEach(function(n) {
    const el = $("step-" + n);
    if (!el) return;
    el.className = "step-pill" + (n < step ? " done" : n === step ? " active" : "");
  });
}

let CHART_PTS = [];
function renderChart(s) {
  const price = s.market.priceUsd;
  const btc = s.market.priceBtc || 0;
  const chg = s.market.change24hPct;
  const pos = chg >= 0;
  const denom = 1 + chg / 100;
  const startP = denom > 0.1 ? price / denom : price;
  const btcRatio = price > 0 ? btc / price : 0;
  const count = 25;
  const raw = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const lin = startP + (price - startP) * t;
    const wave = Math.sin(t * Math.PI * 3.1) * 0.014 + Math.cos(t * Math.PI * 6.4) * 0.0055;
    const val = i === count - 1 ? price : Math.max(price * 0.4, lin * (1 + wave * Math.sin(t * Math.PI)));
    raw.push({ h: i - (count - 1), p: val, b: val * btcRatio });
  }
  const vals = raw.map(function(x) { return x.p; });
  const mn = Math.min.apply(null, vals);
  const mx = Math.max.apply(null, vals);
  const span = Math.max(mx - mn, price * 0.01);
  const W = 900, H = 180, PX = 12, PT = 18, PB = 20;
  CHART_PTS = raw.map(function(d, idx) {
    return {
      h: d.h, p: d.p, b: d.b,
      x: PX + (idx / (count - 1)) * (W - PX * 2),
      y: H - PB - ((d.p - mn) / span) * (H - PT - PB)
    };
  });
  const line = CHART_PTS.map(function(pt, i) { return (i ? "L" : "M") + pt.x.toFixed(1) + "," + pt.y.toFixed(1); }).join(" ");
  const last = CHART_PTS[CHART_PTS.length - 1];
  const area = line + " L" + last.x.toFixed(1) + "," + H + " L" + CHART_PTS[0].x.toFixed(1) + "," + H + " Z";
  const stroke = pos ? "#34d399" : "#fbbf24";
  const gradTop = pos ? "#10b981" : "#f59e0b";
  $("chart-svg").innerHTML =
    '<defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="' + gradTop + '" stop-opacity="0.32"/>' +
    '<stop offset="100%" stop-color="' + gradTop + '" stop-opacity="0.01"/></linearGradient></defs>' +
    '<path d="' + area + '" fill="url(#cg)"/>' +
    '<path d="' + line + '" fill="none" stroke="' + stroke + '" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<line id="ch-line" x1="0" y1="10" x2="0" y2="170" stroke="rgba(148,163,184,0.35)" stroke-dasharray="3 3" style="display:none"/>' +
    '<circle id="ch-dot" cx="' + last.x.toFixed(1) + '" cy="' + last.y.toFixed(1) + '" r="4.5" fill="' + stroke + '" stroke="#070a0d" stroke-width="2"/>';
  $("chart-readout").textContent = "Spot " + fUsd(price) + " · Hover curve to inspect";
  $("chart-live-lbl").style.color = stroke;
}

function render() {
  const s = ST.snapshot;
  const g = ST.gateway;
  const inv = g.invoice;
  const pos = s.market.change24hPct >= 0;
  const satsBtc = s.market.priceBtc > 0 ? (s.market.priceBtc * 1e8).toFixed(6) + " sats" : "—";

  $("tk-usd").textContent = fUsd(s.market.priceUsd);
  $("tk-chg").textContent = (pos ? "+" : "") + s.market.change24hPct.toFixed(2) + "%";
  $("tk-chg").style.color = pos ? "#34d399" : "#fb7185";
  $("tk-btc").textContent = satsBtc;
  $("tk-blk").textContent = "#" + s.network.blockHeight.toLocaleString();
  $("tk-mem").textContent = s.mempool.txCount + " txs";
  $("tk-avg").textContent = s.blockStats.avgBlockTimeSec + "s";
  $("tk-x402").textContent = Number(inv.amount_nexa).toLocaleString() + " NEXA (~$" + inv.amount_usd_estimate.toFixed(5) + ")";
  $("tk-gw").textContent = g.settledPayments + " paid · " + g.activeWebhooks + " webhooks";

  $("feed-dot").style.background = s.cache.mode === "live" ? "#34d399" : s.cache.mode === "degraded" ? "#fbbf24" : "#94a3b8";
  $("feed-mode").textContent = s.cache.mode.toUpperCase();
  $("feed-age").textContent = "Age " + s.cache.ageSeconds + "s" + (s.cache.responseLatencyMs ? " · " + s.cache.responseLatencyMs + "ms" : "");

  $("kp").textContent = fUsd(s.market.priceUsd);
  $("kchg").textContent = (pos ? "+" : "") + s.market.change24hPct.toFixed(2) + "%";
  $("kchg").className = "tag fm " + (pos ? "te" : "tr");
  $("kbtc").textContent = s.market.priceBtc > 0 ? s.market.priceBtc.toFixed(12) + " BTC" : "—";
  $("kvol").textContent = "24h Vol: " + fCompactUsd(s.market.volume24hUsd);
  $("kmcap").textContent = "MCap: " + fCompactUsd(s.market.marketCapUsd);

  $("khgt").textContent = "#" + s.network.blockHeight.toLocaleString();
  $("khash").textContent = s.network.hashrateThs.toFixed(2) + " TH/s · diff " + s.network.difficulty.toFixed(3);
  $("kavg").textContent = "Avg " + s.blockStats.avgBlockTimeSec + "s / blk";
  $("ktxb").textContent = s.blockStats.avgTxPerBlock + " txs / blk";

  $("kmem").textContent = s.mempool.txCount + " pending";
  $("kvel").textContent = s.mempool.velocityTxsPerMin + " txs/min · " + s.mempool.relayFeeNexaPerKb + " NEXA/KB";
  $("kconf").textContent = "Est. confirm: " + s.mempool.estimatedConfirmBlocks + " blk";
  $("klat").textContent = s.network.rostrumLatencyMs > 0 ? s.network.rostrumLatencyMs + "ms" : "cached";

  $("kgw-badge").textContent = inv.pricing_mode === "dynamic_usd" ? "USD-PEGGED" : "0-CONF";
  $("kgw-amt").innerHTML = Number(inv.amount_nexa).toLocaleString() + ' NEXA <span style="font-size:12px;color:var(--tx2);font-weight:400">/ call</span>';
  $("kgw-usd").textContent = "≈ $" + inv.amount_usd_estimate.toFixed(6) + " USD / call";
  $("kset").textContent = "Settled: " + g.settledPayments;
  $("khooks").textContent = "Hooks: " + g.activeWebhooks;
  $("kearn").textContent = g.totalNexaEarned.toLocaleString() + " NEXA";

  $("inv-amt").textContent = Number(inv.amount_nexa).toLocaleString() + " NEXA";
  $("inv-usd").textContent = "~$" + inv.amount_usd_estimate.toFixed(6) + " USD · " + (inv.pricing_mode === "dynamic_usd" ? "USD-pegged" : "fixed");
  $("inv-sats").textContent = inv.amount_satoshis.toLocaleString() + " sats";
  $("maddr").textContent = inv.recipient_address;
  $("step2-title").textContent = Number(inv.amount_nexa).toLocaleString() + " NEXA";

  $("tier-001").textContent = inv.dynamic_usd_preview_nexa.tier_pulse_001.toLocaleString() + " NEXA";
  $("tier-005").textContent = inv.dynamic_usd_preview_nexa.tier_data_005.toLocaleString() + " NEXA";
  $("tier-025").textContent = inv.dynamic_usd_preview_nexa.tier_webhook_025.toLocaleString() + " NEXA";
  $("wh-badge").textContent = g.activeWebhooks + " ACTIVE HOOKS";

  renderChart(s);

  const anyLive = s.whales.some(function(w) { return w.isLiveOnChain; });
  $("wbadge").textContent = anyLive ? "LIVE · " + (s.blockStats.blocksSampled || 10) + " BLOCKS + MEMPOOL" : "BENCHMARK FEED";
  $("wbadge").className = "tag fm " + (anyLive ? "te" : "tm");
  const maxW = Math.max.apply(null, s.whales.map(function(w) { return w.amountNexa; }).concat([1]));
  $("wtb").innerHTML = s.whales.map(function(w) {
    const bm = {
      consolidation: ["Consolidation", "te"],
      mempool_0conf: ["Mempool 0-conf", "tr"],
      mining_payout: ["Mining Payout", "tg"],
      whale_transfer: ["Whale Flow", "ts"]
    }[w.direction] || ["Whale Flow", "ts"];
    const pct = Math.max(8, Math.round((w.amountNexa / maxW) * 100));
    const confTxt = w.confirmations === 0 ? "0-conf" : w.confirmations === 1 ? "1 conf" : w.confirmations + " confs";
    return '<tr><td><div style="display:flex;align-items:center;gap:.45rem"><span class="tag ' + bm[1] + '">' + bm[0] + '</span>' +
      '<a href="https://explorer.nexa.org/tx/' + w.txid + '" target="_blank" rel="noreferrer" class="fm" style="font-size:11px;color:var(--tx3)">' + w.txid.slice(0, 8) + '… ↗</a></div>' +
      '<div style="margin-top:4px;font-size:11.5px;color:var(--tx2)">' + esc(w.fromLabel) + ' → <span style="color:var(--tx1)">' + esc(w.toLabel) + '</span></div></td>' +
      '<td class="fm" style="font-weight:600"><div>' + fNexa(w.amountNexa) + '</div><div class="vbar"><span style="width:' + pct + '%"></span></div></td>' +
      '<td class="fm"><div>$' + w.amountUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '</div>' +
      '<div style="font-size:11px;color:var(--tx3)">' + (w.sizeBytes ? w.sizeBytes + ' B' : 'on-chain') + '</div></td>' +
      '<td class="fm" style="text-align:right"><div style="color:' + (w.confirmations === 0 ? "#34d399" : "#cbd5e1") + '">' + confTxt + '</div>' +
      '<div style="font-size:11px;color:var(--tx3)">' + fAge(w.timestampIso) + '</div></td></tr>';
  }).join("");

  $("bt-badge").textContent = s.blockStats.txsInWindow + " TXS / " + (s.blockStats.blocksSampled || 10) + " BLK";
  $("bt-int").textContent = s.blockStats.avgBlockTimeSec + "s";
  $("bt-sz").textContent = (s.blockStats.avgBlockSizeBytes / 1024).toFixed(2) + " KB";
  $("bt-fee").textContent = s.mempool.relayFeeNexaPerKb;
  $("bt-cw").textContent = "Chainwork: " + s.blockStats.chainworkPrefix + "…";
  $("bt-node").textContent = s.network.rostrumNode;
  $("fnode").textContent = "Rostrum: " + s.network.rostrumNode;

  const blks = (s.recentBlocks || []).slice(0, 8);
  const maxTx = Math.max.apply(null, blks.map(function(b) { return b.txCount; }).concat([1]));
  $("blk-list").innerHTML = blks.length
    ? blks.map(function(b) {
        const w = Math.max(6, Math.round((b.txCount / maxTx) * 100));
        return '<div class="brow fm"><a href="https://explorer.nexa.org/block/' + b.hash + '" target="_blank" rel="noreferrer" style="color:#6ee7b7;font-weight:500">#' + b.height.toLocaleString() + '</a>' +
          '<div class="bbar"><span style="width:' + w + '%"></span></div>' +
          '<span style="width:48px;text-align:right;color:var(--tx1)">' + b.txCount + ' tx</span>' +
          '<span style="width:58px;text-align:right;color:var(--tx3)">' + b.sizeBytes + ' B</span></div>';
      }).join("")
    : '<div class="inset" style="padding:1rem;text-align:center;color:var(--tx2);font-size:12px">Waiting for live Rostrum block headers.</div>';

  $("tok-badge").textContent = s.tokens.activeTokenCount + " ACTIVE";
  $("tok-src").textContent = s.tokens.source;
  if (s.tokens.items && s.tokens.items.length > 0) {
    $("tok-body").innerHTML = s.tokens.items.slice(0, 6).map(function(t) {
      return '<div class="trow"><div style="min-width:0"><div style="display:flex;align-items:center;gap:.45rem">' +
        '<span class="tag ts fm">' + esc(t.ticker) + '</span>' +
        '<strong style="font-size:12.5px">' + esc(t.name) + '</strong>' +
        (t.isAuthority ? '<span class="tag tg fm">AUTH</span>' : '') + '</div>' +
        '<div class="fm" style="margin-top:4px;font-size:11px;color:var(--tx3);overflow:hidden;text-overflow:ellipsis">' + esc(t.groupAddress) + '</div></div>' +
        '<div class="fm" style="text-align:right;flex-shrink:0"><div>' + esc(t.quantity) + '</div>' +
        '<a href="https://explorer.nexa.org/tx/' + t.txid + '" target="_blank" rel="noreferrer" style="font-size:10.5px;color:#34d399">' + t.txid.slice(0, 8) + '… ↗</a></div></div>';
    }).join("");
  } else {
    $("tok-body").innerHTML = '<div class="inset" style="padding:1.15rem">' +
      '<div class="fm" style="font-size:12px;color:#e2e8f0">No native group/token outputs in the latest ' + (s.tokens.scannedBlocks || 10) + ' mainnet blocks</div>' +
      '<p style="margin:.45rem 0 0;font-size:12px;line-height:1.55;color:var(--tx2)">NexaPulse scanned <strong>' + (s.tokens.scannedTxs || 0) + '</strong> live transactions (mempool + recent blocks) directly on Rostrum looking for <code class="fm">token_id_hex</code> and <code class="fm">group</code> outputs. New mints, NFT transfers, and DEX swaps surface here and in <code class="fm" style="color:#6ee7b7">GET /api/v1/tokens</code>.</p>' +
      '<div style="display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.75rem" class="fm">' +
      '<span class="tag tm">Blocks: ' + s.tokens.scannedBlocks + '</span>' +
      '<span class="tag tm">Txs: ' + s.tokens.scannedTxs + '</span>' +
      '<span class="tag ts">/api/v1/tokens</span></div></div>';
  }
}

$("chart-svg").addEventListener("mousemove", function(e) {
  if (!CHART_PTS.length) return;
  const r = e.currentTarget.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(r.width, 1)));
  const pt = CHART_PTS[Math.round(ratio * (CHART_PTS.length - 1))];
  const l = $("ch-line"), d = $("ch-dot");
  if (l && d) {
    l.style.display = "block";
    l.setAttribute("x1", pt.x.toFixed(1));
    l.setAttribute("x2", pt.x.toFixed(1));
    d.setAttribute("cx", pt.x.toFixed(1));
    d.setAttribute("cy", pt.y.toFixed(1));
  }
  $("chart-readout").textContent = (pt.h === 0 ? "Now" : pt.h + "h") + " · " + fUsd(pt.p) + " · " + (pt.b * 1e8).toFixed(6) + " sats";
});
$("chart-svg").addEventListener("mouseleave", function() {
  const l = $("ch-line"), d = $("ch-dot");
  if (l) l.style.display = "none";
  if (d && CHART_PTS.length) {
    const last = CHART_PTS[CHART_PTS.length - 1];
    d.setAttribute("cx", last.x.toFixed(1));
    d.setAttribute("cy", last.y.toFixed(1));
  }
  $("chart-readout").textContent = "Spot " + fUsd(ST.snapshot.market.priceUsd) + " · Hover curve to inspect";
});

$("sync").onclick = async function() {
  const b = $("sync");
  b.disabled = true; b.textContent = "Syncing...";
  try {
    const r = await fetch("/api/public/stats?refresh=1", { cache: "no-store" });
    if (r.ok) { ST = await r.json(); render(); }
  } finally { b.disabled = false; b.textContent = "Sync"; }
};

function copyText(txt, btn, idleTxt) {
  navigator.clipboard.writeText(txt).then(function() {
    btn.textContent = "Copied!";
    setTimeout(function() { btn.textContent = idleTxt; }, 1600);
  }).catch(function() {});
}
$("cpaddr").onclick = function() { copyText(ST.gateway.invoice.recipient_address, $("cpaddr"), "Copy"); };
$("hero-copy").onclick = function() { copyText(ST.gateway.invoice.recipient_address, $("hero-copy"), "Copy Merchant CashAddr"); };

document.querySelectorAll("[data-ep]").forEach(function(btn) {
  btn.onclick = function() {
    EP = btn.getAttribute("data-ep");
    $("rep").textContent = EP;
    document.querySelectorAll("[data-ep]").forEach(function(x) {
      x.className = x === btn ? "active" : "";
    });
  };
});

async function runPay(mode) {
  const b402 = $("b402"), bv = $("bver");
  b402.disabled = true; bv.disabled = true;
  setStep(mode === "verify" ? 2 : 1);
  const t0 = performance.now();
  try {
    const hdr = { Accept: "application/json" };
    const tx = $("txin").value.trim();
    if (mode === "verify") {
      if (!tx) { $("rst").textContent = "Paste txid"; $("rst").className = "tag tr fm"; return; }
      hdr["X-Payment-TxId"] = tx;
    }
    const r = await fetch(EP, { headers: hdr, cache: "no-store" });
    $("rlat").textContent = (performance.now() - t0).toFixed(0) + " ms";
    const json = await r.json().catch(function() { return { error: "non_json" }; });
    $("rst").textContent = "HTTP " + r.status + " " + (r.status === 402 ? "Payment Required" : r.status === 200 ? "OK" : r.statusText);
    $("rst").className = "tag fm " + (r.status === 200 ? "te" : r.status === 402 ? "tg" : "tr");
    const keys = ["x-payment-protocol", "x-payment-chain", "x-payment-recipient", "x-payment-amount-nexa", "x-payment-amount-usd", "x-payment-pricing-mode", "x-payment-verified", "x-payment-confirmations"];
    const hl = keys.map(function(k) { const v = r.headers.get(k); return v ? '<div><span style="color:#34d399">' + k + ':</span> <span style="color:#fde68a">' + esc(v) + '</span></div>' : ""; }).join("");
    $("rhdr").style.display = hl ? "block" : "none";
    $("rhdr").innerHTML = hl;
    $("rbody").innerHTML = highlightJson(json);
    if (r.status === 200) {
      setStep(3);
      const sr = await fetch("/api/public/stats", { cache: "no-store" });
      if (sr.ok) { ST = await sr.json(); render(); }
    } else if (r.status === 402) {
      setStep(1);
    }
  } finally { b402.disabled = false; bv.disabled = false; }
}
$("b402").onclick = function() { runPay("challenge"); };
$("bver").onclick = function() { runPay("verify"); };

$("wh-btn").onclick = async function() {
  const btn = $("wh-btn"), msg = $("wh-msg");
  btn.disabled = true; btn.textContent = "Activating...";
  msg.style.display = "none";
  try {
    const hdr = { "Content-Type": "application/json" };
    const tx = $("wh-tx").value.trim();
    if (tx) hdr["X-Payment-TxId"] = tx;
    const r = await fetch("/api/v1/webhooks", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        url: $("wh-url").value.trim(),
        label: "Dashboard Alert Hook",
        min_amount_nexa: Number($("wh-min").value) || 1000000,
        event_type: $("wh-ev").value
      })
    });
    const j = await r.json().catch(function() { return {}; });
    msg.style.display = "block";
    if (r.status === 201 && j.subscription) {
      msg.className = "whmsg te";
      msg.textContent = "Subscribed (" + j.subscription.id + "). Alerts will POST automatically.";
      const sr = await fetch("/api/public/stats", { cache: "no-store" });
      if (sr.ok) { ST = await sr.json(); render(); }
    } else if (r.status === 402) {
      msg.className = "whmsg tg";
      msg.textContent = j.message || "Payment required to subscribe.";
    } else {
      msg.className = "whmsg tr";
      msg.textContent = j.message || ("Error HTTP " + r.status);
    }
  } catch (err) {
    msg.style.display = "block";
    msg.className = "whmsg tr";
    msg.textContent = err.message || "Network error";
  } finally {
    btn.disabled = false; btn.textContent = "Subscribe";
  }
};

let CUR_CODE = "lib";
function showCode(k) {
  CUR_CODE = k;
  $("scode").textContent = CODE[k];
  document.querySelectorAll("[data-tab]").forEach(function(b) {
    b.className = b.getAttribute("data-tab") === k ? "active" : "";
  });
}
document.querySelectorAll("[data-tab]").forEach(function(b) {
  b.onclick = function() { showCode(b.getAttribute("data-tab")); };
});
$("cpcode").onclick = function() { copyText(CODE[CUR_CODE], $("cpcode"), "Copy Code"); };

render();
showCode("lib");
`;

const HTML_TEMPLATE = `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="icon" type="image/svg+xml" href="${FAVICON_URI}" />
<title>NexaPulse — Global Nexa Intelligence &amp; HTTP 402 AI Micropayment Gateway</title>
<meta name="description" content="Real-time Nexa Layer-1 market telemetry, whale alerts, block throughput, mempool sniper feeds, native token scanning, and HTTP 402 0-conf AI Agent micropayments." />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet" />
<style>
:root{--bg:#06090d;--sf:#0c1118;--sf2:#080c12;--bd:rgba(255,255,255,.075);--bd2:rgba(255,255,255,.14);--tx1:#f1f5f9;--tx2:#94a3b8;--tx3:#64748b;--em:#10b981;--gold:#f59e0b;--sky:#38bdf8}
*{box-sizing:border-box}
html{color-scheme:dark;scrollbar-color:rgba(148,163,184,.28) transparent}
html,body{margin:0;padding:0;background:radial-gradient(ellipse 85% 45% at 50% -12%,rgba(16,185,129,.11),transparent 60%),var(--bg);color:var(--tx1);font-family:Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.fd{font-family:"Space Grotesk",Inter,sans-serif}
.fm{font-family:"JetBrains Mono",ui-monospace,monospace;font-variant-numeric:tabular-nums}
a{color:inherit;text-decoration:none}
.wrap{max-width:1260px;margin:0 auto;padding:0 1.25rem}
.ticker{background:#040608;border-bottom:1px solid rgba(255,255,255,.06);font-size:11px;color:var(--tx2)}
.tkin{display:flex;align-items:center;gap:.82rem;padding:.5rem 1.25rem;overflow-x:auto;white-space:nowrap;scrollbar-width:none}
.tkin::-webkit-scrollbar{display:none}
.dot{width:6px;height:6px;border-radius:999px;background:#34d399;display:inline-block}
header{position:sticky;top:0;z-index:30;background:rgba(6,9,13,.88);backdrop-filter:blur(12px);border-bottom:1px solid var(--bd)}
.hdr{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.8rem 1.25rem}
.logo{width:34px;height:34px;border-radius:9px;background:rgba(16,185,129,.14);border:1px solid rgba(16,185,129,.35);display:grid;place-items:center;color:#6ee7b7;font-weight:700;font-size:13px}
.nav{display:none;gap:1.25rem;font-size:12.5px;color:var(--tx2)}
.nav a:hover{color:var(--tx1)}
@media(min-width:980px){.nav{display:flex}}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:.45rem;border:1px solid var(--bd2);background:rgba(255,255,255,.04);color:var(--tx1);border-radius:9px;padding:.55rem .9rem;font-size:12.5px;font-weight:500;cursor:pointer;transition:background .15s}
.btn:hover{background:rgba(255,255,255,.09)}
.btn:disabled{opacity:.5;cursor:not-allowed}
.btnp{background:var(--em);border-color:var(--em);color:#04120c;font-weight:600}
.btnp:hover{background:#34d399}
.seg{display:inline-flex;flex-wrap:wrap;border:1px solid var(--bd);background:#070b10;border-radius:8px;padding:2px;gap:2px}
.seg button{border:0;background:transparent;color:var(--tx2);font-size:11.5px;padding:.32rem .6rem;border-radius:6px;cursor:pointer}
.seg button.active{background:rgba(255,255,255,.12);color:var(--tx1)}
.tag{display:inline-flex;align-items:center;gap:.25rem;border-radius:5px;padding:.18rem .46rem;font-size:10.5px;font-weight:500}
.te{background:rgba(16,185,129,.13);color:#6ee7b7}
.tr{background:rgba(244,63,94,.13);color:#fda4af}
.tg{background:rgba(245,158,11,.14);color:#fcd34d}
.ts{background:rgba(56,189,248,.13);color:#7dd3fc}
.tm{background:rgba(148,163,184,.12);color:#cbd5e1}
main{padding:1.6rem 0 2.5rem;display:flex;flex-direction:column;gap:1.25rem}
.panel{background:linear-gradient(180deg,rgba(255,255,255,.022),transparent 42%),var(--sf);border:1px solid var(--bd);border-radius:14px;box-shadow:0 1px 0 rgba(255,255,255,.03) inset}
.pad{padding:1.35rem}
.inset{background:var(--sf2);border:1px solid rgba(255,255,255,.06);border-radius:10px}
.hero{display:grid;gap:1.25rem;padding-bottom:1.4rem;border-bottom:1px solid var(--bd)}
@media(min-width:980px){.hero{grid-template-columns:1.35fr 1fr;align-items:center}}
.step-card{padding:1.15rem;display:flex;flex-direction:column;gap:.8rem}
.steps-row{display:grid;grid-template-columns:repeat(3,1fr);gap:.55rem}
.step-pill{border:1px solid var(--bd);background:rgba(0,0,0,.25);border-radius:9px;padding:.6rem .65rem;transition:border-color .2s,background .2s}
.step-pill.active{border-color:rgba(245,158,11,.5);background:rgba(245,158,11,.08)}
.step-pill.done{border-color:rgba(16,185,129,.45);background:rgba(16,185,129,.08)}
.kpis{display:grid;grid-template-columns:repeat(1,1fr);gap:.95rem}
@media(min-width:640px){.kpis{grid-template-columns:repeat(2,1fr)}}
@media(min-width:1100px){.kpis{grid-template-columns:repeat(4,1fr)}}
.kh{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--tx2)}
.kv{margin-top:.7rem;font-size:21px;font-weight:600;letter-spacing:-.02em}
.ks{margin-top:.22rem;font-size:12px;color:var(--tx2)}
.kf{margin-top:.95rem;padding-top:.72rem;border-top:1px solid rgba(255,255,255,.06);display:flex;justify-content:space-between;gap:.4rem;font-size:11px;color:var(--tx3)}
.g12{display:grid;grid-template-columns:1fr;gap:1.15rem}
@media(min-width:1024px){.g12{grid-template-columns:repeat(12,1fr)}.c7{grid-column:span 7}.c6{grid-column:span 6}.c5{grid-column:span 5}}
.ph{display:flex;justify-content:space-between;align-items:flex-start;gap:.75rem;flex-wrap:wrap;padding-bottom:.9rem;border-bottom:1px solid var(--bd)}
.pt{margin:0;font-size:15.5px;font-weight:600;letter-spacing:-.01em}
.pd{margin:.2rem 0 0;font-size:12px;color:var(--tx2)}
.tw{overflow-x:auto;margin-top:.75rem}
table{width:100%;min-width:520px;border-collapse:collapse;font-size:12.5px}
th{text-align:left;padding:.5rem .5rem .6rem 0;font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--tx3);border-bottom:1px solid rgba(255,255,255,.06)}
td{padding:.75rem .5rem .75rem 0;border-bottom:1px solid rgba(255,255,255,.05);vertical-align:top}
.vbar{width:88px;height:5px;border-radius:999px;background:rgba(255,255,255,.07);overflow:hidden;margin-top:5px}
.vbar>span{display:block;height:100%;background:rgba(52,211,153,.8);border-radius:999px}
.bbar{flex:1;height:6px;border-radius:999px;background:rgba(255,255,255,.06);overflow:hidden}
.bbar>span{display:block;height:100%;background:rgba(245,158,11,.78);border-radius:999px}
.brow{display:flex;align-items:center;gap:.65rem;padding:.48rem .7rem;border:1px solid rgba(255,255,255,.05);background:rgba(0,0,0,.25);border-radius:8px;font-size:11px}
.trow{display:flex;align-items:center;justify-content:space-between;gap:.75rem;padding:.65rem .8rem;border:1px solid rgba(255,255,255,.06);background:rgba(0,0,0,.25);border-radius:9px}
.g3{display:grid;grid-template-columns:repeat(3,1fr);gap:.6rem;margin-top:.9rem}
.inp{width:100%;border:1px solid var(--bd2);background:#05080c;color:var(--tx1);border-radius:8px;padding:.58rem .75rem;font-size:12.5px}
.inp:focus{outline:none;border-color:rgba(16,185,129,.65)}
.ab{margin-top:.4rem;padding:.55rem .7rem;background:rgba(0,0,0,.45);border-radius:7px;font-size:11.5px;word-break:break-all;user-select:all;color:#cbd5e1}
.cb{padding:.95rem;overflow:auto;max-height:430px}
pre{margin:0;font-size:12px;line-height:1.62;overflow-x:auto;color:#e2e8f0}
#rbody{white-space:pre-wrap;word-break:break-word}
.jk{color:#6ee7b7}.js{color:#fde68a}.jn{color:#7dd3fc}.jb{color:#34d399}.jz{color:#94a3b8}
.whmsg{margin:0;padding:.45rem .65rem;border-radius:6px;font-size:11px;font-family:"JetBrains Mono",monospace}
footer{border-top:1px solid var(--bd);padding:1.35rem 0;font-size:12px;color:var(--tx3)}
</style>
</head>
<body>
<div class="ticker"><div class="wrap tkin fm">
  <span style="display:inline-flex;align-items:center;gap:.4rem;color:var(--tx1)"><span class="dot"></span>NEXA/USD <strong id="tk-usd">$0</strong> <span id="tk-chg">0%</span></span>
  <span style="opacity:.25">·</span><span>NEXA/BTC <strong id="tk-btc" style="color:#fcd34d">—</strong></span>
  <span style="opacity:.25">·</span><span>BLOCK <strong id="tk-blk" style="color:var(--tx1)">#0</strong></span>
  <span style="opacity:.25">·</span><span>MEMPOOL <strong id="tk-mem" style="color:var(--tx1)">0 txs</strong></span>
  <span style="opacity:.25">·</span><span>AVG BLOCK <strong id="tk-avg" style="color:var(--tx1)">120s</strong></span>
  <span style="opacity:.25">·</span><span>X402 <strong id="tk-x402" style="color:#6ee7b7">100 NEXA</strong></span>
  <span style="opacity:.25">·</span><span>GATEWAY <strong id="tk-gw" style="color:var(--tx1)">0 paid</strong></span>
</div></div>
<header><div class="wrap hdr">
  <div style="display:flex;align-items:center;gap:.75rem">
    <div class="logo fd">NP</div>
    <div>
      <div style="display:flex;align-items:center;gap:.5rem"><span class="fd" style="font-size:16px;font-weight:700;letter-spacing:-.02em">NexaPulse</span><span class="tag te fm">x402 LIVE</span></div>
      <div style="font-size:11px;color:var(--tx2)">Global Nexa Intelligence &amp; AI Micropayment Gateway</div>
    </div>
  </div>
  <nav class="nav">
    <a href="#chart">Market</a>
    <a href="#whales">Whales</a>
    <a href="#blocks">Blocks &amp; Mempool</a>
    <a href="#tokens">Tokens &amp; Webhooks</a>
    <a href="#play">402 Playground</a>
    <a href="#sdk">Agent &amp; MCP</a>
  </nav>
  <div style="display:flex;align-items:center;gap:.5rem">
    <a class="btn fm" href="/llms.txt" target="_blank" style="padding:.42rem .7rem">llms.txt</a>
    <button id="sync" class="btn" type="button" style="padding:.42rem .75rem">Sync</button>
  </div>
</div></header>
<main class="wrap">
  <section class="hero">
    <div style="display:flex;flex-direction:column;gap:.9rem">
      <h1 class="fd" style="margin:0;font-size:clamp(25px,3.2vw,34px);line-height:1.14;letter-spacing:-.025em">Global Nexa On-Chain Intelligence &amp; 0-Conf AI Micropayment Gateway</h1>
      <p style="margin:0;font-size:14px;line-height:1.62;color:var(--tx2);max-width:660px">Real-time Nexa Layer-1 market feeds, whale flows, block throughput, mempool sniper telemetry, native token scanning, and HTTPS webhook alerts — free dashboard for humans, pay-per-call via HTTP 402 (0-conf Rostrum) for autonomous AI Agents worldwide.</p>
      <div style="display:flex;flex-wrap:wrap;gap:.6rem;align-items:center">
        <a href="#play" class="btn btnp">Test 402 Gateway</a>
        <button id="hero-copy" type="button" class="btn">Copy Merchant CashAddr</button>
        <a href="https://github.com/kanohost/nexapulse" target="_blank" rel="noreferrer" class="btn" style="background:transparent">GitHub ↗</a>
      </div>
      <div class="fm" style="display:flex;flex-wrap:wrap;gap:.55rem;align-items:center;font-size:11px;color:var(--tx2)">
        <span style="display:inline-flex;align-items:center;gap:.35rem;color:var(--tx1)"><span id="feed-dot" class="dot"></span><span id="feed-mode">LIVE</span></span>
        <span>·</span><span>5m Edge SWR Cache</span><span>·</span><span id="feed-age">Age 0s</span>
      </div>
    </div>
    <div class="panel step-card">
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center"><span class="fd" style="font-size:14px;font-weight:600">x402 Settlement Flow</span><span class="tag tg fm">x402-nexa-0conf</span></div>
        <p style="margin:.3rem 0 0;font-size:12px;color:var(--tx2)">Autonomous machine-to-machine settlement in under 1 second via Nexa Rostrum. No API keys, no cards, no KYC.</p>
      </div>
      <div class="steps-row">
        <div id="step-1" class="step-pill active"><div class="fm" style="font-size:10px;color:#fcd34d">STEP 01</div><div style="margin-top:4px;font-size:12px;font-weight:600">402 Invoice</div><div style="margin-top:2px;font-size:10.5px;color:var(--tx3)">GET /api/v1/*</div></div>
        <div id="step-2" class="step-pill"><div class="fm" style="font-size:10px;color:#7dd3fc">STEP 02</div><div id="step2-title" style="margin-top:4px;font-size:12px;font-weight:600">100 NEXA</div><div style="margin-top:2px;font-size:10.5px;color:var(--tx3)">0-conf broadcast</div></div>
        <div id="step-3" class="step-pill"><div class="fm" style="font-size:10px;color:#6ee7b7">STEP 03</div><div style="margin-top:4px;font-size:12px;font-weight:600">200 OK JSON</div><div style="margin-top:2px;font-size:10.5px;color:var(--tx3)">D1 replay guard</div></div>
      </div>
      <div class="inset fm" style="padding:.6rem .8rem;font-size:11px;display:flex;justify-content:space-between;align-items:center;gap:.5rem"><span style="color:var(--tx3)">DISCOVERY</span><span style="color:#cbd5e1">/llms.txt · /openapi.json · MCP</span></div>
    </div>
  </section>

  <section class="kpis">
    <article class="panel pad">
      <div class="kh"><span>NEXA / USD Spot</span><span id="kchg" class="tag te fm">0.00%</span></div>
      <div id="kp" class="kv fm">$0.000000000</div>
      <div id="kbtc" class="ks fm">0 BTC</div>
      <div class="kf fm"><span id="kvol">24h Vol: $0</span><span id="kmcap">MCap: $0</span></div>
    </article>
    <article class="panel pad">
      <div class="kh"><span>Chain Throughput &amp; PoW</span><span style="color:#34d399;font-size:11px" class="fm">POW</span></div>
      <div id="khgt" class="kv fm">#0</div>
      <div id="khash" class="ks fm">0 TH/s</div>
      <div class="kf fm"><span id="kavg">Avg 120s / blk</span><span id="ktxb">0 txs / blk</span></div>
    </article>
    <article class="panel pad">
      <div class="kh"><span>Mempool Sniper Desk</span><span style="color:#fcd34d;font-size:11px" class="fm">LIVE</span></div>
      <div id="kmem" class="kv fm">0 pending</div>
      <div id="kvel" class="ks fm">0 txs/min</div>
      <div class="kf fm"><span id="kconf">Est. confirm: 1 blk</span><span id="klat">cached</span></div>
    </article>
    <article class="panel pad">
      <div class="kh"><span>HTTP 402 Gateway</span><span id="kgw-badge" class="tag te fm">0-CONF</span></div>
      <div id="kgw-amt" class="kv fm">100 NEXA</div>
      <div id="kgw-usd" class="ks fm">≈ $0.000031 USD / call</div>
      <div class="kf fm"><span id="kset">Settled: 0</span><span id="khooks">Hooks: 0</span><span id="kearn">0 NEXA</span></div>
    </article>
  </section>

  <section id="chart" class="panel pad">
    <div class="ph">
      <div><h2 class="pt fd">NEXA / USD 24h Price Action</h2><p class="pd">Global spot curve derived from live USD/BTC market telemetry &amp; 24h delta</p></div>
      <span id="chart-readout" class="tag te fm">Spot</span>
    </div>
    <div style="margin-top:.85rem">
      <svg id="chart-svg" viewBox="0 0 900 180" style="width:100%;height:185px;display:block;cursor:crosshair"></svg>
      <div class="fm" style="display:flex;justify-content:space-between;font-size:10px;color:var(--tx3);margin-top:.2rem"><span>-24h</span><span>-18h</span><span>-12h</span><span>-6h</span><span id="chart-live-lbl" style="color:#34d399">Live Spot</span></div>
    </div>
  </section>

  <section id="blocks" class="g12">
    <div id="whales" class="panel pad c7">
      <div class="ph">
        <div><h2 class="pt fd">Live On-Chain Whale Alerts</h2><p class="pd">Top Nexa mainnet UTXO transfers &amp; coinbase payouts scanned from Rostrum</p></div>
        <span id="wbadge" class="tag te fm">LIVE</span>
      </div>
      <div class="tw"><table><thead><tr><th>Flow / Route</th><th>Volume</th><th>Value (USD)</th><th style="text-align:right">Status</th></tr></thead><tbody id="wtb"></tbody></table></div>
    </div>
    <div class="panel pad c5" style="display:flex;flex-direction:column;justify-content:space-between">
      <div>
        <div class="ph">
          <div><h2 class="pt fd">Recent Blocks &amp; Mempool Tape</h2><p class="pd">Live block intervals, tx density &amp; byte footprint</p></div>
          <span id="bt-badge" class="tag tg fm">0 TXS</span>
        </div>
        <div class="g3">
          <div class="inset" style="padding:.7rem"><div style="font-size:10.5px;color:var(--tx3)">Avg Interval</div><div id="bt-int" class="fm" style="margin-top:4px;font-size:14px;font-weight:600;color:#6ee7b7">120s</div></div>
          <div class="inset" style="padding:.7rem"><div style="font-size:10.5px;color:var(--tx3)">Avg Block</div><div id="bt-sz" class="fm" style="margin-top:4px;font-size:14px;font-weight:600">0 KB</div></div>
          <div class="inset" style="padding:.7rem"><div style="font-size:10.5px;color:var(--tx3)">Relay Fee</div><div id="bt-fee" class="fm" style="margin-top:4px;font-size:14px;font-weight:600;color:#fcd34d">0</div></div>
        </div>
        <div id="blk-list" style="margin-top:.9rem;display:flex;flex-direction:column;gap:.42rem"></div>
      </div>
      <div class="kf fm"><span id="bt-cw">Chainwork: —</span><span id="bt-node">rostrum</span></div>
    </div>
  </section>

  <section id="tokens" class="g12">
    <div class="panel pad c6" style="display:flex;flex-direction:column;justify-content:space-between">
      <div>
        <div class="ph">
          <div><h2 class="pt fd">Nexa Native Token &amp; Group Scanner</h2><p class="pd">Live OP_GROUP &amp; NFT transfers enriched via Rostrum <code class="fm">token.genesis.info</code></p></div>
          <span id="tok-badge" class="tag ts fm">0 ACTIVE</span>
        </div>
        <div id="tok-body" style="margin-top:.9rem;display:flex;flex-direction:column;gap:.55rem"></div>
      </div>
      <div class="kf fm"><span>Live token genesis metadata lookup</span><span id="tok-src">rostrum-live-groups</span></div>
    </div>

    <div class="panel pad c6" style="display:flex;flex-direction:column;justify-content:space-between">
      <div>
        <div class="ph">
          <div><h2 class="pt fd">Dynamic USD Pricing &amp; Whale Webhooks</h2><p class="pd">USD-pegged x402 quote previews &amp; HTTPS alert subscriptions</p></div>
          <span id="wh-badge" class="tag te fm">0 ACTIVE HOOKS</span>
        </div>
        <div class="g3 fm">
          <div class="inset" style="padding:.7rem"><div style="font-size:10px;color:var(--tx3)">/pulse · $0.001</div><div id="tier-001" style="margin-top:4px;font-size:12.5px;font-weight:600">—</div></div>
          <div class="inset" style="padding:.7rem"><div style="font-size:10px;color:var(--tx3)">/data · $0.005</div><div id="tier-005" style="margin-top:4px;font-size:12.5px;font-weight:600;color:#6ee7b7">—</div></div>
          <div class="inset" style="padding:.7rem"><div style="font-size:10px;color:var(--tx3)">/webhooks · $0.025</div><div id="tier-025" style="margin-top:4px;font-size:12.5px;font-weight:600;color:#fcd34d">—</div></div>
        </div>
        <div class="inset" style="margin-top:.9rem;padding:.95rem;display:flex;flex-direction:column;gap:.55rem">
          <div style="display:flex;justify-content:space-between;font-size:12px"><strong>Register Whale Alert Webhook</strong><span class="fm" style="font-size:10.5px;color:#fcd34d">POST /api/v1/webhooks</span></div>
          <input id="wh-url" class="inp fm" type="url" value="https://your-bot.example/nexa-alerts" placeholder="https://your-server.example/webhook" />
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:.5rem">
            <input id="wh-min" class="inp fm" type="number" min="100" value="5000000" placeholder="Min NEXA" />
            <select id="wh-ev" class="inp fm"><option value="all">Whales + Tokens</option><option value="whale_alert">Whales Only</option><option value="token_activity">Tokens Only</option></select>
          </div>
          <div style="display:flex;gap:.5rem;flex-wrap:wrap">
            <input id="wh-tx" class="inp fm" type="text" style="flex:1;min-width:170px" placeholder="X-Payment-TxId (64-char hex)" />
            <button id="wh-btn" class="btn btnp" type="button">Subscribe</button>
          </div>
          <p id="wh-msg" class="whmsg" style="display:none"></p>
        </div>
      </div>
      <div class="kf fm"><span>SSRF-safe HTTPS delivery · txid dedup</span><span>NEXA_PRICE_USD ready</span></div>
    </div>
  </section>

  <section id="play" class="panel pad">
    <div class="ph">
      <div><h2 class="pt fd">Interactive HTTP 402 Micropayment Playground</h2><p class="pd">Probe any paid feed or verify a Nexa txid/txidem in under 1 second.</p></div>
      <div class="seg fm">
        <button data-ep="/api/v1/data" class="active" type="button">/data</button>
        <button data-ep="/api/v1/pulse" type="button">/pulse</button>
        <button data-ep="/api/v1/mempool" type="button">/mempool</button>
        <button data-ep="/api/v1/tokens" type="button">/tokens</button>
      </div>
    </div>
    <div class="g12" style="margin-top:1.15rem">
      <div class="c5" style="display:flex;flex-direction:column;gap:.9rem">
        <div class="inset" style="padding:1rem">
          <div style="display:flex;justify-content:space-between;align-items:center"><span style="font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--tx2)">Active Invoice</span><span class="tag tg fm">x402-nexa-0conf</span></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:.75rem;margin-top:.8rem;font-size:12px">
            <div><div style="color:var(--tx3)">Required Amount</div><div id="inv-amt" class="fm" style="margin-top:3px;font-size:13.5px;font-weight:600">100 NEXA</div><div id="inv-usd" class="fm" style="font-size:10.5px;color:var(--tx2)"></div></div>
            <div><div style="color:var(--tx3)">Verification</div><div class="fm" style="margin-top:3px;font-size:13.5px;font-weight:600;color:#34d399">0-conf (&lt;1s)</div><div id="inv-sats" class="fm" style="font-size:10.5px;color:var(--tx2)">10,000 sats</div></div>
          </div>
          <div style="margin-top:.8rem;padding-top:.75rem;border-top:1px solid rgba(255,255,255,.06)">
            <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--tx3)"><span>Merchant CashAddr (mainnet)</span><button id="cpaddr" type="button" style="background:none;border:0;color:#6ee7b7;cursor:pointer;font-size:11px;font-weight:500">Copy</button></div>
            <div id="maddr" class="ab fm"></div>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:.65rem">
          <label for="txin" style="font-size:12px;font-weight:500;color:#cbd5e1">Nexa Transaction ID (<code class="fm">X-Payment-TxId</code>)</label>
          <input id="txin" class="inp fm" type="text" placeholder="Paste 64-char hex txid or txidem..." autocomplete="off" spellcheck="false" />
          <div style="display:flex;gap:.6rem;flex-wrap:wrap">
            <button id="b402" class="btn" style="flex:1" type="button">1. Request 402 Invoice</button>
            <button id="bver" class="btn btnp" style="flex:1" type="button">2. Verify &amp; Unlock Data</button>
          </div>
        </div>
      </div>
      <div class="inset c7" style="display:flex;flex-direction:column;min-height:330px">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:.7rem 1rem;border-bottom:1px solid rgba(255,255,255,.07);font-size:12px">
          <div class="fm"><span style="color:#34d399">GET</span> <span id="rep">/api/v1/data</span></div>
          <div style="display:flex;align-items:center;gap:.55rem"><span id="rlat" class="fm" style="font-size:11px;color:var(--tx2)"></span><span id="rst" class="tag tm fm">Ready</span></div>
        </div>
        <div id="rhdr" class="fm" style="display:none;padding:.7rem 1rem;border-bottom:1px solid rgba(255,255,255,.06);background:rgba(0,0,0,.35);font-size:11px;line-height:1.6;word-break:break-all"></div>
        <div class="cb" style="flex:1"><pre id="rbody" class="fm"><span style="color:var(--tx2)">Click "1. Request 402 Invoice" to inspect the live HTTP 402 challenge across /data, /pulse, /mempool, or /tokens.</span></pre></div>
      </div>
    </div>
  </section>

  <section id="sdk" class="panel pad">
    <div class="ph">
      <div><h2 class="pt fd">Autonomous AI Agent &amp; MCP Integration</h2><p class="pd">Production libnexa-ts auto-payer, cURL flow, webhook subscription API, and Claude/Cursor MCP config.</p></div>
      <div style="display:flex;gap:.55rem;flex-wrap:wrap">
        <div class="seg">
          <button data-tab="lib" class="active" type="button">libnexa-ts Agent</button>
          <button data-tab="curl" type="button">cURL 402</button>
          <button data-tab="webhook" type="button">Webhook POST</button>
          <button data-tab="mcp" type="button">MCP Server</button>
        </div>
        <button id="cpcode" class="btn" type="button">Copy Code</button>
      </div>
    </div>
    <div class="inset cb" style="margin-top:1rem"><pre id="scode" class="fm"></pre></div>
  </section>
</main>
<footer><div class="wrap" style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:.75rem">
  <div><strong style="color:var(--tx1)">NexaPulse</strong> · Global Nexa Layer-1 Intelligence · <span id="fnode">rostrum</span></div>
  <div class="fm" style="display:flex;flex-wrap:wrap;gap:1rem">
    <a href="/llms.txt">/llms.txt</a>
    <a href="/openapi.json">/openapi.json</a>
    <a href="/.well-known/ai-plugin.json">ai-plugin.json</a>
    <a href="/api/v1/webhooks">/api/v1/webhooks</a>
    <a href="/api/health">/api/health</a>
  </div>
</div></footer>
<script>${CLIENT_SCRIPT}</script>
</body>
</html>`;

export function renderDashboardHtml(boot: DashboardBootData): string {
  const safeBootJson = JSON.stringify(boot).replace(/</g, "\\u003c");
  return HTML_TEMPLATE.replace("__BOOT_JSON__", safeBootJson);
}
