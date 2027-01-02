export type DataSourceMode = "live" | "degraded" | "fallback";

export interface NexaMarketStats {
  priceUsd: number;
  priceBtc: number;
  change24hPct: number;
  change24hBtcPct: number;
  volume24hUsd: number;
  marketCapUsd: number;
  circulatingSupply: number;
  maxSupply: number;
  source: string;
}

export interface RecentBlockSummary {
  height: number;
  hash: string;
  timeIso: string;
  txCount: number;
  sizeBytes: number;
}

export interface MempoolTelemetry {
  txCount: number;
  txids: string[];
  relayFeeNexaPerKb: number;
  feeHistogram: Array<[number, number]>;
  velocityTxsPerMin: number;
  estimatedConfirmBlocks: number;
}

export interface BlockThroughputStats {
  blocksSampled: number;
  avgBlockTimeSec: number;
  avgTxPerBlock: number;
  txsInWindow: number;
  avgBlockSizeBytes: number;
  totalBytesInWindow: number;
  difficulty: number;
  chainworkPrefix: string;
}

export interface NexaNetworkStats {
  blockHeight: number;
  blockHash: string;
  blockTimeIso: string;
  mempoolTxCount: number;
  estimatedFeeNexaPerKb: number;
  hashrateThs: number;
  difficulty: number;
  avgBlockTimeSec: number;
  avgTxPerBlock: number;
  rostrumNode: string;
  rostrumLatencyMs: number;
  source: string;
}

export interface WhaleAlert {
  txid: string;
  txidem?: string;
  amountNexa: number;
  amountUsd: number;
  sizeBytes?: number;
  direction: "consolidation" | "mempool_0conf" | "whale_transfer" | "mining_payout" | "utxo_flow";
  confirmations: number;
  height?: number;
  timestampIso: string;
  fromLabel: string;
  toLabel: string;
  isLiveOnChain: boolean;
}

export interface TokenActivityItem {
  txid: string;
  tokenIdHex: string;
  groupAddress: string;
  ticker: string;
  name: string;
  decimals: number;
  quantity: string;
  isAuthority: boolean;
  confirmations: number;
  height?: number;
  timestampIso: string;
  documentUrl?: string;
}

export interface TokenFeedSummary {
  scannedBlocks: number;
  scannedTxs: number;
  activeTokenCount: number;
  items: TokenActivityItem[];
  source: string;
}

export interface ExchangeQuote {
  exchange: string;
  pair: string;
  bid: number;
  ask: number;
  last: number;
  spreadPct: number;
  volume24hUsd: number;
  source: string;
}

export interface ArbitrageSummary {
  venues: ExchangeQuote[];
  bestBuy: { exchange: string; ask: number } | null;
  bestSell: { exchange: string; bid: number } | null;
  grossSpreadPct: number;
  profitPer1000Usd: number;
  executable: boolean;
  updatedAt: string;
}

export interface NexaAddressUtxo {
  txHash: string;
  txPos: number;
  outpointHash: string;
  height: number;
  satoshis: number;
  nexa: number;
  hasToken: boolean;
}

export interface NexaAddressIntel {
  address: string;
  balance: {
    confirmedSatoshis: number;
    unconfirmedSatoshis: number;
    confirmedNexa: number;
    unconfirmedNexa: number;
    totalNexa: number;
    valueUsd: number;
  };
  utxoCount: number;
  utxos: NexaAddressUtxo[];
  tokenBalances: {
    confirmed: Record<string, number | string>;
    unconfirmed: Record<string, number | string>;
  };
  txCount: number;
  recentHistory: Array<{ txHash: string; height: number }>;
  rostrumServer: string;
  latencyMs: number;
}

export interface WebExtractResult {
  url: string;
  finalUrl: string;
  title: string;
  description: string;
  wordCount: number;
  charCount: number;
  markdown: string;
  links: Array<{ text: string; href: string }>;
  truncated: boolean;
  fetchedAt: string;
  latencyMs: number;
}

export interface CacheMetadata {
  cachedAt: string;
  expiresAt: string;
  ttlSeconds: number;
  ageSeconds: number;
  refreshCount: number;
  mode: DataSourceMode;
  responseLatencyMs?: number;
}

export interface NexaPulseSnapshot {
  market: NexaMarketStats;
  network: NexaNetworkStats;
  mempool: MempoolTelemetry;
  blockStats: BlockThroughputStats;
  recentBlocks: RecentBlockSummary[];
  whales: WhaleAlert[];
  tokens: TokenFeedSummary;
  arbitrage: ArbitrageSummary;
  cache: CacheMetadata;
}

export interface PaymentInvoice {
  chain: "nexa";
  network: "mainnet" | "testnet";
  caip2_network?: string;
  recipient_address: string;
  amount_nexa: string;
  amount_satoshis: number;
  amount_usd_estimate: number;
  pricing_mode: "fixed_nexa" | "dynamic_usd";
  pricing_tier?: "light" | "pro" | "listing";
  credit_cost?: number;
  target_usd?: number;
  dynamic_usd_preview_nexa: {
    tier_pulse_001: number;
    tier_data_005: number;
    tier_webhook_025: number;
    tier_light_0005?: number;
    tier_pro_0015?: number;
    tier_listing_01?: number;
  };
  payment_protocol: "x402-nexa-0conf";
  x402_version?: 2;
  confirmations_required: 0;
  header_name: "X-Payment-TxId";
  accepted_headers?: string[];
  session_endpoint?: string;
  discovery_url: string;
}

export interface PaymentVerificationReceipt {
  mode?: "onchain_0conf" | "prepaid_session";
  txid: string;
  txidem?: string;
  paid_nexa: number;
  paid_satoshis: number;
  recipient_address: string;
  confirmations: number;
  mempool_0conf: boolean;
  verified_via: string;
  verification_ms: number;
  verified_at: string;
  demo_mode?: boolean;
  session_prefix?: string;
  credits_charged?: number;
  credits_remaining?: number;
  credits_total?: number;
  session_expires_at?: string;
}

export interface SessionPassRecord {
  tokenHash: string;
  tokenPrefix: string;
  txid: string;
  txidem?: string | null;
  paidSatoshis: number;
  paidNexa: number;
  unitPriceNexa: number;
  creditsTotal: number;
  creditsRemaining: number;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string | null;
}

export interface BazaarRouteRecord {
  slug: string;
  title: string;
  description: string;
  targetUrl: string;
  httpMethod: string;
  merchantAddress: string;
  priceNexa: number;
  minConfirmations: number;
  category: string;
  listingTxid: string;
  callsCount: number;
  totalNexaEarned: number;
  createdAt: string;
  status: "active" | "paused";
}

export interface WebhookSubscriptionRecord {
  id: string;
  url: string;
  label: string;
  minAmountNexa: number;
  eventType: "whale_alert" | "token_activity" | "all";
  paymentTxid: string;
  createdAt: string;
  lastTriggeredAt?: string | null;
  lastTriggeredTxid?: string | null;
  failCount?: number;
  status: "active" | "paused";
}

export interface RostrumVerboseScriptPubKey {
  asm?: string;
  hex?: string;
  type?: string;
  addresses?: string[];
  address?: string;
  scriptHash?: string;
  argsHash?: string;
  group?: string | null;
  token_id_hex?: string | null;
  groupQuantity?: number | string | null;
  groupAuthority?: number;
}

export interface RostrumVerboseVout {
  value?: number;
  value_satoshi?: number;
  value_coin?: number;
  n: number;
  type?: number;
  scriptPubKey?: RostrumVerboseScriptPubKey;
}

export interface RostrumVerboseVin {
  coinbase?: string | null;
  addresses?: string[];
  value_satoshi?: number;
}

export interface RostrumVerboseTransaction {
  txid: string;
  txidem?: string;
  hash?: string;
  height?: number;
  size?: number;
  version?: number;
  locktime?: number;
  confirmations?: number;
  blockhash?: string;
  time?: number;
  blocktime?: number;
  hex?: string;
  vin?: RostrumVerboseVin[];
  vout: RostrumVerboseVout[];
}

export interface RostrumTipHeader {
  height: number;
  hex: string;
}

export interface RostrumVerboseHeader {
  height: number;
  hash: string;
  time: number;
  mediantime?: number;
  bits?: number;
  chainwork?: string;
  txcount?: number;
  size?: number;
}

export interface RostrumTokenGenesisInfo {
  ticker?: string;
  name?: string;
  decimal_places?: number;
  document_url?: string;
  group?: string;
  token_id_hex?: string;
}
