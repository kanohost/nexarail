# NexaPulse

Global **Nexa Layer-1 Intelligence Platform & HTTP 402 AI Micropayment Gateway** (`x402-nexa-0conf`).

- **Live Gateway:** https://nexapulse.kanohost.com
- **AI Discovery:** `/llms.txt` · `/openapi.json` · `/.well-known/ai-plugin.json`
- **Protocol:** `x402-nexa-0conf` (0-conf mempool verification via Nexa Rostrum + replay guard across both `txid` and `txidem`)

## What It Provides

### Free Human Dashboard
- **Global Market Telemetry:** Live `NEXA/USD` & `NEXA/BTC` spot pricing, 24h delta, volume, market cap, and interactive 24h area chart.
- **On-Chain Whale Alerts:** Live mainnet UTXO transfers & coinbase payouts scanned directly from Rostrum across recent blocks and mempool.
- **Block Throughput & Mempool Tape:** Real-time block intervals, tx density, byte footprint, difficulty, hashrate (TH/s), relay fee, and mempool velocity.
- **Native Token & Group Scanner:** Scans `OP_GROUP` / NFT outputs enriched with Rostrum `token.genesis.info`.
- **Dynamic USD Pricing & Whale Webhooks:** Live `$0.001 / $0.005 / $0.025` USD-to-NEXA tier previews and HTTPS webhook alert subscriptions.
- **Interactive HTTP 402 Playground:** Test `/api/v1/data`, `/api/v1/pulse`, `/api/v1/mempool`, and `/api/v1/tokens` directly in the browser.

### Paid AI Agent Endpoints (HTTP 402)
| Endpoint | Method | Description |
| --- | --- | --- |
| `/api/v1/data` | `GET` | Full global intelligence snapshot |
| `/api/v1/pulse` | `GET` | Compact low-latency USD/BTC & chain pulse |
| `/api/v1/mempool` | `GET` | Mempool fee histogram, txids & block throughput |
| `/api/v1/tokens` | `GET` | Live Nexa native token / group activity feed |
| `/api/v1/webhooks` | `POST` | Register SSRF-safe HTTPS whale/token alert webhook |

## Dynamic USD-Pegged Pricing
Set `NEXA_PRICE_USD=0.005` in your environment (or Cloudflare Worker variables) to automatically peg API calls to USD using the live cached `NEXA/USD` spot price. Leave unset to use fixed `NEXA_PAYMENT_AMOUNT` (default `100` NEXA).

## Local Development
```bash
npm install
cp .env.example .env
# Set MERCHANT_NEXA_ADDRESS to your Wally or Otoplo mainnet address
npm run dev
```

## Autonomous AI Agent & MCP Server
- **Auto-Paying Agent:** `npm run agent:dry-run` (`agent/autopay-agent.mjs`)
- **MCP Server:** `node mcp/nexapulse-mcp.mjs`

## Deployment
- **Cloudflare Workers + D1:** `cloudflare/worker.ts` + `cloudflare/dashboardHtml.ts`
- **Bunny.net Magic Containers / Docker:** `Dockerfile` + `bunny.jsonc`
