import type { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { queryEventsInWindow } from "../../helpers/sui";

// XAUm FAQ: redemption fee is 0.25%. https://matrixdock.gitbook.io/matrixdock-docs/english/gold-token-xaum/faq
const REDEMPTION_FEE = 0.0025;
const REDEEM_EVENT = "event Redeem(address indexed customer, uint256 amount, bytes data)";
const SUI_REDEEM_EVENT = "0xfcc3a7785cee55c4e9e7a34efc865cd3dd3671544c914c756d56c27b9792413a::mtoken::RedeemEvent";

const chainConfig: Record<string, { start: string; xaum?: string }> = {
  [CHAIN.ETHEREUM]: { start: "2024-08-28", xaum: "0x2103E845C5E135493Bb6c2A4f0B8651956eA8682" },
  [CHAIN.BSC]: { start: "2024-08-29", xaum: "0x23AE4fd8E7844cdBc97775496eBd0E8248656028" },
  [CHAIN.POLYGON]: { start: "2025-12-19", xaum: "0xa7e22972a19dd924afeedf3db28033b146801081" },
  [CHAIN.ARC]: { start: "2026-09-08", xaum: "0x178b01f61cbea1d2a5581fe1621be607835ec349" },
  [CHAIN.SUI]: { start: "2025-08-12" },
};

const getRedeemedOunces = async (options: FetchOptions): Promise<number[]> => {
  if (options.chain === CHAIN.SUI) {
    const events = await queryEventsInWindow(SUI_REDEEM_EVENT, options);
    return events.map((event) => Number(event.amount) / 1e9);
  }
  const logs = await options.getLogs({ target: chainConfig[options.chain].xaum, eventAbi: REDEEM_EVENT });
  return logs.map((log) => Number(log.amount) / 1e18);
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const redemptions = await getRedeemedOunces(options);
  for (const ounces of redemptions) {
    dailyFees.addCGToken("pax-gold", ounces * REDEMPTION_FEE, METRIC.MINT_REDEEM_FEES);
  }

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Fees: "XAUm redemption fees, from the Redeem events of the XAUm token contracts.",
    Revenue: "XAUm redemption fees accounted as protocol revenue.",
    ProtocolRevenue: "XAUm redemption fees accounted as protocol revenue.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.MINT_REDEEM_FEES]: "0.25% fee charged on the amount of every XAUm redemption.",
    },
    Revenue: {
      [METRIC.MINT_REDEEM_FEES]: "0.25% XAUm redemption fee, all kept by Matrixdock.",
    },
    ProtocolRevenue: {
      [METRIC.MINT_REDEEM_FEES]: "0.25% XAUm redemption fee, all kept by Matrixdock.",
    },
  },
};

export default adapter;
