# NexaPulse

Global **Nexa Layer-1 Intelligence Platform & HTTP 402 AI Agent Power-Tools Gateway** (`x402-nexa-0conf`).

- **Live Gateway:** https://nexapulse.kanohost.com
- **AI Discovery:** `/llms.txt` · `/openapi.json` · `/.well-known/ai-plugin.json`
- **Protocol:** `x402-nexa-0conf` (0-conf mempool verification via Nexa Rostrum + replay guard across both `txid` and `txidem`)

## Paid AI Agent Endpoints (HTTP 402)
| Endpoint | Method | Description |
| --- | --- | --- |
| `/api/v1/data` | `GET` | Full global intelligence snapshot |
| `/api/v1/pulse` | `GET` | Compact low-latency USD/BTC & chain pulse |
| `/api/v1/mempool` | `GET` | Mempool fee histogram, txids & block throughput |
| `/api/v1/tokens` | `GET` | Live Nexa native OP_GROUP / NFT token scanner |
| `/api/v1/arbitrage` | `GET` | Live multi-exchange order-book quotes (MEXC, NonKYC, Biconomy) & arbitrage spreads |
| `/api/v1/address/{cashaddr}` | `GET` | Live Rostrum address balance, UTXOs, native tokens & tx history |
| `/api/v1/extract?url=https://...` | `GET` | SSRF-safe Web-to-Markdown AI Reader for autonomous agents |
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

## Autonomous AI Agent & 7-Tool MCP Server
- **Auto-Paying Agent:** `npm run agent:dry-run` (`agent/autopay-agent.mjs`)
- **MCP Server:** `node mcp/nexapulse-mcp.mjs`

## Deployment
- **Cloudflare Workers + D1:** `cloudflare/worker.ts` + `cloudflare/dashboardHtml.ts`
- **Bunny.net Magic Containers / Docker:** `Dockerfile` + `bunny.jsonc`
