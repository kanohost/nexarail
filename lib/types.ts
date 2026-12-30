export type DataSourceMode = "live" | "degraded" | "fallback";

export interface NexaMarketStats {
  priceUsd: number;
  priceNgn: number;
  change24hPct: number;
  volume24hUsd: number;
  marketCapUsd: number;
  circulatingSupply: number;
  maxSupply: number;
  source: string;
}

export interface NexaNetworkStats {
  blockHeight: number;
  blockHash: string;
  blockTimeIso: string;
  mempoolTxCount: number;
  estimatedFeeNexaPerKb: number;
  hashrateThs: number;
  rostrumNode: string;
  rostrumLatencyMs: number;
  source: string;
}

export interface WhaleAlert {
  txid: string;
  txidem?: string;
  amountNexa: number;
  amountUsd: number;
  amountNgn: number;
  direction: "exchange_inflow" | "exchange_outflow" | "whale_transfer" | "mining_payout";
  confirmations: number;
  timestampIso: string;
  fromLabel: string;
  toLabel: string;
  isLiveOnChain: boolean;
}

export interface UsdNgnP2pRates {
  p2pBuyNgn: number;
  p2pSellNgn: number;
  p2pMidNgn: number;
  officialBenchmarkNgn: number;
  spreadPct: number;
  premiumOverOfficialPct: number;
  nexaPer1000Ngn: number;
  ngnPer100Nexa: number;
  source: string;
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
  p2p_rates: UsdNgnP2pRates;
  whales: WhaleAlert[];
  cache: CacheMetadata;
}

export interface PaymentInvoice {
  chain: "nexa";
  network: "mainnet" | "testnet";
  recipient_address: string;
  amount_nexa: string;
  amount_satoshis: number;
  payment_protocol: "x402-nexa-0conf";
  confirmations_required: 0;
  header_name: "X-Payment-TxId";
  discovery_url: string;
}

export interface PaymentVerificationReceipt {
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
}

export interface RostrumVerboseScriptPubKey {
  asm?: string;
  hex?: string;
  type?: string;
  addresses?: string[];
  address?: string;
  scriptHash?: string;
  argsHash?: string;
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
  txcount?: number;
  size?: number;
}
