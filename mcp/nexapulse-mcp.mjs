#!/usr/bin/env node
/**
 * NexaPulse Model Context Protocol (MCP) Server (stdio JSON-RPC 2.0)
 *
 * Lets Claude Desktop, Cursor, Antigravity, and autonomous AI Agents discover
 * and query NexaPulse telemetry, inspect HTTP 402 invoices, verify NEXA txids,
 * or autonomously pay via libnexa-ts + Rostrum (0-conf).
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
      "Fetch free cached Nexa market price (USD/NGN), live Rostrum chain/mempool stats, Nigerian USD/NGN P2P FX benchmarks, and live on-chain whale alerts from NexaPulse.",
    inputSchema: {
      type: "object",
      properties: {
        refresh: {
          type: "boolean",
          description: "Force refresh the 5-minute cache if true.",
        },
      },
    },
  },
  {
    name: "get_nexa_402_invoice",
    description:
      "Probe NexaPulse /api/v1/data without payment to retrieve the live HTTP 402 x402-nexa-0conf invoice (merchant CashAddr, required NEXA/satoshis, and protocol headers).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "fetch_paid_nexa_pulse",
    description:
      "Submit a 64-character Nexa transaction ID (txid or txidem) via X-Payment-TxId to NexaPulse /api/v1/data for instant 0-conf verification and return the paid dataset + receipt.",
    inputSchema: {
      type: "object",
      required: ["txid"],
      properties: {
        txid: {
          type: "string",
          description: "64-character hex Nexa txid or txidem paying the 402 invoice.",
        },
      },
    },
  },
  {
    name: "autopay_nexa_pulse",
    description:
      "Autonomously settle the HTTP 402 NexaPulse invoice on Nexa mainnet using NEXA_AGENT_WIF + libnexa-ts + Rostrum broadcast, then return the verified 200 OK dataset.",
    inputSchema: {
      type: "object",
      properties: {
        dry_run: {
          type: "boolean",
          description: "If true, build & validate the transaction without broadcasting.",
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
          params: ["NexaPulse-MCP/1.0", "1.4.3"],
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

async function handleToolCall(name, args = {}) {
  if (name === "get_nexa_public_stats") {
    const url = args.refresh
      ? `${GATEWAY_BASE}/api/public/stats?refresh=1`
      : `${GATEWAY_BASE}/api/public/stats`;
    const res = await fetch(url);
    return { status: res.status, data: await res.json() };
  }

  if (name === "get_nexa_402_invoice") {
    const res = await fetch(`${GATEWAY_BASE}/api/v1/data`);
    return {
      status: res.status,
      headers: {
        "x-payment-protocol": res.headers.get("x-payment-protocol"),
        "x-payment-recipient": res.headers.get("x-payment-recipient"),
        "x-payment-amount-nexa": res.headers.get("x-payment-amount-nexa"),
      },
      body: await res.json(),
    };
  }

  if (name === "fetch_paid_nexa_pulse") {
    const txid = String(args.txid || "").trim();
    const res = await fetch(`${GATEWAY_BASE}/api/v1/data`, {
      headers: { "X-Payment-TxId": txid },
    });
    return { status: res.status, body: await res.json() };
  }

  if (name === "autopay_nexa_pulse") {
    const challenge = await fetch(`${GATEWAY_BASE}/api/v1/data`);
    const challengeBody = await challenge.json();
    if (challenge.status !== 402) return { status: challenge.status, body: challengeBody };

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
    const paidRes = await fetch(`${GATEWAY_BASE}/api/v1/data`, {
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
          serverInfo: { name: "nexapulse-mcp", version: "1.0.0" },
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
