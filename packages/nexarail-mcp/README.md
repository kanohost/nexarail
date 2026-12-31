# nexarail-mcp

Official **Model Context Protocol (MCP)** server for **[NexaRail](https://nexarail.com)** — zero-confirmation HTTP 402 & **x402 v2** payment rails on Nexa Layer-1.

Zero external dependencies (`Node >= 18`). Works out of the box with **Claude Desktop**, **Cursor**, **Windsurf**, **Claude Code**, and **OpenClaw**.

## Quick Install (Claude Desktop / Cursor / Windsurf)

Add to your MCP configuration (`claude_desktop_config.json` or `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "nexarail": {
      "command": "npx",
      "args": ["-y", "nexarail-mcp"],
      "env": {
        "NEXARAIL_URL": "https://nexarail.kanohost.uk",
        "NEXARAIL_SESSION": "nr_sess_optional_prepaid_pass"
      }
    }
  }
}
```

> Leave `NEXARAIL_SESSION` blank to probe free telemetry, inspect x402 v2 invoices, or pay per call with a 64-char Nexa `txid`.

## Included 11 MCP Tools

| Tool | Endpoint | Settlement |
|---|---|---|
| `get_nexa_public_stats` | `GET /api/public/stats` | Free |
| `get_nexa_402_invoice` | Any paid endpoint | Free probe (`PAYMENT-REQUIRED` x402 v2) |
| `get_nexa_arbitrage` | `GET /api/v1/arbitrage` | `X-Payment-TxId` / `PAYMENT-SIGNATURE` / Session |
| `lookup_nexa_address` | `GET /api/v1/address/{cashaddr}` | `X-Payment-TxId` / `PAYMENT-SIGNATURE` / Session |
| `extract_web_markdown` | `GET /api/v1/extract?url=...` | `X-Payment-TxId` / `PAYMENT-SIGNATURE` / Session |
| `fetch_paid_endpoint` | Any `/api/v1/*` route | `X-Payment-TxId` / `PAYMENT-SIGNATURE` / Session |
| `register_nexa_whale_webhook` | `POST /api/v1/webhooks` | `X-Payment-TxId` / `PAYMENT-SIGNATURE` / Session |
| `create_nexarail_session` | `POST /api/v1/sessions` | 1 on-chain 0-conf tx -> multi-call prepaid pass |
| `check_nexarail_session` | `GET /api/v1/sessions` | Free balance & expiry check |
| `list_nexarail_bazaar` | `GET /api/v1/bazaar` | Free directory of built-in + `/p/{slug}` paywalls |
| `verify_nexa_payment` | `POST /api/v1/facilitator/verify` | Zero-fee 0-conf verification for any `payTo` CashAddr |

## Prepaid Session Passes (`<20ms` per call)

Instead of broadcasting a transaction for every single API call, fund one transaction and call `create_nexarail_session` with your `txid`. The minted `nr_sess_...` pass is cached automatically for the rest of your MCP session (valid 30 days) with zero Rostrum round-trip, deducting tiered credits per call (**Light = 1**, **Pro = 3**, **Listing / Webhook = 20**; `1 credit = $0.0005` USD).

## x402 v2 Dual-Header Compatibility

NexaRail speaks **both** standard Linux Foundation **x402 v2** (`PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE`, `PAYMENT-RESPONSE` with CAIP-2 `nexa:mainnet`) and native `X-Payment-TxId` / `X-NexaRail-Session` headers.

## License

MIT — https://github.com/kanohost/nexarail
