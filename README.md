# NexaRail

**Zero-Confirmation HTTP 402 Payment Rails & On-Chain Intelligence for Autonomous AI Agents on Nexa.**

- **Domain:** https://nexarail.com (staging preview: https://nexapulse.kanohost.com)
- **AI Discovery:** `/llms.txt` · `/openapi.json` · `/.well-known/ai-plugin.json`
- **Brand Assets:** [public/nexarail-logo.svg](public/nexarail-logo.svg) · [public/nexarail-mark.jpg](public/nexarail-mark.jpg) · [app/icon.svg](app/icon.svg)
- **Protocol:** `x402-nexa-0conf` (<1s Rostrum 0-conf verification + permanent `txid`/`txidem` replay guard)

## Paid AI Agent Endpoints (HTTP 402)
| Endpoint | Method | Description |
| --- | --- | --- |
| `/api/v1/data` | `GET` | Full global NexaRail intelligence snapshot |
| `/api/v1/pulse` | `GET` | Compact low-latency USD/BTC & chain tip pulse |
| `/api/v1/mempool` | `GET` | Mempool fee histogram, txids & block throughput |
| `/api/v1/tokens` | `GET` | Live Nexa native OP_GROUP / NFT token scanner |
| `/api/v1/arbitrage` | `GET` | Live multi-exchange order-book quotes (MEXC, NonKYC, CoinPaprika) & arbitrage spreads |
| `/api/v1/address/{cashaddr}` | `GET` | Live Rostrum address balance, UTXOs, native tokens & tx history |
| `/api/v1/extract?url=https://...` | `GET` | SSRF-safe Web-to-Markdown AI Reader for autonomous agents |
| `/api/v1/webhooks` | `POST` | Register SSRF-safe HTTPS whale/token alert webhook |

## Autonomous AI Agent & 7-Tool MCP Server
- **Auto-Paying Agent:** `npm run agent:dry-run` (`agent/autopay-agent.mjs`)
- **MCP Server:** `node mcp/nexapulse-mcp.mjs` (set `NEXAPULSE_URL=https://nexarail.com`)

## Dynamic USD-Pegged Pricing
Set `NEXA_PRICE_USD=0.005` in `.env` or Cloudflare Worker variables to peg API calls to USD using live spot pricing. Leave unset to use fixed `NEXA_PAYMENT_AMOUNT` (default `100` NEXA).
