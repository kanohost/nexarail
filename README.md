<p align="center">
  <a href="https://nexarail.kanohost.uk">
    <img src="./public/nexarail-social-preview.png" alt="NexaRail — Zero-Confirmation HTTP 402 & x402 v2 Payment Rails on Nexa Layer-1" width="100%" />
  </a>
</p>

<h3 align="center">Zero-Confirmation HTTP 402 &amp; x402 v2 Payment Rails, Facilitator, Paywall Bazaar &amp; On-Chain Intelligence on Nexa Layer-1</h3>

<p align="center">
  <a href="https://nexarail.kanohost.uk"><strong>Live Gateway</strong></a> ·
  <a href="https://nexarail.kanohost.uk/llms.txt"><strong>/llms.txt</strong></a> ·
  <a href="https://nexarail.kanohost.uk/openapi.json"><strong>OpenAPI 3.1</strong></a> ·
  <a href="https://nexarail.kanohost.uk/api/v1/bazaar"><strong>x402 Bazaar</strong></a> ·
  <a href="./packages/nexarail-mcp"><strong>11-Tool MCP Server</strong></a>
</p>

---

**NexaRail** (`nexarail.com`, live preview at `https://nexarail.kanohost.uk`) is an open-source, zero-custody **HTTP 402 & x402 v2** infrastructure stack purpose-built for the **Nexa Layer-1** blockchain.

It proves Nexa's core layer-1 strengths in production: **~320ms 0-conf payment verification** over Rostrum TCP/TLS, **`txid` + `txidem` replay protection**, **0% facilitator fees**, **<20ms Prepaid Session Passes**, and a **permissionless Paywall Bazaar (`/p/{slug}`)** where any Nexa developer can monetize an API or URL and keep **100% of on-chain NEXA directly**.

## Why NexaRail on Nexa L1?

| Capability | NexaRail (Nexa L1) | Typical EVM / Solana x402 |
|---|---|---|
| Settlement Layer | Native **Nexa L1 UTXO** (no L2 channels) | Base / Polygon / Solana USDC |
| Verification Speed | **~320ms** 0-conf via Rostrum (`<20ms` w/ Session Pass) | ~1–2s via Facilitator |
| Facilitator Fee | **0% ($0 forever)** | `$0.001`/tx (Coinbase after 1k/mo) |
| Replay Protection | Atomic **`txid` + `txidem`** lock (SQLite / D1) | Nonce / EIP-3009 |
| Standards | Dual **x402 v2** (`PAYMENT-REQUIRED`/`SIGNATURE`/`RESPONSE`) + `X-Payment-TxId` + `X-NexaRail-Session` | x402 v2 |
| Minimum Practical Call Price | **$0.0005** (cheaper than Coinbase's facilitator fee alone) | ~$0.003–$0.02 |

---

## Architecture

```text
AI Agent / Wally Wallet / MCP Client
        │
        ├─ 1. Request /api/v1/* or /p/{slug}
        ◄── 2. HTTP 402 + PAYMENT-REQUIRED (x402 v2) + WWW-Authenticate: Nexa402
        │
        ├─ 3a. Broadcast 0-conf NEXA tx ──► Nexa Mainnet (Rostrum TLS/WSS)
        │      Retry with X-Payment-TxId or PAYMENT-SIGNATURE
        │      └─ Verified in ~320ms · txid + txidem replay-locked in D1
        │
        └─ 3b. Or mint Prepaid Pass (POST /api/v1/sessions)
               Retry with X-NexaRail-Session: nr_sess_...
               └─ Atomic credit deduction in <20ms (zero Rostrum round-trip)
```

---

## Dynamic USD Growth Pricing (Auto-Adjusted from Live Spot)

| Tier | Endpoints | USD Target | Session Credits |
|---|---|---|---|
| **Light** | `GET /api/v1/pulse`, `/mempool`, `/tokens` | **`$0.0005`** | `1` credit |
| **Pro** | `GET /api/v1/data`, `/arbitrage`, `/address/{cashaddr}`, `/extract` | **`$0.0015`** | `3` credits |
| **List / Hook** | `POST /api/v1/webhooks`, `POST /api/v1/bazaar` | **`$0.01`** | `20` credits |
| **Facilitator** | `GET /api/v1/facilitator/supported`, `POST /verify`, `POST /settle` | **`$0` (FREE)** | Free |
| **Bazaar Proxy** | `GET /p/{slug}` | Seller's price | **100% direct to seller CashAddr** |

### Discovery & Utility Endpoints (Free)
- `GET /api/public/stats` — Cached global telemetry & gateway stats
- `GET /api/v1/bazaar` — Built-in + community `/p/{slug}` paywall directory
- `GET /api/v1/sessions` — Prepaid session pricing or free balance check (with `X-NexaRail-Session`)
- `GET /api/qr?uri=nexa:<cashaddr>?amount=<nexa>` — Self-hosted SVG QR code for Wally / Otoplo Wallet
- `GET /llms.txt`, `GET /openapi.json`, `GET /.well-known/ai-plugin.json`, `GET /api/health`

---

## Zero-Fee x402 Facilitator (5-Line Integration for Any Nexa Dev)

Add instant 0-conf NEXA x402 payments to **any** Python, Go, Rust, PHP, or Node app without running Rostrum or installing `libnexa-ts`:

```js
const check = await fetch("https://nexarail.kanohost.uk/api/v1/facilitator/settle", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    txid: req.headers["x-payment-txid"],       // or x402 v2 PAYMENT-SIGNATURE
    payTo: "nexa:nqtsq5g5...",                 // YOUR own Nexa CashAddr
    minAmountNexa: 500,
  }),
}).then((r) => r.json());

if (!check.valid) return res.status(402).json(check);
// Paid! (txid + txidem atomically replay-locked for your payTo address)
```

---

## 11-Tool MCP Server (`packages/nexarail-mcp`)

Zero runtime dependencies (`Node >= 18`). Works with **Claude Desktop**, **Cursor**, **Windsurf**, **Claude Code**, and **OpenClaw**:

```json
{
  "mcpServers": {
    "nexarail": {
      "command": "npx",
      "args": ["-y", "nexarail-mcp"],
      "env": {
        "NEXARAIL_URL": "https://nexarail.kanohost.uk",
        "NEXARAIL_SESSION": ""
      }
    }
  }
}
```

Included tools: `get_nexa_public_stats`, `get_nexa_402_invoice`, `get_nexa_arbitrage`, `lookup_nexa_address`, `extract_web_markdown`, `fetch_paid_endpoint`, `register_nexa_whale_webhook`, `create_nexarail_session`, `check_nexarail_session`, `list_nexarail_bazaar`, `verify_nexa_payment`.

---

## Self-Hosting

### Option A: Next.js 16 (Node / Docker)
```bash
git clone https://github.com/kanohost/nexarail.git
cd nexarail
cp .env.example .env
# Set MERCHANT_NEXA_ADDRESS in .env
npm install
npm run dev
```

### Option B: Cloudflare Workers + D1 Edge
- Live Worker source: `cloudflare/worker.mjs` + `cloudflare/uqr.mjs` (zero-dependency edge QR encoder)
- Bindings: D1 database (`DB`), `MERCHANT_NEXA_ADDRESS`, `MERCHANT_SCRIPT_HEX`, `NEXA_NETWORK=mainnet`, `NEXA_PRICING_MODE=dynamic_usd`, `NEXT_PUBLIC_BASE_URL`
- D1 tables: `used_txids`, `market_cache`, `webhook_subscriptions`, `session_passes`, `facilitator_verifications`, `bazaar_routes`.

## License

[MIT](./LICENSE) © 2026 NexaRail
