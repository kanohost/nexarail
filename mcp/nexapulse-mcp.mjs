#!/usr/bin/env node
/**
 * NexaPulse Model Context Protocol (MCP) Server v3 (stdio JSON-RPC 2.0)
 *
 * Exposes NexaPulse Global Layer-1 Intelligence & AI Agent Power-Tools
 * (market, whales, mempool, tokens, multi-exchange arbitrage, address lookup,
 * and SSRF-safe Web-to-Markdown extraction) with HTTP 402 (x402-nexa-0conf).
 */

import readline from "node:readline";
import WebSocket from "ws";
import { PrivateKey, TransactionBuilder, UnitUtils } from "libnexa-ts";

const GATEWAY_BASE = (
  process.env.NEXAPULSE_URL || "https://nexapulse.kanohost.com"
).replace(/\/+$/, "");
const ROSTRUM_WSS =
  process.env.NEXA_ROSTRUM_WSS || "wss://electrum.nexa.org:20004";

const TOOLS = [
  {
    name: "get_nexa_public_stats",
    description:
      "Fetch free cached global Nexa market stats (USD/BTC), live Rostrum block throughput, mempool telemetry, on-chain whales, native token scanner, and multi-exchange arbitrage spreads.",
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
      "Probe any paid NexaPulse endpoint without payment to retrieve the live HTTP 402 x402-nexa-0conf invoice (merchant CashAddr, required NEXA/USD, and headers).",
    inputSchema: {
      type: "object",
      properties: {
        endpoint: {
          type: "string",
          description:
            "Endpoint path (default /api/v1/data). Examples: /api/v1/pulse, /api/v1/mempool, /api/v1/tokens, /api/v1/arbitrage.",
        },
      },
    },
  },
  {
    name: "get_nexa_arbitrage",
    description:
      "Fetch live multi-exchange NEXA/USDT order-book quotes (MEXC, NonKYC, Biconomy) and cross-exchange arbitrage spreads from /api/v1/arbitrage.",
    inputSchema: {
      type: "object",
      properties: {
        txid: {
          type: "string",
          description:
            "Optional 64-char hex Nexa txid/txidem. Omit to inspect the HTTP 402 invoice.",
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
          description:
            "Optional 64-char hex Nexa txid/txidem paying the 402 invoice.",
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
          description:
            "Optional 64-char hex Nexa txid/txidem paying the 402 invoice.",
        },
      },
    },
  },
  {
    name: "fetch_paid_endpoint",
    description:
      "Submit a 64-character Nexa transaction ID (txid or txidem) via X-Payment-TxId to any paid NexaPulse endpoint for instant 0-conf verification.",
    inputSchema: {
      type: "object",
      required: ["txid"],
      properties: {
        endpoint: {
          type: "string",
          description: "Paid endpoint path (default /api/v1/data).",
        },
        txid: {
          type: "string",
          description: "64-character hex Nexa txid or txidem.",
        },
      },
    },
  },
  {
    name: "autopay_nexa_endpoint",
    description:
      "Autonomously settle an HTTP 402 NexaPulse invoice on Nexa mainnet using NEXA_AGENT_WIF + libnexa-ts + Rostrum broadcast, then return the verified 200 OK JSON payload.",
    inputSchema: {
      type: "object",
      properties: {
        endpoint: {
          type: "string",
          description: "Target paid endpoint path (default /api/v1/data).",
        },
        dry_run: {
          type: "boolean",
          description: "If true, inspect invoice without broadcasting payment.",
        },
      },
    },
  },
];

function rostrumRpc(method, params = [], timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(ROSTRUM_WSS, { handshakeTimeout: 5000 });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`Rostrum timeout on ${method}`));
    }, timeoutMs);

    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 0,
          method: "server.version",
          params: ["NexaPulse-MCP/3.0", "1.4.3"],
        })
      );
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
    });

    ws.on("message", (raw) => {
      for (const line of raw.toString("utf8").split("\n")) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id !== 1) continue;
        clearTimeout(timer);
        ws.close();
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });

    ws.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function normalizeEndpoint(ep) {
  const raw = String(ep || "/api/v1/data").trim();
  return raw.startsWith("/") ? raw : `/${raw}`;
}

async function fetchWithOptionalTxid(path, txid) {
  const headers = { Accept: "application/json" };
  if (txid && String(txid).trim()) {
    headers["X-Payment-TxId"] = String(txid).trim();
  }
  const res = await fetch(`${GATEWAY_BASE}${path}`, { headers });
  return {
    status: res.status,
    headers: {
      "x-payment-protocol": res.headers.get("x-payment-protocol"),
      "x-payment-recipient": res.headers.get("x-payment-recipient"),
      "x-payment-amount-nexa": res.headers.get("x-payment-amount-nexa"),
      "x-payment-amount-usd": res.headers.get("x-payment-amount-usd"),
      "x-payment-verified": res.headers.get("x-payment-verified"),
    },
    body: await res.json().catch(() => ({ error: "non_json_response" })),
  };
}

async function handleToolCall(name, args = {}) {
  if (name === "get_nexa_public_stats") {
    const url = args.refresh
      ? `${GATEWAY_BASE}/api/public/stats?refresh=1`
      : `${GATEWAY_BASE}/api/public/stats`;
    const res = await fetch(url);
    return { status: res.status, data: await res.json() };
  }

  if (name === "get_nexa_402_invoice") {
    return fetchWithOptionalTxid(normalizeEndpoint(args.endpoint), null);
  }

  if (name === "get_nexa_arbitrage") {
    return fetchWithOptionalTxid("/api/v1/arbitrage", args.txid);
  }

  if (name === "lookup_nexa_address") {
    const addr = encodeURIComponent(String(args.cashaddr || "").trim());
    return fetchWithOptionalTxid(`/api/v1/address/${addr}`, args.txid);
  }

  if (name === "extract_web_markdown") {
    const target = encodeURIComponent(String(args.url || "").trim());
    return fetchWithOptionalTxid(`/api/v1/extract?url=${target}`, args.txid);
  }

  if (name === "fetch_paid_endpoint") {
    return fetchWithOptionalTxid(normalizeEndpoint(args.endpoint), args.txid);
  }

  if (name === "autopay_nexa_endpoint") {
    const ep = normalizeEndpoint(args.endpoint);
    const challenge = await fetch(`${GATEWAY_BASE}${ep}`);
    const challengeBody = await challenge.json();
    if (challenge.status !== 402) {
      return { status: challenge.status, body: challengeBody };
    }

    const inv = challengeBody.payment;
    const reqSats = UnitUtils.parseNEXA(String(inv.amount_nexa));
    const wif = process.env.NEXA_AGENT_WIF?.trim();

    if (args.dry_run || !wif) {
      return {
        dry_run: true,
        message: wif
          ? "Dry run succeeded — invoice parsed and ready to pay."
          : "NEXA_AGENT_WIF not configured in MCP server env. Showing live 402 invoice.",
        invoice: inv,
      };
    }

    const privKey = PrivateKey.fromWIF(wif);
    const agentAddr = privKey.toAddress().toString();
    const utxos = await rostrumRpc("blockchain.address.listunspent", [
      agentAddr,
      "exclude_tokens",
    ]);

    const target = reqSats + 1_500n;
    let total = 0n;
    const inputs = [];
    for (const u of utxos || []) {
      inputs.push({ outpoint: u.outpoint_hash, satoshis: u.value, address: agentAddr });
      total += BigInt(u.value);
      if (total >= target) break;
    }
    if (total < target) {
      throw new Error(`Insufficient balance in ${agentAddr}`);
    }

    const tx = new TransactionBuilder()
      .from(inputs)
      .to(inv.recipient_address, reqSats)
      .change(agentAddr)
      .feePerByte(3)
      .sign(privKey)
      .build();

    const txid = await rostrumRpc("blockchain.transaction.broadcast", [
      tx.checkedSerialize(),
    ]);
    const paidRes = await fetch(`${GATEWAY_BASE}${ep}`, {
      headers: { "X-Payment-TxId": String(txid) },
    });
    return { status: paidRes.status, txid, body: await paidRes.json() };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }

  const { id, method, params } = req;
  try {
    if (method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "nexapulse-mcp", version: "3.0.0" },
        },
      });
      return;
    }

    if (method === "notifications/initialized") {
      return;
    }

    if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }

    if (method === "tools/call") {
      const output = await handleToolCall(params?.name, params?.arguments);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
        },
      });
      return;
    }

    if (id !== undefined) {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (id !== undefined) {
      send({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
});
