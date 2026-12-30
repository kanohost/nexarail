# NexaPulse — Hybrid dApp & HTTP 402 AI Micropayment Gateway (Nexa Blockchain)

**Live Gateway:** https://nexapulse.kanohost.com  
**Agent Discovery:** https://nexapulse.kanohost.com/llms.txt · https://nexapulse.kanohost.com/openapi.json

NexaPulse is a production-ready dual-purpose Web3 platform on the **Nexa Layer-1 Blockchain**:

1. **Human Web Dashboard (Free Tier):** Live NEXA/USD & NEXA/NGN spot telemetry, real-time Nexa block/mempool/hashrate stats via Rostrum, **live on-chain Whale Alerts** (scanned directly across recent blocks & mempool), and a **Nigerian USD/NGN P2P FX Desk & Converter** backed by a 5-minute TTL cache.
2. **AI Agent Micropayment API (`GET /api/v1/data` & `/api/v1/pulse`):** Protected by an **HTTP 402 Payment Required** middleware (`x402-nexa-0conf`) with instant **0-conf Rostrum verification**, `libnexa-ts` output verification, and single-use replay protection (`used_txids` covering both `txid` and `txidem`).
3. **Autonomous AI Agent & Native MCP Server:** Includes a ready-to-run `libnexa-ts` Auto-Pay Agent (`agent/autopay-agent.mjs`) and a stdio **Model Context Protocol (MCP)** server (`mcp/nexapulse-mcp.mjs`) for Claude Desktop, Cursor, and Antigravity.

---

## Quick Start (Local Next.js + SQLite/LibSQL)

```bash
cp .env.example .env
# Edit .env and set MERCHANT_NEXA_ADDRESS to your Wally Wallet or Otoplo CashAddr
npm install
npm run dev
```

## Run the Autonomous AI Agent (Dry-Run or Live 0-Conf Payment)

```bash
# Safe dry-run: discovers /llms.txt, parses live HTTP 402 invoice, builds signed libnexa-ts tx (no broadcast)
npm run agent:dry-run

# Live autonomous payment using a funded Nexa WIF private key
NEXA_AGENT_WIF="<your_nexa_wif>" npm run agent:pay
```

## Connect via Model Context Protocol (MCP)

Add to Claude Desktop, Cursor, or Antigravity MCP config:

```json
{
  "mcpServers": {
    "nexapulse": {
      "command": "node",
      "args": ["/path/to/nexapulse/mcp/nexapulse-mcp.mjs"],
      "env": {
        "NEXAPULSE_URL": "https://nexapulse.kanohost.com",
        "NEXA_AGENT_WIF": ""
      }
    }
  }
}
```

Tools provided: `get_nexa_public_stats`, `get_nexa_402_invoice`, `fetch_paid_nexa_pulse`, and `autopay_nexa_pulse`.

---

## Deployment Options

- **Cloudflare Workers + D1 (Zero-Cost Edge):** Edge adapter in [`cloudflare/worker.ts`](cloudflare/worker.ts) using `cloudflare:sockets` Rostrum TLS + Cloudflare D1.
- **Bunny.net Magic Containers (Docker / Node.js):** Production multi-stage [`Dockerfile`](Dockerfile) + [`bunny.jsonc`](bunny.jsonc) ready for global Anycast deployment.

See [`docs/CUSTOM_DOMAIN_AND_PRICING.md`](docs/CUSTOM_DOMAIN_AND_PRICING.md) for custom domain & dynamic USD pricing instructions, and [`docs/LAUNCH_KIT.md`](docs/LAUNCH_KIT.md) for Nexa Forum & MCP directory launch materials.
