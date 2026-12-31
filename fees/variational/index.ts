import { FetchOptions, SimpleAdapter, FetchResultV2 } from "../../adapters/types.ts";
import { CHAIN } from "../../helpers/chains.ts";
import ADDRESSES from "../../helpers/coreAssets.json";
import { addTokensReceived } from "../../helpers/token.ts";

const ProtocolTreasury = "0x5e91b40467fb8902c46a7b6cb90482363188d645";

// treasury share of the spreads: 10%, then 20% once loss refunds stopped. It can change again: https://docs.variational.io/omni/the-omni-liquidity-provider-olp
const TREASURY_SHARE_DOUBLED_AT = Date.parse("2026-03-24T22:55:53Z") / 1000; // last transfer to the loss refund pool, 0xc47756133753280c37b227c24782984e021c4544

const LABELS = {
  SPREADS: "Trading Spreads",
  SPREADS_TO_TREASURY: "Trading Spreads To Treasury",
  SPREADS_TO_OLP: "Trading Spreads To OLP And Referrers",
};

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const treasuryInflow = await addTokensReceived({ options, tokens: [ADDRESSES.arbitrum.USDC_CIRCLE], targets: [ProtocolTreasury] });
  const treasuryShare = options.startTimestamp >= TREASURY_SHARE_DOUBLED_AT ? 0.2 : 0.1;

  // the rest funds OLP PnL, hedging and referral rewards, so it is treated as cost of revenue, same as Hyperliquid HLP
  const dailyFees = treasuryInflow.clone(1 / treasuryShare, LABELS.SPREADS);
  const dailyRevenue = treasuryInflow.clone(1, LABELS.SPREADS_TO_TREASURY);
  const dailySupplySideRevenue = treasuryInflow.clone(1 / treasuryShare - 1, LABELS.SPREADS_TO_OLP);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2026-01-23", // first treasury inflow
  methodology: {
    Fees: "Spreads traders pay on Omni, derived from the USDC the protocol treasury receives and its published share of the spreads: 10% until March 24, 2026 and 20% since. The flat 0.1 USDC deposit and withdrawal fee reaches the same wallet and is counted as a spread. Spreads before January 23, 2026, when the treasury received nothing, are not counted.",
    Revenue: "Share of the spreads collected by the protocol treasury.",
    ProtocolRevenue: "Share of the spreads collected by the protocol treasury.",
    SupplySideRevenue: "Rest of the spreads. It stays with OLP, the market maker on the other side of every trade, and pays for hedging, referral rewards and, until March 24, 2026, loss refunds.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.SPREADS]: "Spreads traders pay on Omni, derived from the USDC the protocol treasury receives and its published share.",
    },
    Revenue: {
      [LABELS.SPREADS_TO_TREASURY]: "USDC received by the protocol treasury.",
    },
    ProtocolRevenue: {
      [LABELS.SPREADS_TO_TREASURY]: "USDC received by the protocol treasury.",
    },
    SupplySideRevenue: {
      [LABELS.SPREADS_TO_OLP]: "Spreads left after the treasury share, for OLP, referral rewards and past loss refunds.",
    },
  },
};

export default adapter;
