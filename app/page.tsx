import { getNexaPulseSnapshot } from "@/lib/aggregator";
import { getGatewayStats } from "@/lib/db";
import { buildPaymentInvoice, getNexa402Config } from "@/lib/nexa402";
import { NexaPulseDashboard } from "@/components/NexaPulseDashboard";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [snapshot, gatewayStats] = await Promise.all([
    getNexaPulseSnapshot(),
    getGatewayStats(),
  ]);
  const config = getNexa402Config(snapshot.market.priceUsd);

  return (
    <NexaPulseDashboard
      initialSnapshot={snapshot}
      initialGateway={{
        invoice: buildPaymentInvoice(config),
        merchantConfigured: !config.isDefaultPlaceholderAddress,
        allowDemoTxid: config.allowDemoTxid,
        settledPayments: gatewayStats.settledPayments,
        totalNexaEarned: gatewayStats.totalNexaEarned,
        activeWebhooks: gatewayStats.activeWebhooks,
      }}
    />
  );
}
