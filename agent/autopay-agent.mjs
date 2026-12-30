#!/usr/bin/env node
/**
 * NexaPulse Autonomous HTTP 402 AI Agent (libnexa-ts + Rostrum 0-Conf)
 *
 * Demonstrates full autonomous machine-to-machine payment:
 *   1. Discovers service capabilities via /llms.txt
 *   2. Calls GET /api/v1/data and parses HTTP 402 invoice
 *   3. Queries Rostrum for unspent UTXOs belonging to NEXA_AGENT_WIF
 *   4. Builds & signs a Nexa transaction via libnexa-ts TransactionBuilder
 *   5. Broadcasts via Rostrum (blockchain.transaction.broadcast)
 *   6. Retries GET /api/v1/data with X-Payment-TxId (instant 0-conf)
 *
 * Usage:
 *   node agent/autopay-agent.mjs --dry-run
 *   NEXA_AGENT_WIF="<wif>" node agent/autopay-agent.mjs
 */

import WebSocket from "ws";
import { Address, PrivateKey, TransactionBuilder, UnitUtils } from "libnexa-ts";

const GATEWAY_BASE = (
  process.env.NEXAPULSE_URL || "https://nexarail.kanohost.uk"
).replace(/\/+$/, "");
const ROSTRUM_WSS =
  process.env.NEXA_ROSTRUM_WSS || "wss://electrum.nexa.org:20004";
const DRY_RUN = process.argv.includes("--dry-run");

function rostrumRpc(method, params = [], timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(ROSTRUM_WSS, { handshakeTimeout: 5000 });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`Rostrum timeout calling ${method}`));
    }, timeoutMs);

    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 0,
          method: "server.version",
          params: ["NexaPulse-AutoPay-Agent/1.0", "1.4.3"],
        })
      );
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
    });

    ws.on("message", (raw) => {
      const lines = raw
        .toString("utf8")
        .split("\n")
        .filter((l) => l.trim().length > 0);
      for (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.id !== 1) continue;
        clearTimeout(timer);
        ws.close();
        if (msg.error) {
          reject(new Error(`Rostrum RPC error (${msg.error.code}): ${msg.error.message}`));
        } else {
          resolve(msg.result);
        }
      }
    });

    ws.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function run() {
  console.log(`\n[1/5] Discovering gateway at ${GATEWAY_BASE}/llms.txt ...`);
  const llmsRes = await fetch(`${GATEWAY_BASE}/llms.txt`);
  if (!llmsRes.ok) {
    throw new Error(`Discovery failed (${llmsRes.status})`);
  }
  const llmsText = await llmsRes.text();
  console.log(`      Discovered ${llmsText.split("\n")[0]}`);

  console.log(`[2/5] Probing paid endpoint ${GATEWAY_BASE}/api/v1/data ...`);
  const challengeRes = await fetch(`${GATEWAY_BASE}/api/v1/data`, {
    headers: { Accept: "application/json" },
  });

  if (challengeRes.status !== 402) {
    console.log(`      Gateway returned HTTP ${challengeRes.status} (no payment required).`);
    console.log(await challengeRes.json());
    return;
  }

  const invoicePayload = await challengeRes.json();
  const invoice = invoicePayload.payment;
  const requiredSats = UnitUtils.parseNEXA(String(invoice.amount_nexa));
  console.log(
    `      HTTP 402 Invoice received: pay ${invoice.amount_nexa} NEXA (${requiredSats} sats) to ${invoice.recipient_address}`
  );

  if (!Address.isValid(invoice.recipient_address, invoice.network)) {
    throw new Error(`Merchant address failed libnexa-ts validation: ${invoice.recipient_address}`);
  }

  const wif = process.env.NEXA_AGENT_WIF?.trim();
  if (DRY_RUN || !wif) {
    const ephemeral = new PrivateKey();
    const demoAddr = ephemeral.toAddress().toString();
    const sampleTx = new TransactionBuilder()
      .from({
        outpoint: "ab".repeat(32),
        satoshis: Number(requiredSats + 5_000n),
        address: demoAddr,
      })
      .to(invoice.recipient_address, requiredSats)
      .change(demoAddr)
      .feePerByte(3)
      .sign(ephemeral)
      .build();

    console.log(`[3/5] DRY-RUN signed transaction built with libnexa-ts (not broadcast):`);
    console.log(`      Agent Address : ${demoAddr}`);
    console.log(`      Merchant Addr : ${invoice.recipient_address}`);
    console.log(`      Amount        : ${invoice.amount_nexa} NEXA (${requiredSats} satoshis)`);
    console.log(`      Simulated txid: ${sampleTx.id}`);
    console.log(`      Raw Tx Size   : ${sampleTx.checkedSerialize().length / 2} bytes`);
    console.log(
      `\nTo settle for real, set NEXA_AGENT_WIF="<your_funded_wif>" and run without --dry-run.`
    );
    return;
  }

  const privKey = PrivateKey.fromWIF(wif);
  const agentAddress = privKey.toAddress().toString();
  console.log(`[3/5] Fetching UTXOs for agent wallet ${agentAddress} via Rostrum ...`);

  const utxos = await rostrumRpc("blockchain.address.listunspent", [
    agentAddress,
    "exclude_tokens",
  ]);

  if (!Array.isArray(utxos) || utxos.length === 0) {
    throw new Error(`Agent wallet ${agentAddress} has 0 spendable NEXA UTXOs.`);
  }

  const feeBufferSats = 1_500n;
  const targetSats = requiredSats + feeBufferSats;
  let accumulated = 0n;
  const selected = [];

  for (const u of utxos) {
    if (!u.outpoint_hash || typeof u.value !== "number") continue;
    selected.push({
      outpoint: u.outpoint_hash,
      satoshis: u.value,
      address: agentAddress,
    });
    accumulated += BigInt(u.value);
    if (accumulated >= targetSats) break;
  }

  if (accumulated < targetSats) {
    throw new Error(
      `Insufficient agent balance: have ${UnitUtils.formatNEXA(accumulated)} NEXA, need ${UnitUtils.formatNEXA(targetSats)} NEXA (including fee).`
    );
  }

  console.log(
    `[4/5] Building, signing & broadcasting ${invoice.amount_nexa} NEXA payment via libnexa-ts ...`
  );
  const tx = new TransactionBuilder()
    .from(selected)
    .to(invoice.recipient_address, requiredSats)
    .change(agentAddress)
    .feePerByte(3)
    .sign(privKey)
    .build();

  const rawHex = tx.checkedSerialize();
  const broadcastTxId = await rostrumRpc("blockchain.transaction.broadcast", [rawHex]);
  console.log(`      Broadcast successful! txid=${broadcastTxId}`);

  console.log(`[5/5] Retrying ${GATEWAY_BASE}/api/v1/data with X-Payment-TxId (0-conf) ...`);
  const paidRes = await fetch(`${GATEWAY_BASE}/api/v1/data`, {
    headers: {
      Accept: "application/json",
      "X-Payment-TxId": String(broadcastTxId),
    },
  });
  const paidBody = await paidRes.json();
  if (!paidRes.ok) {
    throw new Error(`Gateway returned HTTP ${paidRes.status}: ${JSON.stringify(paidBody)}`);
  }

  console.log(`\nSETTLEMENT SUCCEEDED (HTTP 200 OK):`);
  console.log(JSON.stringify(paidBody.payment_receipt, null, 2));
  console.log(`\nMarket Snapshot:`, {
    nexaPriceUsd: paidBody.data.market.priceUsd,
    arbSpreadPct: paidBody.data.arbitrage?.grossSpreadPct ?? 0,
    blockHeight: paidBody.data.network.blockHeight,
    topWhaleNexa: paidBody.data.whales?.[0]?.amountNexa,
  });
}

run().catch((err) => {
  console.error("Agent error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
