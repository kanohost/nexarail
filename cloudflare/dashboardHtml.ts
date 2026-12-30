import type { NexaPulseSnapshot, PaymentInvoice } from "../lib/types";

export interface DashboardBootData {
  snapshot: NexaPulseSnapshot;
  gateway: {
    invoice: PaymentInvoice;
    settledPayments: number;
    totalNexaEarned: number;
  };
}

export function renderDashboardHtml(boot: DashboardBootData): string {
  const safeBootJson = JSON.stringify(boot).replace(/</g, "\\u003c");
  const inv = boot.gateway.invoice;

  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>NexaPulse — Nexa Market Telemetry &amp; HTTP 402 AI Micropayment Gateway</title>
  <meta name="description" content="Hybrid dApp and HTTP 402 AI Agent Micropayment API on the Nexa Blockchain. Live NEXA stats, whale alerts, and USD/NGN P2P FX benchmarks with instant 0-conf Rostrum settlement." />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg-canvas: #070a0d;
      --bg-surface: #0d1218;
      --bg-code: #090d12;
      --border-subtle: rgba(255, 255, 255, 0.08);
      --border-strong: rgba(255, 255, 255, 0.14);
      --text-primary: #f1f5f9;
      --text-secondary: #94a3b8;
      --text-muted: #64748b;
      --emerald: #10b981;
      --emerald-soft: rgba(16, 185, 129, 0.13);
      --gold: #eab308;
      --gold-soft: rgba(234, 179, 8, 0.13);
      --rose: #f43f5e;
      --rose-soft: rgba(244, 63, 94, 0.13);
      --sky: #38bdf8;
      --sky-soft: rgba(56, 189, 248, 0.13);
    }
    * { box-sizing: border-box; }
    html { color-scheme: dark; scroll-behavior: smooth; }
    body {
      margin: 0;
      min-height: 100vh;
      background-color: var(--bg-canvas);
      background-image: radial-gradient(ellipse 80% 45% at 50% -12%, rgba(16, 185, 129, 0.08), transparent 65%);
      color: var(--text-primary);
      font-family: "Inter", ui-sans-serif, system-ui, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .font-display { font-family: "Space Grotesk", ui-sans-serif, system-ui, sans-serif; }
    .font-mono { font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace; font-variant-numeric: tabular-nums; }
    a { color: inherit; text-decoration: none; }
    .container { max-width: 80rem; margin: 0 auto; padding: 0 1rem; }
    @media (min-width: 640px) { .container { padding: 0 1.5rem; } }
    @media (min-width: 1024px) { .container { padding: 0 2rem; } }
    .surface-panel {
      background: linear-gradient(180deg, rgba(255,255,255,0.024) 0%, rgba(255,255,255,0.008) 100%), var(--bg-surface);
      border: 1px solid var(--border-subtle);
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.04);
      border-radius: 12px;
    }
    .surface-inset {
      background: var(--bg-code);
      border: 1px solid var(--border-subtle);
      border-radius: 8px;
    }
    header {
      position: sticky; top: 0; z-index: 30;
      border-bottom: 1px solid rgba(255,255,255,0.07);
      background: rgba(7, 10, 13, 0.86);
      backdrop-filter: blur(12px);
    }
    .header-inner { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 0.875rem 0; }
    .brand { display: flex; align-items: center; gap: 0.75rem; }
    .brand-icon {
      width: 34px; height: 34px; border-radius: 8px;
      background: var(--emerald-soft); border: 1px solid rgba(16,185,129,0.3);
      display: grid; place-items: center; color: #34d399; font-weight: 700;
    }
    .tag { display: inline-flex; align-items: center; gap: 0.35rem; padding: 0.15rem 0.45rem; border-radius: 5px; font-size: 11px; font-weight: 500; }
    .tag-muted { background: rgba(255,255,255,0.06); color: #cbd5e1; }
    .tag-emerald { background: var(--emerald-soft); color: #6ee7b7; }
    .tag-gold { background: var(--gold-soft); color: #fde047; }
    .tag-rose { background: var(--rose-soft); color: #fda4af; }
    .tag-sky { background: var(--sky-soft); color: #7dd3fc; }
    nav.top-nav { display: none; gap: 1.25rem; font-size: 12px; color: var(--text-secondary); }
    @media (min-width: 768px) { nav.top-nav { display: flex; } }
    nav.top-nav a:hover { color: var(--text-primary); }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem;
      border-radius: 8px; font-size: 12px; font-weight: 500; cursor: pointer;
      padding: 0.5rem 0.85rem; border: 1px solid rgba(255,255,255,0.1);
      background: rgba(255,255,255,0.04); color: #e2e8f0; transition: background 0.15s, border-color 0.15s;
    }
    .btn:hover { background: rgba(255,255,255,0.09); }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-primary {
      background: #10b981; color: #022c22; border-color: #10b981; font-weight: 600;
    }
    .btn-primary:hover { background: #34d399; }
    main { padding: 1.75rem 0 3rem; display: flex; flex-direction: column; gap: 1.5rem; }
    .hero { display: flex; flex-direction: column; gap: 1rem; padding-bottom: 1.5rem; border-bottom: 1px solid rgba(255,255,255,0.07); }
    @media (min-width: 1024px) { .hero { flex-direction: row; align-items: flex-end; justify-content: space-between; } }
    h1 { margin: 0; font-size: clamp(1.45rem, 2.5vw, 1.9rem); letter-spacing: -0.025em; font-weight: 600; }
    .subtitle { margin: 0.5rem 0 0; font-size: 0.875rem; color: var(--text-secondary); line-height: 1.6; max-width: 42rem; }
    .kpi-grid { display: grid; gap: 1rem; grid-template-columns: 1fr; }
    @media (min-width: 640px) { .kpi-grid { grid-template-columns: repeat(2, 1fr); } }
    @media (min-width: 1200px) { .kpi-grid { grid-template-columns: repeat(4, 1fr); } }
    .kpi-card { padding: 1.25rem; }
    .kpi-top { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: var(--text-secondary); }
    .kpi-value { margin-top: 0.75rem; font-size: 1.25rem; font-weight: 600; letter-spacing: -0.02em; }
    .kpi-sub { margin-top: 0.25rem; font-size: 12px; color: var(--text-secondary); }
    .kpi-foot { margin-top: 1rem; padding-top: 0.75rem; border-top: 1px solid rgba(255,255,255,0.06); display: flex; justify-content: space-between; font-size: 11px; color: var(--text-muted); }
    .split-12 { display: grid; gap: 1.5rem; grid-template-columns: 1fr; }
    @media (min-width: 1024px) {
      .split-12 { grid-template-columns: repeat(12, 1fr); }
      .col-7 { grid-column: span 7; }
      .col-5 { grid-column: span 5; }
    }
    .panel-pad { padding: 1.5rem; }
    .panel-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; padding-bottom: 1rem; border-bottom: 1px solid rgba(255,255,255,0.07); }
    .panel-title { margin: 0; font-size: 1rem; font-weight: 600; letter-spacing: -0.015em; }
    .panel-desc { margin: 0.2rem 0 0; font-size: 12px; color: var(--text-secondary); }
    .table-wrap { overflow-x: auto; margin-top: 1rem; }
    table { width: 100%; min-width: 520px; border-collapse: collapse; font-size: 12px; text-align: left; }
    th { padding-bottom: 0.65rem; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); border-bottom: 1px solid rgba(255,255,255,0.07); font-weight: 500; }
    td { padding: 0.85rem 0.6rem 0.85rem 0; border-bottom: 1px solid rgba(255,255,255,0.05); vertical-align: top; }
    tr:hover td { background: rgba(255,255,255,0.015); }
    .fx-grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.65rem; margin-top: 1rem; }
    .fx-box { padding: 0.75rem; }
    .input {
      width: 100%; border-radius: 8px; border: 1px solid rgba(255,255,255,0.12);
      background: #070a0d; color: var(--text-primary); padding: 0.6rem 0.8rem;
      font-size: 12px; outline: none;
    }
    .input:focus { border-color: rgba(16,185,129,0.65); }
    .seg { display: inline-flex; padding: 2px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); background: #090d12; }
    .seg button { border: 0; background: transparent; color: var(--text-secondary); padding: 0.3rem 0.65rem; border-radius: 6px; font-size: 11px; cursor: pointer; }
    .seg button.active { background: rgba(255,255,255,0.12); color: #f8fafc; }
    pre { margin: 0; font-size: 12px; line-height: 1.6; overflow-x: auto; color: #e2e8f0; }
    .code-box { padding: 1rem; max-height: 410px; overflow: auto; }
    .addr-box { margin-top: 0.4rem; padding: 0.55rem 0.7rem; border-radius: 6px; background: rgba(0,0,0,0.45); word-break: break-all; font-size: 11.5px; color: #e2e8f0; user-select: all; }
    footer { border-top: 1px solid rgba(255,255,255,0.07); padding: 1.5rem 0; font-size: 12px; color: var(--text-muted); }
    .footer-inner { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem; }
  </style>
</head>
<body>
  <header>
    <div class="container header-inner">
      <div class="brand">
        <div class="brand-icon font-display">NP</div>
        <div>
          <div style="display:flex;align-items:center;gap:0.5rem;">
            <span class="font-display" style="font-size:15px;font-weight:600;">NexaPulse</span>
            <span class="tag tag-muted font-mono">x402 GATEWAY</span>
          </div>
          <div style="font-size:11px;color:var(--text-secondary);">Nexa Layer-1 Telemetry &amp; AI Micropayment API</div>
        </div>
      </div>

      <nav class="top-nav">
        <a href="#whale-alerts">Whale Alerts</a>
        <a href="#p2p-fx-desk">USD/NGN P2P</a>
        <a href="#micropayment-playground">402 Playground</a>
        <a href="#agent-integration">Agent SDK</a>
      </nav>

      <div style="display:flex;align-items:center;gap:0.5rem;">
        <a class="btn font-mono" href="/llms.txt" target="_blank">llms.txt</a>
        <a class="btn font-mono" href="/openapi.json" target="_blank">openapi.json</a>
        <button id="refresh-cache-btn" class="btn" type="button">Sync</button>
      </div>
    </div>
  </header>

  <main class="container">
    <section class="hero">
      <div>
        <h1 class="font-display">Nexa Market Telemetry &amp; 0-Conf AI Micropayment Gateway</h1>
        <p class="subtitle">
          Free human market dashboard for NEXA spot pricing, whale alerts, and Nigerian USD/NGN P2P benchmarks — backed by a 5-minute edge cache and an HTTP 402 NEXA API for autonomous AI Agents.
        </p>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:0.6rem;font-size:12px;">
        <div class="surface-inset font-mono" style="padding:0.45rem 0.75rem;display:flex;align-items:center;gap:0.45rem;">
          <span id="feed-dot" style="width:8px;height:8px;border-radius:999px;background:#10b981;display:inline-block;"></span>
          <span style="color:var(--text-secondary);">Feed:</span>
          <span id="feed-mode" style="text-transform:uppercase;">LIVE</span>
        </div>
        <div id="cache-meta" class="surface-inset font-mono" style="padding:0.45rem 0.75rem;color:#cbd5e1;">
          TTL 5m · Age 0s
        </div>
      </div>
    </section>

    <!-- KPI Grid -->
    <section class="kpi-grid">
      <article class="surface-panel kpi-card">
        <div class="kpi-top">
          <span>NEXA / USD Spot</span>
          <span id="kpi-change" class="tag tag-emerald font-mono">+0.00%</span>
        </div>
        <div id="kpi-price-usd" class="kpi-value font-mono">$0.000000000</div>
        <div id="kpi-price-ngn" class="kpi-sub font-mono">₦0.000000 / NEXA</div>
        <div class="kpi-foot font-mono">
          <span id="kpi-vol">24h Vol: $0</span>
          <span id="kpi-mcap">MCap: $0</span>
        </div>
      </article>

      <article class="surface-panel kpi-card">
        <div class="kpi-top">
          <span>USD / NGN P2P Mid</span>
          <span class="tag tag-gold font-mono">NGN</span>
        </div>
        <div id="kpi-p2p-mid" class="kpi-value font-mono">₦0.00</div>
        <div id="kpi-p2p-official" class="kpi-sub font-mono">Official: ₦0.00</div>
        <div class="kpi-foot font-mono">
          <span id="kpi-p2p-buy">Buy ₦0</span>
          <span id="kpi-p2p-sell">Sell ₦0</span>
          <span id="kpi-p2p-spread">Spread 0%</span>
        </div>
      </article>

      <article class="surface-panel kpi-card">
        <div class="kpi-top">
          <span>Nexa Chain &amp; Mempool</span>
          <span class="tag tag-emerald font-mono">ROSTRUM</span>
        </div>
        <div id="kpi-height" class="kpi-value font-mono">#0</div>
        <div id="kpi-mempool" class="kpi-sub font-mono">0 mempool txs · 0 TH/s</div>
        <div class="kpi-foot font-mono">
          <span id="kpi-net-src">rostrum</span>
          <span id="kpi-net-lat">0ms</span>
        </div>
      </article>

      <article class="surface-panel kpi-card">
        <div class="kpi-top">
          <span>HTTP 402 API Gateway</span>
          <span class="tag tag-emerald font-mono">0-CONF</span>
        </div>
        <div class="kpi-value font-mono">${inv.amount_nexa} NEXA <span style="font-size:12px;color:var(--text-secondary);font-weight:400;">/ call</span></div>
        <div id="kpi-call-ngn" class="kpi-sub font-mono">≈ ₦0.0000 per API call</div>
        <div class="kpi-foot font-mono">
          <span id="kpi-settled">Settled: 0 calls</span>
          <span id="kpi-earned">Earned: 0 NEXA</span>
        </div>
      </article>
    </section>

    <!-- Whale Alerts + USD/NGN FX Desk -->
    <section class="split-12">
      <div id="whale-alerts" class="surface-panel panel-pad col-7">
        <div class="panel-head">
          <div>
            <h2 class="panel-title font-display">Nexa Whale Transaction Alerts</h2>
            <p class="panel-desc">Large UTXO movements &amp; mining payouts tracked across Rostrum</p>
          </div>
          <span class="font-mono" style="font-size:11px;color:var(--text-muted);">&gt;10B NEXA threshold</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Flow / Route</th>
                <th>Volume</th>
                <th>Value (USD / NGN)</th>
                <th style="text-align:right;">Status</th>
              </tr>
            </thead>
            <tbody id="whale-tbody"></tbody>
          </table>
        </div>
      </div>

      <div id="p2p-fx-desk" class="surface-panel panel-pad col-5" style="display:flex;flex-direction:column;justify-content:space-between;">
        <div>
          <div class="panel-head">
            <div>
              <h2 class="panel-title font-display">USD / NGN P2P FX Desk</h2>
              <p class="panel-desc">Nigerian Naira P2P spread &amp; live NEXA quote</p>
            </div>
            <span class="tag tag-gold font-mono">NGN BENCHMARK</span>
          </div>

          <div class="fx-grid-3">
            <div class="surface-inset fx-box">
              <div style="font-size:11px;color:var(--text-muted);">P2P Buy</div>
              <div id="fx-buy" class="font-mono" style="margin-top:4px;font-size:13px;font-weight:600;color:#6ee7b7;">₦0</div>
            </div>
            <div class="surface-inset fx-box">
              <div style="font-size:11px;color:var(--text-muted);">P2P Sell</div>
              <div id="fx-sell" class="font-mono" style="margin-top:4px;font-size:13px;font-weight:600;color:#fde047;">₦0</div>
            </div>
            <div class="surface-inset fx-box">
              <div style="font-size:11px;color:var(--text-muted);">Official</div>
              <div id="fx-official" class="font-mono" style="margin-top:4px;font-size:13px;font-weight:600;">₦0</div>
            </div>
          </div>

          <div class="surface-inset" style="margin-top:1rem;padding:1rem;">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.6rem;">
              <label for="fx-converter-input" style="font-size:12px;font-weight:500;color:#cbd5e1;">Instant Naira / Dollar / NEXA Quote</label>
              <div class="seg font-mono">
                <button type="button" id="fx-curr-usd" class="active">USD</button>
                <button type="button" id="fx-curr-ngn">NGN</button>
              </div>
            </div>
            <input id="fx-converter-input" class="input font-mono" type="number" min="0" step="any" value="100" />
            <div class="font-mono" style="margin-top:0.85rem;padding-top:0.75rem;border-top:1px solid rgba(255,255,255,0.06);display:flex;flex-direction:column;gap:0.45rem;font-size:12px;">
              <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">USD Equivalent</span><span id="conv-usd">$0.00</span></div>
              <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">NGN P2P Equivalent</span><span id="conv-ngn" style="color:#fde047;">₦0.00</span></div>
              <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">NEXA Purchasing Power</span><span id="conv-nexa" style="color:#6ee7b7;font-weight:600;">0 NEXA</span></div>
            </div>
          </div>
        </div>

        <div class="kpi-foot font-mono" style="margin-top:1rem;">
          <span id="fx-1000-ngn">₦1,000 ≈ 0 NEXA</span>
          <span id="fx-src">live</span>
        </div>
      </div>
    </section>

    <!-- HTTP 402 Micropayment Playground -->
    <section id="micropayment-playground" class="surface-panel panel-pad">
      <div class="panel-head">
        <div>
          <h2 class="panel-title font-display">Test AI Micropayment Gateway (HTTP 402)</h2>
          <p class="panel-desc">Inspect the live 402 invoice or submit a Nexa <code class="font-mono">txid</code> for instant Rostrum 0-conf verification.</p>
        </div>
        <div style="display:flex;align-items:center;gap:0.5rem;">
          <span style="font-size:12px;color:var(--text-secondary);">Endpoint:</span>
          <div class="seg font-mono">
            <button type="button" id="ep-data" class="active">/api/v1/data</button>
            <button type="button" id="ep-pulse">/api/v1/pulse</button>
          </div>
        </div>
      </div>

      <div class="split-12" style="margin-top:1.25rem;">
        <div class="col-5" style="display:flex;flex-direction:column;gap:1rem;">
          <div class="surface-inset" style="padding:1rem;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-secondary);">Active Invoice Terms</span>
              <span class="tag tag-gold font-mono">${inv.payment_protocol}</span>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;margin-top:0.85rem;font-size:12px;">
              <div>
                <div style="color:var(--text-muted);">Required Amount</div>
                <div class="font-mono" style="margin-top:3px;font-weight:600;">${inv.amount_nexa} NEXA <span style="font-size:11px;color:var(--text-secondary);font-weight:400;">(${inv.amount_satoshis.toLocaleString()} sats)</span></div>
              </div>
              <div>
                <div style="color:var(--text-muted);">Settlement Speed</div>
                <div class="font-mono" style="margin-top:3px;font-weight:600;color:#34d399;">0-conf (&lt;1s)</div>
              </div>
            </div>
            <div style="margin-top:0.85rem;padding-top:0.75rem;border-top:1px solid rgba(255,255,255,0.06);">
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--text-muted);">
                <span>Merchant CashAddr (${inv.network})</span>
                <button id="copy-addr-btn" type="button" style="background:none;border:0;color:#cbd5e1;cursor:pointer;font-size:11px;">Copy Address</button>
              </div>
              <div id="merchant-addr" class="addr-box font-mono">${inv.recipient_address}</div>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:0.65rem;">
            <label for="txid-input" style="font-size:12px;color:#cbd5e1;">Nexa Transaction ID (<code class="font-mono">X-Payment-TxId</code>)</label>
            <input id="txid-input" class="input font-mono" type="text" placeholder="Paste 64-char hex txid or txidem..." autocomplete="off" spellcheck="false" />
            <div style="display:flex;gap:0.6rem;flex-wrap:wrap;">
              <button id="btn-402" type="button" class="btn" style="flex:1;">1. Request 402 Invoice</button>
              <button id="btn-verify" type="button" class="btn btn-primary" style="flex:1;">2. Verify &amp; Fetch Data</button>
            </div>
          </div>
        </div>

        <div class="surface-inset col-7" style="display:flex;flex-direction:column;min-height:310px;">
          <div style="display:flex;justify-content:space-between;align-items:center;padding:0.65rem 1rem;border-bottom:1px solid rgba(255,255,255,0.07);font-size:12px;">
            <div class="font-mono"><span style="color:var(--text-muted);">GET</span> <span id="resp-ep">/api/v1/data</span></div>
            <div style="display:flex;align-items:center;gap:0.6rem;">
              <span id="resp-lat" class="font-mono" style="font-size:11px;color:var(--text-secondary);"></span>
              <span id="resp-status" class="tag tag-muted font-mono">Awaiting Request</span>
            </div>
          </div>
          <div id="resp-headers" class="font-mono" style="display:none;padding:0.65rem 1rem;border-bottom:1px solid rgba(255,255,255,0.06);background:rgba(0,0,0,0.3);font-size:11px;line-height:1.55;"></div>
          <div class="code-box" style="flex:1;">
            <pre id="resp-body" class="font-mono">Click "1. Request 402 Invoice" to inspect the live HTTP 402 handshake,
or send ${inv.amount_nexa} NEXA to the merchant address and submit the txid above.</pre>
          </div>
        </div>
      </div>
    </section>

    <!-- Agent Integration Snippets -->
    <section id="agent-integration" class="surface-panel panel-pad">
      <div class="panel-head">
        <div>
          <h2 class="panel-title font-display">Connect an Autonomous AI Agent</h2>
          <p class="panel-desc">Drop-in <code class="font-mono">libnexa-ts</code> and HTTP 402 client examples for automated settlement.</p>
        </div>
        <div style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">
          <div class="seg">
            <button type="button" id="tab-libnexa" class="active">AI Agent (libnexa-ts)</button>
            <button type="button" id="tab-curl">cURL (HTTP 402)</button>
            <button type="button" id="tab-discovery">Agent Discovery</button>
          </div>
          <button type="button" id="copy-code-btn" class="btn">Copy Code</button>
        </div>
      </div>
      <div class="surface-inset code-box" style="margin-top:1rem;">
        <pre id="snippet-code" class="font-mono"></pre>
      </div>
    </section>
  </main>

  <footer>
    <div class="container footer-inner">
      <div><strong style="color:#cbd5e1;">NexaPulse</strong> · Rostrum 0-Conf · Edge Test Deployment on <span class="font-mono">nexapulse.kanohost.com</span></div>
      <div class="font-mono" style="display:flex;gap:1rem;">
        <a href="/llms.txt">/llms.txt</a>
        <a href="/openapi.json">/openapi.json</a>
        <a href="/.well-known/ai-plugin.json">ai-plugin.json</a>
        <a href="/api/health">/api/health</a>
      </div>
    </div>
  </footer>

  <script>
    const BOOT = ${safeBootJson};
    let state = BOOT;
    let activeEndpoint = "/api/v1/data";
    let fxCurrency = "USD";
    let activeSnippet = "libnexa";

    const SNIPPETS = {
      libnexa: \`import { PrivateKey, TransactionBuilder, UnitUtils } from "libnexa-ts";
import WebSocket from "ws";

const GATEWAY_URL = "https://nexapulse.kanohost.com/api/v1/data";
const ROSTRUM_WSS = "wss://electrum.nexa.org:20004";

async function broadcastRawTx(rawHex: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(ROSTRUM_WSS);
    ws.on("open", () => {
      ws.send(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "blockchain.transaction.broadcast",
        params: [rawHex],
      }));
    });
    ws.on("message", (msg) => {
      const parsed = JSON.parse(msg.toString());
      ws.close();
      if (parsed.error) reject(new Error(parsed.error.message));
      else resolve(parsed.result as string);
    });
    ws.on("error", reject);
  });
}

export async function fetchPaidNexaPulse(agentWif: string, utxo: {
  outpoint: string; satoshis: number; address: string;
}) {
  const challenge = await fetch(GATEWAY_URL);
  if (challenge.status !== 402) return challenge.json();

  const { payment } = await challenge.json();
  const requiredSats = UnitUtils.parseNEXA(payment.amount_nexa);

  const tx = new TransactionBuilder()
    .from(utxo)
    .to(payment.recipient_address, requiredSats)
    .change(utxo.address)
    .feePerByte(3)
    .sign(PrivateKey.fromWIF(agentWif))
    .build();

  const txid = await broadcastRawTx(tx.checkedSerialize());
  const paidRes = await fetch(GATEWAY_URL, { headers: { "X-Payment-TxId": txid } });
  if (!paidRes.ok) throw new Error("Payment rejected: " + paidRes.status);
  return paidRes.json();
}\`,
      curl: \`# Step 1: Request the paid endpoint without a txid to inspect the HTTP 402 invoice
curl -i https://nexapulse.kanohost.com/api/v1/data

# Step 2: Send ${inv.amount_nexa} NEXA to ${inv.recipient_address}
# Step 3: Retry immediately with your 64-char txid (0-conf accepted, <1s)
curl -s https://nexapulse.kanohost.com/api/v1/data \\\\
  -H "X-Payment-TxId: <YOUR_64_CHAR_NEXA_TXID>" | jq .\`,
      discovery: \`# Autonomous AI Agents & MCP tools discover NexaPulse automatically:
curl -s https://nexapulse.kanohost.com/llms.txt
curl -s https://nexapulse.kanohost.com/openapi.json | jq .paths
curl -s https://nexapulse.kanohost.com/.well-known/ai-plugin.json | jq .\`
    };

    const fmtUsd = (v) => v < 0.0001 ? "$" + v.toFixed(9) : "$" + v.toFixed(6);
    const fmtCompactUsd = (v) => v >= 1e6 ? "$" + (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? "$" + (v / 1e3).toFixed(1) + "K" : "$" + v.toFixed(2);
    const fmtCompactNexa = (v) => v >= 1e9 ? (v / 1e9).toFixed(2) + "B NEXA" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M NEXA" : v.toLocaleString() + " NEXA";
    const fmtNgn = (v, d = 2) => "₦" + Number(v).toLocaleString("en-NG", { minimumFractionDigits: d, maximumFractionDigits: d });

    function renderAll() {
      const s = state.snapshot;
      const g = state.gateway;

      document.getElementById("feed-mode").textContent = s.cache.mode.toUpperCase();
      document.getElementById("feed-dot").style.background = s.cache.mode === "live" ? "#10b981" : s.cache.mode === "degraded" ? "#eab308" : "#94a3b8";
      document.getElementById("cache-meta").textContent = "TTL 5m · Age " + s.cache.ageSeconds + "s" + (s.cache.responseLatencyMs != null ? " · " + s.cache.responseLatencyMs + "ms" : "");

      const ch = s.market.change24hPct;
      const chEl = document.getElementById("kpi-change");
      chEl.textContent = (ch >= 0 ? "+" : "") + ch.toFixed(2) + "%";
      chEl.className = "tag font-mono " + (ch >= 0 ? "tag-emerald" : "tag-rose");
      document.getElementById("kpi-price-usd").textContent = fmtUsd(s.market.priceUsd);
      document.getElementById("kpi-price-ngn").textContent = "₦" + s.market.priceNgn.toFixed(6) + " / NEXA";
      document.getElementById("kpi-vol").textContent = "24h Vol: " + fmtCompactUsd(s.market.volume24hUsd);
      document.getElementById("kpi-mcap").textContent = "MCap: " + fmtCompactUsd(s.market.marketCapUsd);

      document.getElementById("kpi-p2p-mid").textContent = fmtNgn(s.p2p_rates.p2pMidNgn);
      document.getElementById("kpi-p2p-official").textContent = "Official: " + fmtNgn(s.p2p_rates.officialBenchmarkNgn) + " (+" + s.p2p_rates.premiumOverOfficialPct.toFixed(2) + "%)";
      document.getElementById("kpi-p2p-buy").textContent = "Buy " + fmtNgn(s.p2p_rates.p2pBuyNgn, 0);
      document.getElementById("kpi-p2p-sell").textContent = "Sell " + fmtNgn(s.p2p_rates.p2pSellNgn, 0);
      document.getElementById("kpi-p2p-spread").textContent = "Spread " + s.p2p_rates.spreadPct + "%";

      document.getElementById("kpi-height").textContent = "#" + s.network.blockHeight.toLocaleString();
      document.getElementById("kpi-mempool").textContent = s.network.mempoolTxCount + " mempool txs · " + s.network.hashrateThs.toFixed(2) + " TH/s";
      document.getElementById("kpi-net-src").textContent = s.network.source;
      document.getElementById("kpi-net-lat").textContent = s.network.rostrumLatencyMs > 0 ? s.network.rostrumLatencyMs + "ms" : "cached";

      document.getElementById("kpi-call-ngn").textContent = "≈ ₦" + s.p2p_rates.ngnPer100Nexa.toFixed(4) + " per API call";
      document.getElementById("kpi-settled").textContent = "Settled: " + g.settledPayments + " calls";
      document.getElementById("kpi-earned").textContent = "Earned: " + g.totalNexaEarned.toLocaleString() + " NEXA";

      document.getElementById("fx-buy").textContent = fmtNgn(s.p2p_rates.p2pBuyNgn, 1);
      document.getElementById("fx-sell").textContent = fmtNgn(s.p2p_rates.p2pSellNgn, 1);
      document.getElementById("fx-official").textContent = fmtNgn(s.p2p_rates.officialBenchmarkNgn, 1);
      document.getElementById("fx-1000-ngn").textContent = "₦1,000 ≈ " + s.p2p_rates.nexaPer1000Ngn.toLocaleString() + " NEXA";
      document.getElementById("fx-src").textContent = s.p2p_rates.source;

      const tbody = document.getElementById("whale-tbody");
      tbody.innerHTML = s.whales.map((w) => {
        const badgeMap = {
          exchange_outflow: ["Exchange Outflow", "tag-emerald"],
          exchange_inflow: ["Exchange Inflow", "tag-rose"],
          mining_payout: ["Mining Payout", "tag-gold"],
          whale_transfer: ["Whale Transfer", "tag-sky"],
        };
        const [label, cls] = badgeMap[w.direction] || badgeMap.whale_transfer;
        const mins = Math.max(1, Math.round((Date.now() - new Date(w.timestampIso).getTime()) / 60000));
        return \`<tr>
          <td>
            <div style="display:flex;align-items:center;gap:0.45rem;">
              <span class="tag \${cls}">\${label}</span>
              <a class="font-mono" style="font-size:11px;color:var(--text-muted);" target="_blank" rel="noreferrer" href="https://explorer.nexa.org/tx/\${w.txid}">\${w.txid.slice(0,8)}…</a>
            </div>
            <div style="margin-top:4px;font-size:11px;color:var(--text-secondary);">\${w.fromLabel} → <span style="color:#e2e8f0;">\${w.toLabel}</span></div>
          </td>
          <td class="font-mono" style="font-weight:500;">\${fmtCompactNexa(w.amountNexa)}</td>
          <td class="font-mono">
            <div>$\${Number(w.amountUsd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
            <div style="font-size:11px;color:var(--text-muted);">\${fmtNgn(w.amountNgn, 0)}</div>
          </td>
          <td class="font-mono" style="text-align:right;">
            <div style="color:\${w.confirmations === 0 ? "#34d399" : "#cbd5e1"};">\${w.confirmations === 0 ? "0-conf" : w.confirmations + " confs"}</div>
            <div style="font-size:11px;color:var(--text-muted);">\${mins}m ago</div>
          </td>
        </tr>\`;
      }).join("");

      updateConverter();
    }

    function updateConverter() {
      const val = Math.max(0, Number(document.getElementById("fx-converter-input").value) || 0);
      const mid = state.snapshot.p2p_rates.p2pMidNgn;
      const priceUsd = state.snapshot.market.priceUsd;
      const usd = fxCurrency === "USD" ? val : (mid > 0 ? val / mid : 0);
      const ngn = fxCurrency === "USD" ? val * mid : val;
      const nexa = priceUsd > 0 ? usd / priceUsd : 0;
      document.getElementById("conv-usd").textContent = "$" + usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      document.getElementById("conv-ngn").textContent = fmtNgn(ngn);
      document.getElementById("conv-nexa").textContent = Math.round(nexa).toLocaleString() + " NEXA";
    }

    async function refreshStats(force) {
      const btn = document.getElementById("refresh-cache-btn");
      btn.disabled = true;
      btn.textContent = "Syncing...";
      try {
        const res = await fetch(force ? "/api/public/stats?refresh=1" : "/api/public/stats", { cache: "no-store" });
        if (res.ok) {
          state = await res.json();
          renderAll();
        }
      } finally {
        btn.disabled = false;
        btn.textContent = "Sync";
      }
    }

    async function runPlayground(withTxId) {
      const t0 = performance.now();
      const headers = { Accept: "application/json" };
      const txid = document.getElementById("txid-input").value.trim();
      if (withTxId) {
        if (!txid) return;
        headers["X-Payment-TxId"] = txid;
      }
      document.getElementById("resp-ep").textContent = activeEndpoint;
      document.getElementById("resp-status").textContent = "Requesting...";
      const res = await fetch(activeEndpoint, { headers, cache: "no-store" });
      const ms = (performance.now() - t0).toFixed(1);
      const data = await res.json().catch(() => ({ error: "non_json" }));

      document.getElementById("resp-lat").textContent = ms + " ms";
      const statusEl = document.getElementById("resp-status");
      statusEl.textContent = "HTTP " + res.status + " " + (res.statusText || (res.status === 402 ? "Payment Required" : ""));
      statusEl.className = "tag font-mono " + (res.status === 200 ? "tag-emerald" : res.status === 402 ? "tag-gold" : "tag-rose");

      const hKeys = ["x-payment-protocol","x-payment-chain","x-payment-network","x-payment-recipient","x-payment-amount-nexa","x-payment-verified","x-payment-confirmations","x-cache-age-seconds","www-authenticate"];
      const hLines = hKeys.map((k) => {
        const v = res.headers.get(k);
        return v ? \`<div><span style="color:#34d399;">\${k}:</span> <span style="color:#cbd5e1;">\${v}</span></div>\` : "";
      }).filter(Boolean);
      const hBox = document.getElementById("resp-headers");
      if (hLines.length) {
        hBox.style.display = "block";
        hBox.innerHTML = hLines.join("");
      } else {
        hBox.style.display = "none";
      }
      document.getElementById("resp-body").textContent = JSON.stringify(data, null, 2);
      if (res.status === 200) refreshStats(false);
    }

    function setSnippet(tab) {
      activeSnippet = tab;
      document.getElementById("snippet-code").textContent = SNIPPETS[tab];
      ["libnexa","curl","discovery"].forEach((t) => {
        document.getElementById("tab-" + t).className = t === tab ? "active" : "";
      });
    }

    document.getElementById("refresh-cache-btn").onclick = () => refreshStats(true);
    document.getElementById("fx-converter-input").oninput = updateConverter;
    document.getElementById("fx-curr-usd").onclick = () => { fxCurrency = "USD"; document.getElementById("fx-curr-usd").className = "active"; document.getElementById("fx-curr-ngn").className = ""; updateConverter(); };
    document.getElementById("fx-curr-ngn").onclick = () => { fxCurrency = "NGN"; document.getElementById("fx-curr-ngn").className = "active"; document.getElementById("fx-curr-usd").className = ""; updateConverter(); };
    document.getElementById("ep-data").onclick = () => { activeEndpoint = "/api/v1/data"; document.getElementById("ep-data").className = "active"; document.getElementById("ep-pulse").className = ""; };
    document.getElementById("ep-pulse").onclick = () => { activeEndpoint = "/api/v1/pulse"; document.getElementById("ep-pulse").className = "active"; document.getElementById("ep-data").className = ""; };
    document.getElementById("btn-402").onclick = () => runPlayground(false);
    document.getElementById("btn-verify").onclick = () => runPlayground(true);
    document.getElementById("copy-addr-btn").onclick = async () => {
      await navigator.clipboard.writeText(document.getElementById("merchant-addr").textContent.trim()).catch(() => {});
      const b = document.getElementById("copy-addr-btn"); b.textContent = "Copied!"; setTimeout(() => b.textContent = "Copy Address", 1500);
    };
    document.getElementById("tab-libnexa").onclick = () => setSnippet("libnexa");
    document.getElementById("tab-curl").onclick = () => setSnippet("curl");
    document.getElementById("tab-discovery").onclick = () => setSnippet("discovery");
    document.getElementById("copy-code-btn").onclick = async () => {
      await navigator.clipboard.writeText(SNIPPETS[activeSnippet]).catch(() => {});
      const b = document.getElementById("copy-code-btn"); b.textContent = "Copied!"; setTimeout(() => b.textContent = "Copy Code", 1500);
    };

    setSnippet("libnexa");
    renderAll();
  </script>
</body>
</html>`;
}
