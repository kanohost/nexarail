"use client";

import { Fragment, useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import type { PaymentInvoice } from "@/lib/types";

interface MicropaymentPlaygroundProps {
  invoice: PaymentInvoice;
  allowDemoTxid: boolean;
  lang?: "en" | "ha";
  onStepChange?: (step: 1 | 2 | 3) => void;
  onPaymentSettled?: () => void;
}

interface PlaygroundResponse {
  status: number;
  statusText: string;
  latencyMs: number;
  endpoint: string;
  headers: Record<string, string>;
  body: unknown;
}

const JSON_TOKEN_REGEX =
  /("(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;

function renderHighlightedJson(data: unknown) {
  const pretty = JSON.stringify(data, null, 2);
  const parts: Array<{ text: string; cls?: string }> = [];
  let lastIndex = 0;

  for (const match of pretty.matchAll(JSON_TOKEN_REGEX)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      parts.push({ text: pretty.slice(lastIndex, idx) });
    }
    const token = match[0];
    let cls = "text-sky-300"; // number
    if (token.startsWith('"')) {
      cls = token.endsWith(":") ? "text-emerald-300" : "text-amber-200";
    } else if (token === "true" || token === "false") {
      cls = "text-emerald-400";
    } else if (token === "null") {
      cls = "text-slate-400";
    }
    parts.push({ text: token, cls });
    lastIndex = idx + token.length;
  }

  if (lastIndex < pretty.length) {
    parts.push({ text: pretty.slice(lastIndex) });
  }

  return parts.map((p, i) =>
    p.cls ? (
      <span key={i} className={p.cls}>
        {p.text}
      </span>
    ) : (
      <Fragment key={i}>{p.text}</Fragment>
    )
  );
}

export function MicropaymentPlayground({
  invoice,
  allowDemoTxid,
  lang = "en",
  onStepChange,
  onPaymentSettled,
}: MicropaymentPlaygroundProps) {
  const [endpoint, setEndpoint] = useState<"/api/v1/data" | "/api/v1/pulse">(
    "/api/v1/data"
  );
  const [txid, setTxid] = useState("");
  const [loadingMode, setLoadingMode] = useState<"challenge" | "verify" | null>(
    null
  );
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [result, setResult] = useState<PlaygroundResponse | null>(null);

  const isHausa = lang === "ha";

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(invoice.recipient_address);
      setCopiedAddr(true);
      setTimeout(() => setCopiedAddr(false), 1800);
    } catch {
      // Ignore clipboard permission errors in non-HTTPS contexts
    }
  };

  const executeRequest = async (
    mode: "challenge" | "verify",
    customTxId?: string
  ) => {
    setLoadingMode(mode);
    onStepChange?.(mode === "verify" ? 2 : 1);
    const start = performance.now();
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      const effectiveTxId = (customTxId ?? txid).trim();
      if (mode === "verify" && effectiveTxId.length > 0) {
        headers["X-Payment-TxId"] = effectiveTxId;
      }

      const res = await fetch(endpoint, {
        method: "GET",
        headers,
        cache: "no-store",
      });
      const latencyMs = Number((performance.now() - start).toFixed(1));
      const body: unknown = await res.json().catch(() => ({
        error: "non_json_response",
      }));

      const interestingHeaders: Record<string, string> = {};
      const headerKeys = [
        "x-payment-protocol",
        "x-payment-chain",
        "x-payment-network",
        "x-payment-recipient",
        "x-payment-amount-nexa",
        "x-payment-verified",
        "x-payment-confirmations",
        "x-cache-age-seconds",
        "www-authenticate",
      ];
      for (const key of headerKeys) {
        const val = res.headers.get(key);
        if (val) interestingHeaders[key] = val;
      }

      setResult({
        status: res.status,
        statusText:
          res.statusText || (res.status === 402 ? "Payment Required" : "OK"),
        latencyMs,
        endpoint,
        headers: interestingHeaders,
        body,
      });

      if (res.status === 200) {
        onStepChange?.(3);
        onPaymentSettled?.();
      } else if (res.status === 402) {
        onStepChange?.(1);
      }
    } catch (err) {
      setResult({
        status: 0,
        statusText: "Network Error",
        latencyMs: Number((performance.now() - start).toFixed(1)),
        endpoint,
        headers: {},
        body: {
          error: "client_fetch_failed",
          message: err instanceof Error ? err.message : String(err),
        },
      });
    } finally {
      setLoadingMode(null);
    }
  };

  const generateDemoTxId = () => {
    const chars = "0123456789abcdef";
    let hex = "";
    for (let i = 0; i < 59; i++) {
      hex += chars[Math.floor(Math.random() * chars.length)];
    }
    setTxid(`demo_${hex}`);
  };

  const statusTone = !result
    ? "text-slate-400 bg-slate-800/70"
    : result.status === 200
      ? "text-emerald-300 bg-emerald-500/15"
      : result.status === 402
        ? "text-amber-300 bg-amber-500/15"
        : "text-rose-300 bg-rose-500/15";

  return (
    <section
      id="micropayment-playground"
      aria-labelledby="playground-heading"
      className="surface-panel rounded-xl p-6"
    >
      <div className="flex flex-col gap-3 border-b border-white/[0.07] pb-5 md:flex-row md:items-center md:justify-between">
        <div>
          <h2
            id="playground-heading"
            className="font-display text-lg font-semibold tracking-tight text-slate-100"
          >
            {isHausa
              ? "Wurin Gwada Biyan HTTP 402 Kai Tsaye"
              : "Interactive HTTP 402 Micropayment Playground"}
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            {isHausa
              ? "Duba takardar biyan 402 ko sanya Nexa txid/txidem don tabbatarwa cikin daƙiƙa 1."
              : "Inspect the live x402-nexa-0conf invoice or submit a Nexa txid/txidem for instant Rostrum 0-conf verification."}
          </p>
        </div>

        <div className="flex items-center gap-2 self-start md:self-auto">
          <span className="text-xs font-medium text-slate-400">Endpoint:</span>
          <div className="inline-flex rounded-lg border border-white/10 bg-[#090d12] p-0.5">
            {(["/api/v1/data", "/api/v1/pulse"] as const).map((route) => (
              <button
                key={route}
                type="button"
                id={`endpoint-toggle-${route.replace(/\//g, "-")}`}
                onClick={() => setEndpoint(route)}
                className={`rounded-md px-2.5 py-1 font-mono text-xs transition-colors ${
                  endpoint === route
                    ? "bg-white/10 text-slate-100"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {route}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-5 grid gap-6 lg:grid-cols-12">
        {/* Left column: Invoice + Form */}
        <div className="space-y-4 lg:col-span-5">
          <div className="surface-inset rounded-lg p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Active Invoice
              </span>
              <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-300">
                {invoice.payment_protocol}
              </span>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
              <div>
                <div className="text-slate-500">Required Amount</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100 tabular-nums">
                  {invoice.amount_nexa} NEXA
                  <span className="ml-1.5 text-[11px] font-normal text-slate-400">
                    ({invoice.amount_satoshis.toLocaleString()} sats)
                  </span>
                </div>
              </div>
              <div>
                <div className="text-slate-500">Verification</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-400">
                  0-conf (&lt;1s)
                </div>
              </div>
            </div>

            <div className="mt-3 border-t border-white/[0.06] pt-3">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Merchant CashAddr ({invoice.network})</span>
                <button
                  type="button"
                  id="copy-merchant-address-btn"
                  onClick={copyAddress}
                  className="inline-flex items-center gap-1 text-emerald-300 transition-colors hover:text-emerald-200"
                >
                  {copiedAddr ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      {isHausa ? "An Kwafi" : "Copied"}
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      {isHausa ? "Kwafi" : "Copy"}
                    </>
                  )}
                </button>
              </div>
              <p className="mt-1 break-all rounded bg-black/40 px-2.5 py-2 font-mono text-xs text-slate-200 select-all">
                {invoice.recipient_address}
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <label
              htmlFor="nexa-txid-input"
              className="block text-xs font-medium text-slate-300"
            >
              Nexa Transaction ID (
              <code className="font-mono text-slate-400">X-Payment-TxId</code>)
            </label>
            <input
              id="nexa-txid-input"
              type="text"
              value={txid}
              onChange={(e) => setTxid(e.target.value)}
              placeholder="Paste 64-char hex txid or txidem..."
              spellCheck={false}
              autoComplete="off"
              className="w-full rounded-lg border border-white/10 bg-[#090d12] px-3.5 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
            />

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                id="trigger-402-challenge-btn"
                disabled={loadingMode !== null}
                onClick={() => executeRequest("challenge")}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3.5 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.08] disabled:opacity-50"
              >
                {loadingMode === "challenge" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Terminal className="h-3.5 w-3.5 text-amber-400" />
                )}
                {isHausa ? "1. Nemi Takardar 402" : "1. Request 402 Invoice"}
              </button>

              <button
                type="button"
                id="verify-nexa-txid-btn"
                disabled={loadingMode !== null || txid.trim().length === 0}
                onClick={() => executeRequest("verify")}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3.5 py-2.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {loadingMode === "verify" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                {isHausa ? "2. Tabbatar & Buɗe Bayani" : "2. Verify & Unlock Data"}
              </button>
            </div>

            {allowDemoTxid && (
              <div className="flex items-center justify-between rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
                <span className="flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  Demo sandbox enabled in .env
                </span>
                <button
                  type="button"
                  id="generate-demo-txid-btn"
                  onClick={generateDemoTxId}
                  className="font-mono text-[11px] font-medium text-amber-300 underline underline-offset-2 hover:text-amber-200"
                >
                  Generate Demo TxId
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right column: Live HTTP Response Inspector */}
        <div className="surface-inset flex min-h-[320px] flex-col rounded-lg lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-2.5">
            <div className="flex items-center gap-2 font-mono text-xs">
              <span className="text-emerald-400">GET</span>
              <span className="text-slate-200">{result?.endpoint ?? endpoint}</span>
            </div>

            <div className="flex items-center gap-2.5">
              {result && (
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {result.latencyMs} ms
                </span>
              )}
              <span
                id="playground-http-status"
                className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-xs font-medium ${statusTone}`}
              >
                {result ? (
                  <>
                    {result.status === 200 ? (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    ) : (
                      <ShieldAlert className="h-3.5 w-3.5" />
                    )}
                    HTTP {result.status} {result.statusText}
                  </>
                ) : (
                  "Ready"
                )}
              </span>
            </div>
          </div>

          {result && Object.keys(result.headers).length > 0 && (
            <div className="border-b border-white/[0.06] bg-black/30 px-4 py-2.5 font-mono text-[11px]">
              <div className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
                Response Payment Headers
              </div>
              <div className="space-y-0.5">
                {Object.entries(result.headers).map(([key, val]) => (
                  <div key={key} className="break-all">
                    <span className="text-emerald-400">{key}:</span>{" "}
                    <span className="text-amber-200/90">{val}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="max-h-[420px] flex-1 overflow-auto p-4">
            {result ? (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-200">
                {renderHighlightedJson(result.body)}
              </pre>
            ) : (
              <div className="flex h-full min-h-[210px] flex-col items-center justify-center text-center">
                <p className="font-mono text-xs text-slate-400">
                  {isHausa ? (
                    <>
                      Danna{" "}
                      <span className="text-slate-200">1. Nemi Takardar 402</span>{" "}
                      don ganin takardar biyan HTTP 402 kai tsaye.
                    </>
                  ) : (
                    <>
                      Click{" "}
                      <span className="text-slate-200">1. Request 402 Invoice</span>{" "}
                      to inspect the live HTTP 402 Payment Required handshake.
                    </>
                  )}
                </p>
                <p className="mt-1.5 max-w-md text-xs text-slate-500">
                  After sending {invoice.amount_nexa} NEXA from Wally Wallet,
                  Otoplo, or an autonomous agent, paste the txid or txidem to
                  unlock the cached JSON stream in under 1 second.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
