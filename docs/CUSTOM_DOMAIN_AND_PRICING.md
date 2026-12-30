# Custom Domain & Pricing Strategy Guide — NexaPulse

## 1. Switching from `nexapulse.kanohost.com` to Your Own Domain (2 Minutes)

### Option A: Cloudflare Workers + D1 (Recommended — $0 Free Tier)
Once you register your domain (e.g., `nexapulse.io` or `nexapulse.xyz`) and add its nameservers to your Cloudflare account:
1. Open **Cloudflare Dashboard → Workers & Pages → `nexapulse` → Settings → Domains & Routes → Add Custom Domain**.
2. Enter `nexapulse.io` (and/or `api.nexapulse.io`). Cloudflare automatically creates the DNS record and issues an HTTPS TLS certificate in ~15 seconds.
3. Update the `NEXT_PUBLIC_BASE_URL` Worker variable to `https://nexapulse.io`.
4. Your existing **Cloudflare D1 (`nexapulse-db`)** `used_txids` replay ledger and `market_cache` carry over seamlessly with zero downtime.

### Option B: Bunny.net Magic Containers (Global Anycast Node.js Container)
Once billing/balance is enabled on your Bunny.net account:
1. Connect the GitHub repo `kanohost/nexapulse` (or push via `bunny apps deploy` using the included `Dockerfile` and `bunny.jsonc`).
2. Set environment variables in Bunny Magic Containers:
   - `MERCHANT_NEXA_ADDRESS=nexa:nqtsq5g5dcezhp8xr23zphr9vqjklfpnzwzcfpe5mdkl43rm`
   - `NEXA_PAYMENT_AMOUNT=100`
   - `NEXT_PUBLIC_BASE_URL=https://nexapulse.io`
   - `LIBSQL_URL=file:/app/data/nexapulse.db` (attach a persistent volume at `/app/data`)
3. Add your custom domain to the container's Pull Zone and click **Load Free Certificate**.
4. In Cloudflare DNS, add a `CNAME` record pointing to the Bunny Pull Zone hostname with **DNS Only (grey cloud)** for fast Airtel/MTN routing in Nigeria.

---

## 2. API Pricing Strategy (`NEXA_PAYMENT_AMOUNT` vs Dynamic USD)

| Tier / Use Case | Suggested Price | Approx USD Value | Approx NGN Value |
| --- | --- | --- | --- |
| **Test / Developer Tier (Current)** | `100 NEXA` | ~$0.000037 | ~₦0.05 |
| **High-Frequency AI Agent Tier** | `1,000 NEXA` | ~$0.00037 | ~₦0.53 |
| **Institutional / Whale Alert Feed** | `10,000 NEXA` | ~$0.0037 | ~₦5.30 |
| **Dynamic USD-Pegged Mode** | Set `NEXA_DYNAMIC_USD_PRICE=0.001` | $0.001 fixed | Auto-adjusts NEXA amount as spot price changes |

> **Tip:** Start at `100 NEXA` during early adoption so any AI Agent developer can run 1,000+ test calls for pennies, then increase to `1,000`–`10,000 NEXA` (or enable `NEXA_DYNAMIC_USD_PRICE`) once daily API volume grows.
