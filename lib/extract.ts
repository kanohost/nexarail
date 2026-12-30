import type { WebExtractResult } from "./types";
import { validateWebhookUrl } from "./webhooks";

const MAX_HTML_BYTES = 512_000;
const MAX_MARKDOWN_CHARS = 16_000;

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function validateExtractUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  const baseCheck = validateWebhookUrl(rawUrl);
  if (!baseCheck.ok) {
    return {
      ok: false,
      error: baseCheck.error.replace("Webhook URL", "Target URL"),
    };
  }
  const host = new URL(baseCheck.url).hostname.toLowerCase();
  if (host.includes(":")) {
    return { ok: false, error: "Raw IPv6 addresses are not permitted." };
  }
  return baseCheck;
}

export async function extractWebToMarkdown(
  rawUrl: string
): Promise<WebExtractResult> {
  const start = performance.now();
  const check = validateExtractUrl(rawUrl);
  if (!check.ok) {
    throw new Error(check.error);
  }

  const res = await fetch(check.url, {
    method: "GET",
    redirect: "follow",
    headers: {
      Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
      "User-Agent": "NexaPulse-AIReader/3.0 (+https://nexapulse.kanohost.com)",
    },
    signal: AbortSignal.timeout(7000),
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`Upstream target returned HTTP ${res.status}`);
  }

  const finalUrl = res.url || check.url;
  const finalCheck = validateExtractUrl(finalUrl);
  if (!finalCheck.ok) {
    throw new Error("Redirected to a disallowed host.");
  }

  const rawBody = await res.text();
  const html =
    rawBody.length > MAX_HTML_BYTES ? rawBody.slice(0, MAX_HTML_BYTES) : rawBody;

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : new URL(finalUrl).hostname;

  const descMatch =
    html.match(
      /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["'][^>]*>/i
    ) ||
    html.match(
      /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["'][^>]*>/i
    );
  const description = descMatch ? decodeHtmlEntities(descMatch[1]).trim() : "";

  // Extract unique absolute links before stripping
  const links: Array<{ text: string; href: string }> = [];
  const seenHrefs = new Set<string>();
  const linkRegex = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(linkRegex)) {
    if (links.length >= 20) break;
    const rawHref = match[1].trim();
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:")) {
      continue;
    }
    try {
      const abs = new URL(rawHref, finalUrl).toString();
      if (!abs.startsWith("https://") && !abs.startsWith("http://")) continue;
      if (seenHrefs.has(abs)) continue;
      const text = stripTags(match[2]).slice(0, 120);
      if (!text) continue;
      seenHrefs.add(abs);
      links.push({ text, href: abs });
    } catch {
      // Skip malformed href
    }
  }

  // Isolate <main> or <article> or <body>
  const bodyMatch =
    html.match(/<main[^>]*>([\s\S]*?)<\/main>/i) ||
    html.match(/<article[^>]*>([\s\S]*?)<\/article>/i) ||
    html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  let content = bodyMatch ? bodyMatch[1] : html;

  // Strip non-content blocks
  content = content
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /<(script|style|noscript|svg|iframe|canvas|nav|footer|aside|form)[^>]*>[\s\S]*?<\/\1>/gi,
      "\n"
    )
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (_, inner) => `\n# ${stripTags(inner)}\n\n`)
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_, inner) => `\n## ${stripTags(inner)}\n\n`)
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_, inner) => `\n### ${stripTags(inner)}\n\n`)
    .replace(/<h[4-6][^]*?>([\s\S]*?)<\/h[4-6]>/gi, (_, inner) => `\n#### ${stripTags(inner)}\n\n`)
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => `\n\`\`\`\n${stripTags(inner)}\n\`\`\`\n\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `- ${stripTags(inner)}\n`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|tr|blockquote)>/gi, "\n\n")
    .replace(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
      const txt = stripTags(inner);
      if (!txt) return "";
      try {
        const abs = new URL(href, finalUrl).toString();
        return `[${txt}](${abs})`;
      } catch {
        return txt;
      }
    })
    .replace(/<[^>]+>/g, " ");

  let markdown = decodeHtmlEntities(content)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  let truncated = false;
  if (markdown.length > MAX_MARKDOWN_CHARS) {
    markdown = markdown.slice(0, MAX_MARKDOWN_CHARS) + "\n\n[...truncated]";
    truncated = true;
  }

  const wordCount = markdown ? markdown.split(/\s+/).filter(Boolean).length : 0;

  return {
    url: check.url,
    finalUrl,
    title,
    description,
    wordCount,
    charCount: markdown.length,
    markdown,
    links,
    truncated,
    fetchedAt: new Date().toISOString(),
    latencyMs: Number((performance.now() - start).toFixed(1)),
  };
}
