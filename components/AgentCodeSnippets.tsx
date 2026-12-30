"use client";

import { useState } from "react";
import { Check, Code2, Copy } from "lucide-react";
import type { PaymentInvoice } from "@/lib/types";

interface AgentCodeSnippetsProps {
  invoice: PaymentInvoice;
}

type SnippetTab = "libnexa" | "curl" | "discovery";

export function AgentCodeSnippets({ invoice }: AgentCodeSnippetsProps) {
  const [activeTab, setActiveTab] = useState<SnippetTab>("libnexa");
  const [copied, setCopied] = useState(false);

  const snippets: Record<SnippetTab, { label: string; lang: string; code: string }> =
    {
      libnexa: {
        label: "AI Agent (libnexa-ts)",
        lang: "typescript",
        code: `import { PrivateKey, TransactionBuilder, UnitUtils } from "libnexa-ts";
import WebSocket from "ws";

const GATEWAY_URL = "https://nexapulse.kanohost.com/api/v1/data";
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

export async function fetchPaidNexaPulse(agentWif: string, utxo: {
  outpoint: string;
  satoshis: number;
  address: string;
}) {
  // 1. Probe gateway to read HTTP 402 invoice dynamically
  const challenge = await fetch(GATEWAY_URL);
  if (challenge.status !== 402) return challenge.json();

  const { payment } = await challenge.json();
  const requiredSats = UnitUtils.parseNEXA(payment.amount_nexa); // ${invoice.amount_nexa} NEXA -> ${invoice.amount_satoshis}n sats

  // 2. Build & sign instant 0-conf NEXA micropayment with libnexa-ts
  const privKey = PrivateKey.fromWIF(agentWif);
  const tx = new TransactionBuilder()
    .from(utxo)
    .to(payment.recipient_address, requiredSats)
    .change(utxo.address)
    .feePerByte(3)
    .sign(privKey)
    .build();

  // 3. Broadcast to Nexa Rostrum & retry immediately (0-conf accepted)
  const txid = await broadcastRawTx(tx.checkedSerialize());
  const paidRes = await fetch(GATEWAY_URL, {
    headers: { "X-Payment-TxId": txid },
  });

  if (!paidRes.ok) throw new Error(\`Gateway rejected payment: \${paidRes.status}\`);
  return paidRes.json();
}`,
      },
      curl: {
        label: "cURL (HTTP 402 Flow)",
        lang: "bash",
        code: `# Step 1: Request the paid endpoint without a txid to receive the HTTP 402 invoice
curl -i https://nexapulse.kanohost.com/api/v1/data

# Expected Response Headers:
# HTTP/1.1 402 Payment Required
# X-Payment-Protocol: ${invoice.payment_protocol}
# X-Payment-Recipient: ${invoice.recipient_address}
# X-Payment-Amount-Nexa: ${invoice.amount_nexa}

# Step 2: Send ${invoice.amount_nexa} NEXA to ${invoice.recipient_address}
# Step 3: Immediately retry with the broadcast txid (0-conf accepted, <1s)
curl -s https://nexapulse.kanohost.com/api/v1/data \\
  -H "X-Payment-TxId: <YOUR_64_CHAR_NEXA_TXID>" | jq .`,
      },
      discovery: {
        label: "Agent Discovery (llms.txt)",
        lang: "bash",
        code: `# Autonomous AI Agents & MCP clients discover pricing and schema automatically:

# 1. Human & LLM-readable protocol guide
curl -s https://nexapulse.kanohost.com/llms.txt

# 2. Machine-readable OpenAPI 3.1 specification (includes HTTP 402 schema)
curl -s https://nexapulse.kanohost.com/openapi.json | jq .paths

# 3. Standard AI Plugin / MCP discovery manifest
curl -s https://nexapulse.kanohost.com/.well-known/ai-plugin.json | jq .`,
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
              Connect an Autonomous AI Agent
            </h2>
            <p className="text-sm text-slate-400">
              Drop-in <code className="font-mono text-xs text-slate-200">libnexa-ts</code>{" "}
              and HTTP 402 client examples for automated settlement.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-white/10 bg-[#090d12] p-0.5">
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
