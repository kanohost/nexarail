# NexaPulse Launch & AI Agent Directory Submission Kit (v3 Global)

Ready-to-paste announcements and directory metadata for launching **NexaPulse** across the global Nexa ecosystem and AI Agent / MCP / x402 marketplaces.

---

## 1. Nexa Forum Launch Post (`https://forum.nexa.org`)

**Title:** `[Showcase] NexaPulse v3 — Global Nexa Intelligence & HTTP 402 AI Agent Power-Tools (0-Conf Rostrum + libnexa-ts + MCP)`

**Body:**
> Hey Nexa community!
>
> I just launched **NexaPulse**, an open-source global **Nexa Layer-1 Intelligence Dashboard & HTTP 402 AI Agent Micropayment Gateway** built natively on Nexa with `libnexa-ts`, Rostrum 0-conf verification, and an MCP Server.
>
> **Live Gateway:** https://nexapulse.kanohost.com  
> **GitHub Repo (Next.js + Cloudflare Edge + Autonomous Agent + MCP):** https://github.com/kanohost/nexapulse
>
> ### What's live right now:
> 1. **Free Global Human Dashboard:**
>    - Live `NEXA/USD` & `NEXA/BTC` market feed (CoinGecko -> CoinPaprika -> MEXC cascade) + interactive 24h area chart.
>    - **Live On-Chain Whale Alerts** scanned directly from Rostrum across recent blocks and mempool.
>    - **Recent Blocks & Mempool Sniper Tape** (block intervals, tx density, difficulty, TH/s hashrate, relay fee).
>    - **Nexa Native Token & Group Scanner** (`OP_GROUP` / NFT outputs enriched with `token.genesis.info`).
>    - **Live Multi-Exchange Arbitrage Desk** comparing real order-book bids/asks across MEXC, NonKYC, and Biconomy.
> 2. **HTTP 402 Pay-Per-Call AI Agent API (`x402-nexa-0conf` — no API keys, no credit cards, no KYC):**
>    - `GET /api/v1/data` & `/api/v1/pulse` — Global market & chain snapshot.
>    - `GET /api/v1/mempool` — Mempool sniper & block throughput feed.
>    - `GET /api/v1/tokens` — Native token/group activity feed.
>    - `GET /api/v1/arbitrage` — Live cross-exchange order-book & arbitrage spreads.
>    - `GET /api/v1/address/{cashaddr}` — Live balance, UTXOs, token holdings & history directly from Rostrum.
>    - `GET /api/v1/extract?url=https://...` — SSRF-safe **Web-to-Markdown AI Reader** for any autonomous agent worldwide.
>    - `POST /api/v1/webhooks` — Subscribe an HTTPS webhook for automated whale & token alerts.
> 3. **Built for Autonomous AI Agents:**
>    - Root discovery files: `/llms.txt`, `/openapi.json`, `/.well-known/ai-plugin.json`.
>    - Native **MCP Server** (`mcp/nexapulse-mcp.mjs`) exposing 7 tools for Claude Desktop, Cursor, and Antigravity, plus an autonomous `libnexa-ts` auto-paying agent (`agent/autopay-agent.mjs`).
>    - Instant **<1s 0-conf verification** with permanent replay protection across both `txid` and `txidem` in D1/SQLite, plus optional USD-pegged pricing (`NEXA_PRICE_USD`).
>
> Try the interactive **402 Playground** directly on https://nexapulse.kanohost.com! Feedback and PRs welcome.

---

## 2. MCP Registry Submission (Smithery / Glama / mcp.so)

- **Server Name:** `nexapulse-mcp`
- **Repository:** `https://github.com/kanohost/nexapulse`
- **Transport:** `stdio` (`node mcp/nexapulse-mcp.mjs`)
- **Tools Exposed (7):**
  - `get_nexa_public_stats` — Free global Nexa market, blocks, whales, tokens & arbitrage snapshot.
  - `get_nexa_402_invoice` — Inspect live `x402-nexa-0conf` HTTP 402 invoice for any endpoint.
  - `get_nexa_arbitrage` — Query live multi-exchange NEXA/USDT order-book spreads.
  - `lookup_nexa_address` — Query any Nexa CashAddr for balance, UTXOs, tokens & tx history.
  - `extract_web_markdown` — Convert any public HTTPS URL to clean LLM-ready Markdown.
  - `fetch_paid_endpoint` — Verify a Nexa `txid`/`txidem` (0-conf) and unlock any endpoint.
  - `autopay_nexa_endpoint` — Autonomously sign & broadcast NEXA via `libnexa-ts` + Rostrum and unlock any endpoint.

---

## 3. X / Twitter Launch Post

> Just shipped **NexaPulse v3** — a global **HTTP 402 AI Agent Micropayment Gateway** on @nexamoney!
>
> No API keys. No credit cards. Instant 0-conf NEXA settlement (<1s via Rostrum).
>
> AI Agents pay per call for:
> • Live Nexa whales, mempool sniper & native token scanner
> • Multi-exchange NEXA/USDT arbitrage spreads (MEXC / NonKYC)
> • Live Rostrum address / UTXO / token lookups
> • SSRF-safe Web-to-Markdown AI Reader (`/api/v1/extract`)
> • Automated HTTPS Whale Webhooks
>
> Live: https://nexapulse.kanohost.com  
> Agent Discovery: https://nexapulse.kanohost.com/llms.txt  
> Open-Source + 7-Tool MCP Server: https://github.com/kanohost/nexapulse  
>
> #Nexa #NEXA #x402 #AIAgents #MCP #Web3
