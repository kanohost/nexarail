#!/usr/bin/env node
/**
 * NexaRail Model Context Protocol (MCP) Server v1.0.0 (stdio JSON-RPC 2.0)
 * Zero-dependency Node >= 18 ESM server exposing 11 x402 v2 & Nexa L1 tools:
 *   1. get_nexa_public_stats
 *   2. get_nexa_402_invoice
 *   3. get_nexa_arbitrage
 *   4. lookup_nexa_address
 *   5. extract_web_markdown
 *   6. fetch_paid_endpoint
 *   7. register_nexa_whale_webhook
 *   8. create_nexarail_session
 *   9. check_nexarail_session
 *  10. list_nexarail_bazaar
 *  11. verify_nexa_payment
 *
 * Environment variables:
 *   NEXARAIL_URL     - Gateway base URL (default https://nexarail.kanohost.uk)
 *   NEXARAIL_SESSION - Optional prepaid X-NexaRail-Session token (nr_sess_...)
 */

import readline from "node:readline";

const GATEWAY_BASE = (
  process.env.NEXARAIL_URL ||
  process.env.NEXAPULSE_URL ||
  "https://nexarail.kanohost.uk"
).replace(/\/+$/, "");

let activeSessionToken = (process.env.NEXARAIL_SESSION || "").trim() || null;

const TOOLS = [
  {
    name: "get_nexa_public_stats",
    description:
      "Fetch free cached global Nexa market telemetry (USD/BTC), live Rostrum block throughput, mempool stats, on-chain whales, native OP_GROUP token activity, and multi-exchange arbitrage spreads.",
    inputSchema: {
      type: "object",
      properties: {
        refresh: {
          type: "boolean",
          description: "Force refresh the 5-minute edge cache if true.",
        },
      },
    },
  },
  {
    name: "get_nexa_402_invoice",
    description:
      "Probe any paid NexaRail endpoint without payment to retrieve the live x402 v2 PAYMENT-REQUIRED invoice (merchant CashAddr, CAIP-2 network, required NEXA/USD, and session endpoint).",
    inputSchema: {
      type: "object",
      properties: {
        endpoint: {
          type: "string",
          description:
            "Endpoint path (default /api/v1/data). Examples: /api/v1/pulse, /api/v1/mempool, /api/v1/tokens, /api/v1/arbitrage, /api/v1/sessions.",
        },
      },
    },
  },
  {
    name: "get_nexa_arbitrage",
    description:
      "Fetch live multi-exchange NEXA/USDT order-book quotes (MEXC, NonKYC, CoinPaprika) and cross-exchange arbitrage spreads from /api/v1/arbitrage. Uses active NEXARAIL_SESSION automatically if set.",
    inputSchema: {
      type: "object",
      properties: {
        txid: {
          type: "string",
          description:
            "Optional 64-char hex Nexa txid/txidem. Omit to use active session pass or inspect the 402 invoice.",
        },
        session_token: {
          type: "string",
          description: "Optional prepaid nr_sess_... token overriding NEXARAIL_SESSION.",
        },
      },
    },
  },
  {
    name: "lookup_nexa_address",
    description:
      "Query any Nexa mainnet CashAddr via /api/v1/address/{cashaddr} to retrieve confirmed/unconfirmed balance, UTXOs, native token balances, and transaction history directly from Rostrum.",
    inputSchema: {
      type: "object",
      required: ["cashaddr"],
      properties: {
        cashaddr: {
          type: "string",
          description: "Valid Nexa CashAddr (e.g. nexa:nqtsq5g5...).",
        },
        txid: {
          type: "string",
          description: "Optional 64-char hex Nexa txid/txidem.",
        },
        session_token: {
          type: "string",
          description: "Optional prepaid nr_sess_... token.",
        },
      },
    },
  },
  {
    name: "extract_web_markdown",
    description:
      "Fetch any public HTTPS webpage via /api/v1/extract and convert it to clean, LLM-ready Markdown with title, description, word count, and extracted links (SSRF-safe).",
    inputSchema: {
      type: "object",
      required: ["url"],
      properties: {
        url: {
          type: "string",
          description: "Public https:// webpage URL to extract.",
        },
        txid: {
          type: "string",
          description: "Optional 64-char hex Nexa txid/txidem.",
        },
        session_token: {
          type: "string",
          description: "Optional prepaid nr_sess_... token.",
        },
      },
    },
  },
  {
    name: "fetch_paid_endpoint",
    description:
      "Call any paid NexaRail endpoint using a 64-char Nexa txid (via X-Payment-TxId or x402 v2 PAYMENT-SIGNATURE) or a prepaid X-NexaRail-Session token.",
    inputSchema: {
      type: "object",
      properties: {
        endpoint: {
          type: "string",
          description: "Paid endpoint path (default /api/v1/data).",
        },
        txid: {
          type: "string",
          description: "Optional 64-char hex Nexa txid/txidem.",
        },
        session_token: {
          type: "string",
          description: "Optional prepaid nr_sess_... token.",
        },
        use_x402_v2_header: {
          type: "boolean",
          description:
            "If true and txid is provided, send standard x402 v2 base64 PAYMENT-SIGNATURE header instead of X-Payment-TxId.",
        },
      },
    },
  },
  {
    name: "register_nexa_whale_webhook",
    description:
      "Register an HTTPS webhook via POST /api/v1/webhooks to receive real-time Nexa whale transfer or OP_GROUP token alerts.",
    inputSchema: {
      type: "object",
      required: ["url"],
      properties: {
        url: {
          type: "string",
          description: "Public HTTPS webhook destination URL.",
        },
        label: {
          type: "string",
          description: "Optional human-readable label for this subscription.",
        },
        min_amount_nexa: {
          type: "number",
          description: "Minimum whale transfer threshold in NEXA (default 1000000).",
        },
        event_type: {
          type: "string",
          enum: ["whale_alert", "token_activity", "all"],
          description: "Event filter (default whale_alert).",
        },
        txid: {
          type: "string",
          description: "Optional 64-char hex Nexa txid/txidem.",
        },
        session_token: {
          type: "string",
          description: "Optional prepaid nr_sess_... token.",
        },
      },
    },
  },
  {
    name: "create_nexarail_session",
    description:
      "Mint a prepaid X-NexaRail-Session bearer pass (POST /api/v1/sessions) from a single on-chain 0-conf Nexa payment (e.g. 1,000 NEXA = 10 calls, 10,000 NEXA = 100 calls, 30-day TTL). Automatically caches the minted token in memory for subsequent MCP tool calls.",
    inputSchema: {
      type: "object",
      required: ["txid"],
      properties: {
        txid: {
          type: "string",
          description: "64-char hex Nexa txid/txidem funding the prepaid session pass.",
        },
        cache_for_mcp: {
          type: "boolean",
          description:
            "If true (default), store the minted session token in memory for automatic reuse across subsequent tool calls.",
        },
      },
    },
  },
  {
    name: "check_nexarail_session",
    description:
      "Free check of prepaid session pricing tiers (no token) or remaining credits & expiry (with token or NEXARAIL_SESSION env var) via GET /api/v1/sessions.",
    inputSchema: {
      type: "object",
      properties: {
        session_token: {
          type: "string",
          description: "Optional nr_sess_... token (defaults to active NEXARAIL_SESSION).",
        },
      },
    },
  },
  {
    name: "list_nexarail_bazaar",
    description:
      "Free discovery of all NexaRail built-in paid endpoints AND community-listed /p/{slug} x402 paywall APIs via GET /api/v1/bazaar.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "verify_nexa_payment",
    description:
      "Zero-fee x402 v2 Facilitator check (POST /api/v1/facilitator/verify or /settle) verifying any 0-conf Nexa transaction to ANY merchant CashAddr via Rostrum.",
    inputSchema: {
      type: "object",
      required: ["txid", "pay_to"],
      properties: {
        txid: {
          type: "string",
          description: "64-char hex Nexa txid/txidem or x402 v2 PAYMENT-SIGNATURE header.",
        },
        pay_to: {
          type: "string",
          description: "Merchant Nexa CashAddr (e.g. nexa:nqtsq5g5...).",
        },
        min_amount_nexa: {
          type: "number",
          description: "Minimum required amount in NEXA (default 100).",
        },
        settle: {
          type: "boolean",
          description: "If true, calls /facilitator/settle to atomically lock (txid, payTo) against replay.",
        },
      },
    },
  },
];

function decodeB64Json(val) {
  if (!val) return null;
  try {
    return JSON.parse(Buffer.from(val, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function buildAuthHeaders({ txid, session_token, use_x402_v2_header } = {}) {
  const headers = {
    Accept: "application/json",
    "User-Agent": "nexarail-mcp/1.0.0",
  };
  const sess = (session_token || "").trim() || (!txid ? activeSessionToken : null);
  if (sess) {
    headers["X-NexaRail-Session"] = sess;
  } else if (txid && txid.trim()) {
    const cleanTx = txid.trim();
    if (use_x402_v2_header) {
      headers["PAYMENT-SIGNATURE"] = Buffer.from(
        JSON.stringify({ x402Version: 2, payload: { txid: cleanTx } }),
        "utf8"
      ).toString("base64");
    } else {
      headers["X-Payment-TxId"] = cleanTx;
    }
  }
  return headers;
}

const SAFE_ENDPOINT_RE = /^\/(api\/|p\/)[a-zA-Z0-9/_?=&.:%-]*$/;

async function callGateway(path, { method = "GET", headers = {}, body } = {}) {
  const finalHeaders = {
    Accept: "application/json",
    "User-Agent": "nexarail-mcp/1.0.0",
    ...headers,
  };
  if (body !== undefined) {
    finalHeaders["Content-Type"] = "application/json";
  }
  const res = await fetch(`${GATEWAY_BASE}${path}`, {
    method,
    headers: finalHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  const paymentRequired = decodeB64Json(res.headers.get("payment-required"));
  const paymentResponse = decodeB64Json(res.headers.get("payment-response"));
  const creditsRemaining = res.headers.get("x-session-credits-remaining");

  return {
    http_status: res.status,
    gateway: GATEWAY_BASE,
    ...(creditsRemaining !== null ? { session_credits_remaining: Number(creditsRemaining) } : {}),
    ...(paymentRequired ? { x402_payment_required: paymentRequired } : {}),
    ...(paymentResponse ? { x402_payment_response: paymentResponse } : {}),
    body: json,
  };
}

async function handleToolCall(name, args = {}) {
  if (name === "get_nexa_public_stats") {
    const suffix = args.refresh ? "?refresh=1" : "";
    return callGateway(`/api/public/stats${suffix}`);
  }

  if (name === "get_nexa_402_invoice") {
    const ep =
      typeof args.endpoint === "string" && SAFE_ENDPOINT_RE.test(args.endpoint)
        ? args.endpoint
        : "/api/v1/data";
    const method =
      ep === "/api/v1/sessions" || ep === "/api/v1/webhooks" || ep === "/api/v1/bazaar"
        ? "POST"
        : "GET";
    return callGateway(ep, { method });
  }

  if (name === "get_nexa_arbitrage") {
    return callGateway("/api/v1/arbitrage", {
      headers: buildAuthHeaders(args),
    });
  }

  if (name === "lookup_nexa_address") {
    const addr = String(args.cashaddr || "").trim();
    if (!addr) throw new Error("cashaddr is required");
    return callGateway(`/api/v1/address/${encodeURIComponent(addr)}`, {
      headers: buildAuthHeaders(args),
    });
  }

  if (name === "extract_web_markdown") {
    const target = String(args.url || "").trim();
    if (!target) throw new Error("url is required");
    return callGateway(`/api/v1/extract?url=${encodeURIComponent(target)}`, {
      headers: buildAuthHeaders(args),
    });
  }

  if (name === "fetch_paid_endpoint") {
    const ep =
      typeof args.endpoint === "string" && SAFE_ENDPOINT_RE.test(args.endpoint)
        ? args.endpoint
        : "/api/v1/data";
    return callGateway(ep, {
      headers: buildAuthHeaders(args),
    });
  }

  if (name === "register_nexa_whale_webhook") {
    const target = String(args.url || "").trim();
    if (!target) throw new Error("url is required");
    return callGateway("/api/v1/webhooks", {
      method: "POST",
      headers: buildAuthHeaders(args),
      body: {
        url: target,
        ...(args.label ? { label: String(args.label) } : {}),
        ...(args.min_amount_nexa ? { min_amount_nexa: Number(args.min_amount_nexa) } : {}),
        ...(args.event_type ? { event_type: String(args.event_type) } : {}),
      },
    });
  }

  if (name === "create_nexarail_session") {
    const txid = String(args.txid || "").trim();
    if (!txid) throw new Error("txid is required");
    const result = await callGateway("/api/v1/sessions", {
      method: "POST",
      headers: { "X-Payment-TxId": txid },
    });
    const minted = result.body?.session?.session_token;
    if (result.http_status === 201 && minted && args.cache_for_mcp !== false) {
      activeSessionToken = minted;
      result.mcp_session_cached = true;
    }
    return result;
  }

  if (name === "check_nexarail_session") {
    const tok = (args.session_token || "").trim() || activeSessionToken;
    const headers = tok ? { "X-NexaRail-Session": tok } : {};
    return callGateway("/api/v1/sessions", { headers });
  }

  if (name === "list_nexarail_bazaar") {
    return callGateway("/api/v1/bazaar");
  }

  if (name === "verify_nexa_payment") {
    const txid = String(args.txid || "").trim();
    const payTo = String(args.pay_to || "").trim();
    if (!txid || !payTo) throw new Error("txid and pay_to are required");
    const ep = args.settle ? "/api/v1/facilitator/settle" : "/api/v1/facilitator/verify";
    return callGateway(ep, {
      method: "POST",
      body: {
        txid,
        payTo,
        minAmountNexa: Number(args.min_amount_nexa) || 100,
      },
    });
  }

  throw new Error(`Unknown tool: ${name}`);
}

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const { id, method, params } = req;

  if (method === "notifications/initialized") return;

  if (method === "initialize") {
    writeMessage({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "nexarail-mcp", version: "1.0.0" },
      },
    });
    return;
  }

  if (method === "tools/list") {
    writeMessage({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    return;
  }

  if (method === "tools/call") {
    try {
      const data = await handleToolCall(params?.name, params?.arguments || {});
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        },
      });
    } catch (err) {
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: err instanceof Error ? err.message : String(err),
              }),
            },
          ],
        },
      });
    }
    return;
  }

  if (id !== undefined) {
    writeMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
});
