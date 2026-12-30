# NexaPulse Launch & AI Agent Directory Submission Kit

Ready-to-paste announcements and directory metadata for launching **NexaPulse** across the Nexa ecosystem and global AI Agent / MCP marketplaces.

---

## 1. Nexa Forum Launch Post (`https://forum.nexa.org`)

**Title:** `[Showcase] NexaPulse — Live Hybrid dApp & HTTP 402 AI Agent Micropayment API (0-Conf Rostrum + libnexa-ts)`

**Body:**
> Hey Nexa community!
>
> I just launched **NexaPulse**, an open-source Hybrid dApp and **HTTP 402 AI Micropayment API Gateway** built natively on Nexa Layer-1 with `libnexa-ts` and Rostrum 0-conf verification.
>
> **Live Testing Gateway:** https://nexapulse.kanohost.com  
> **GitHub Repo (with Autonomous Agent + MCP Server):** https://github.com/kanohost/nexapulse
>
> ### What it does:
> 1. **Free Human Dashboard:** Live NEXA/USD & NEXA/NGN spot price, real-time Nexa block height/mempool/hashrate from Rostrum, **live on-chain Nexa Whale Alerts** (scanned across recent blocks & mempool), and a **Nigerian USD/NGN P2P FX Desk & Converter**.
> 2. **HTTP 402 AI Agent API (`/api/v1/data` & `/api/v1/pulse`):**
>    - Calling without payment returns `HTTP 402 Payment Required` (`x402-nexa-0conf`) with CashAddr and amount (`100 NEXA`).
>    - Retrying with `X-Payment-TxId` verifies the transaction in **<1 second (0-conf accepted)** directly against public Nexa Rostrum servers, validates outputs, blocks replay attacks (both `txid` and `txidem` stored in SQLite/D1), and returns the structured JSON feed.
> 3. **Built for Autonomous AI Agents:**
>    - Root AI discovery files: `/llms.txt`, `/openapi.json`, `/.well-known/ai-plugin.json`.
>    - Includes a working `libnexa-ts` Auto-Pay AI Agent (`npm run agent:dry-run`) and a native **MCP Server** (`npm run mcp`) for Claude Desktop, Cursor, and Antigravity.
>
> Try the interactive **402 Playground** directly on https://nexapulse.kanohost.com — send 100 NEXA from Wally Wallet or Otoplo and paste the `txid`/`txidem` to watch instant 0-conf settlement live!
>
> Feedback and PRs welcome!

---

## 2. Nexa Ecosystem Directory (`https://nexa.nordiccrypto.no/` / `build.nexa.org`)

- **Project Name:** NexaPulse
- **Category:** Developer Tools / APIs / AI Agents
- **URL:** `https://nexapulse.kanohost.com`
- **Repository:** `https://github.com/kanohost/nexapulse`
- **Description:** Hybrid Nexa telemetry dashboard and HTTP 402 AI Agent micropayment API gateway with instant 0-conf Rostrum verification, live on-chain whale alerts, USD/NGN P2P FX benchmarks, and native MCP server.

---

## 3. MCP Registry Submission (Smithery / Glama / mcp.so)

- **Server Name:** `nexapulse-mcp`
- **Repository:** `https://github.com/kanohost/nexapulse`
- **Transport:** `stdio` (`node mcp/nexapulse-mcp.mjs`)
- **Tools Exposed:**
  - `get_nexa_public_stats` — Free live cached Nexa telemetry, on-chain whales, and USD/NGN P2P rates.
  - `get_nexa_402_invoice` — Inspect live `x402-nexa-0conf` HTTP 402 invoice.
  - `fetch_paid_nexa_pulse` — Verify a Nexa `txid`/`txidem` (0-conf) and unlock the API response.
  - `autopay_nexa_pulse` — Autonomously sign & broadcast a NEXA micropayment via `libnexa-ts` + Rostrum and return the unlocked data.

**Claude Desktop / Cursor / Antigravity MCP Client Config:**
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

---

## 4. X / Twitter Launch Thread Template

> Just shipped **NexaPulse** — a live HTTP 402 AI Agent Micropayment API on @nexamoney!
>
> Humans get a free dashboard (NEXA price, live on-chain whale scanner, USD/NGN P2P FX desk).
> AI Agents pay 100 NEXA per API call with instant 0-conf Rostrum settlement + replay protection.
>
> Live: https://nexapulse.kanohost.com  
> Agent Discovery: https://nexapulse.kanohost.com/llms.txt  
> Open-Source + MCP Server: https://github.com/kanohost/nexapulse  
>
> #Nexa #NEXA #x402 #AIAgents #MCP #Web3Nigeria
