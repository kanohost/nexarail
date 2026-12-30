# =============================================================================
# NexaPulse — Production Multi-Stage Dockerfile for Bunny.net Magic Containers
# =============================================================================
# Optimized for low memory footprint, fast cold starts, and persistent SQLite
# storage mounted at /app/data.

FROM node:22-alpine AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# -----------------------------------------------------------------------------
# Stage 1: Install dependencies
# -----------------------------------------------------------------------------
FROM base AS deps
RUN apk add --no-cache libc6-compat
COPY package.json package-lock.json ./
RUN npm ci

# -----------------------------------------------------------------------------
# Stage 2: Build standalone Next.js production bundle
# -----------------------------------------------------------------------------
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Provide safe build-time defaults; override with real values at runtime
ENV NODE_ENV=production
ENV LIBSQL_URL=file:/tmp/nexapulse-build.db
RUN npm run build

# -----------------------------------------------------------------------------
# Stage 3: Minimal production runtime image
# -----------------------------------------------------------------------------
FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV LIBSQL_URL=file:/app/data/nexapulse.db

RUN addgroup --system --gid 1001 nodejs \
 && adduser --system --uid 1001 nextjs \
 && mkdir -p /app/data \
 && chown -R nextjs:nodejs /app/data

# Copy Next.js standalone server, static assets, and public AI discovery files
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs

EXPOSE 3000

# Mount /app/data to a Bunny Magic Containers persistent volume for used_txids
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
