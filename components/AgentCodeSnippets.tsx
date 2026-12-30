"use client";

import { useState } from "react";
import { Check, Code2, Copy } from "lucide-react";
import type { PaymentInvoice } from "@/lib/types";

interface AgentCodeSnippetsProps {
  invoice: PaymentInvoice;
}

type SnippetTab = "libnexa" | "curl" | "webhook" | "mcp";

export function AgentCodeSnippets({ invoice }: AgentCodeSnippetsProps) {
  const [activeTab, setActiveTab] = useState<SnippetTab>("libnexa");
  const [copied, setCopied] = useState(false);

  const snippets: Record<SnippetTab, { label: string; lang: string; code: string }> =
    {
      libnexa: {
        label: "libnexa-ts Agent",
        lang: "typescript",
        code: `import { PrivateKey, TransactionBuilder, UnitUtils } from "libnexa-ts";
import WebSocket from "ws";

const GATEWAY_URL = "https://nexapulse.kanohost.com/api/v1/mempool";
const ROSTRUM_WSS = "wss://electrum.nexa.org:20004";

async function broadcastRawTx(rawHex: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(ROSTRUM_WSS);
    ws.on("open", () => {
      ws.send(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "blockchain.transaction.broadcast",
        params: [rawHex],
      }));
    });
    ws.on("message", (msg) => {
      const parsed = JSON.parse(msg.toString());
      ws.close();
      if (parsed.error) reject(new Error(parsed.error.message));
      else resolve(parsed.result as string);
    });
    ws.on("error", reject);
  });
}

export async function fetchPaidNexaIntel(agentWif: string, utxo: {
  outpoint: string;
  satoshis: number;
  address: string;
}) {
  // 1. Read HTTP 402 invoice dynamically (supports fixed NEXA or USD-pegged pricing)
  const challenge = await fetch(GATEWAY_URL);
  if (challenge.status !== 402) return challenge.json();

  const { payment } = await challenge.json();
  const requiredSats = UnitUtils.parseNEXA(payment.amount_nexa);

  // 2. Build & sign instant 0-conf NEXA micropayment with libnexa-ts
  const privKey = PrivateKey.fromWIF(agentWif);
  const tx = new TransactionBuilder()
    .from(utxo)
    .to(payment.recipient_address, requiredSats)
    .change(utxo.address)
    .feePerByte(3)
    .sign(privKey)
    .build();

  // 3. Broadcast to Rostrum & retry immediately (0-conf accepted, <1s)
  const txid = await broadcastRawTx(tx.checkedSerialize());
  const paidRes = await fetch(GATEWAY_URL, {
    headers: { "X-Payment-TxId": txid },
  });

  if (!paidRes.ok) throw new Error(\`Gateway rejected payment: \${paidRes.status}\`);
  return paidRes.json();
}`,
      },
      curl: {
        label: "cURL 402",
        lang: "bash",
        code: `# 1. Probe any paid NexaPulse v3 endpoint to get the HTTP 402 invoice
curl -i https://nexapulse.kanohost.com/api/v1/arbitrage

# Paid endpoints (all x402-nexa-0conf, 0-conf accepted):
#   GET  /api/v1/data                 (full global snapshot)
#   GET  /api/v1/pulse                (compact USD/BTC + block tip)
#   GET  /api/v1/mempool              (mempool sniper & block throughput)
#   GET  /api/v1/tokens               (live OP_GROUP / NFT scanner)
#   GET  /api/v1/arbitrage            (multi-exchange MEXC/NonKYC spreads)
#   GET  /api/v1/address/{cashaddr}   (live balance, UTXOs, tokens & history)
#   GET  /api/v1/extract?url=https://...  (SSRF-safe Web-to-Markdown AI reader)
#   POST /api/v1/webhooks             (HTTPS whale/token alert subscription)

# 2. Pay ${invoice.amount_nexa} NEXA (~$${invoice.amount_usd_estimate.toFixed(6)} USD) to:
#    ${invoice.recipient_address}

# 3. Retry immediately with the broadcast txid/txidem (<1s):
curl -s "https://nexapulse.kanohost.com/api/v1/extract?url=https://nexa.org" \\
  -H "X-Payment-TxId: <YOUR_64_CHAR_NEXA_TXID>" | jq .`,
      },
      webhook: {
        label: "Webhook POST",
        lang: "bash",
        code: `# Subscribe an HTTPS endpoint to live Nexa whale & token alerts (x402-gated)
curl -X POST https://nexapulse.kanohost.com/api/v1/webhooks \\
  -H "Content-Type: application/json" \\
  -H "X-Payment-TxId: <YOUR_64_CHAR_NEXA_TXID>" \\
  -d '{
    "url": "https://your-bot.example/nexa-alerts",
    "label": "Mainnet Whale Monitor",
    "min_amount_nexa": 5000000,
    "event_type": "all"
  }' | jq .

# Inspect public webhook schema & active subscriber count (free)
curl -s https://nexapulse.kanohost.com/api/v1/webhooks | jq .`,
      },
      mcp: {
        label: "MCP Server",
        lang: "json",
        code: `// Add to Claude Desktop, Cursor, or Antigravity MCP config:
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

// Machine-readable AI discovery endpoints:
// - https://nexapulse.kanohost.com/llms.txt
// - https://nexapulse.kanohost.com/openapi.json
// - https://nexapulse.kanohost.com/.well-known/ai-plugin.json`,
      },
    };

  const current = snippets[activeTab];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(current.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <section
      id="agent-integration"
      aria-labelledby="snippets-heading"
      className="surface-panel rounded-xl p-6"
    >
      <div className="flex flex-col gap-3 border-b border-white/[0.07] pb-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-2.5">
          <Code2 className="h-5 w-5 text-emerald-400" />
          <div>
            <h2
              id="snippets-heading"
              className="font-display text-lg font-semibold tracking-tight text-slate-100"
            >
              Autonomous AI Agent &amp; MCP Integration
            </h2>
            <p className="text-sm text-slate-400">
              Drop-in <code className="font-mono text-xs text-slate-200">libnexa-ts</code>{" "}
              auto-payer, cURL 402 flow, webhook subscription API, and MCP config.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap rounded-lg border border-white/10 bg-[#090d12] p-0.5">
            {(Object.keys(snippets) as SnippetTab[]).map((tab) => (
              <button
                key={tab}
                type="button"
                id={`snippet-tab-${tab}`}
                onClick={() => {
                  setActiveTab(tab);
                  setCopied(false);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === tab
                    ? "bg-white/10 text-slate-100"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {snippets[tab].label}
              </button>
            ))}
          </div>

          <button
            type="button"
            id="copy-snippet-btn"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09]"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copy Code
              </>
            )}
          </button>
        </div>
      </div>

      <div className="surface-inset mt-4 overflow-x-auto rounded-lg p-4">
        <pre className="font-mono text-xs leading-relaxed text-slate-200">
          <code>{current.code}</code>
        </pre>
      </div>
    </section>
  );
}
