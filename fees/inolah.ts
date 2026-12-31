import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchTransfersFromLIFIAPI, LifiFeeCost } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";

// INOLAH's LI.FI integrator ids; LI.FI's FeeForwarder pays their fee share to
// 0x53a7fcdbB5D9a8d6A9f2b83D6e70cd1eFdAf76C6 (InoSwap.org) and 0x5c351ec169f98beED8fb2913Cf4Cca110d332383 (inolah)
const INTEGRATORS = ["inolah", "InoSwap.org"];
const SWAP_FEES = "Swap Integrator Fees";
const BRIDGE_FEES = "Bridge Integrator Fees";

type FeeCostWithPrice = LifiFeeCost & { token: LifiFeeCost["token"] & { decimals?: number; priceUSD?: string | number } };

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const transfers = await fetchTransfersFromLIFIAPI(options.startTimestamp, options.endTimestamp, INTEGRATORS, options.chain);

  for (const { sending, receiving, substatus, feeCosts } of transfers) {
    if (substatus === "REFUNDED") continue;
    const label = receiving.chainId === sending.chainId ? SWAP_FEES : BRIDGE_FEES;
    // LI.FI records the price at execution, including for new tokens without a historical price here.
    for (const { feeSplit, token } of (feeCosts ?? []) as FeeCostWithPrice[]) {
      if (!feeSplit || !(Number(feeSplit.integratorFee) > 0)) continue;
      const amount = feeSplit.integratorFee;
      const usd = Number(amount) / 10 ** Number(token.decimals) * Number(token.priceUSD);
      if (Number.isFinite(usd) && usd > 0) dailyFees.addUSDValue(usd, label);
      else dailyFees.add(token.address, amount, label);
    }
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
};

const feeBreakdown = {
  [SWAP_FEES]: "INOLAH's integrator fee on same-chain swaps routed through LI.FI. LI.FI's own share is excluded.",
  [BRIDGE_FEES]: "INOLAH's integrator fee on cross-chain transfers routed through LI.FI. LI.FI's own share and bridge fees are excluded.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.CRONOS]: { start: "2026-12-11" },
    [CHAIN.ETHEREUM]: { start: "2026-12-18" },
    [CHAIN.SOLANA]: { start: "2026-12-19" }, // first swap routed on Solana, by Radar
    [CHAIN.BASE]: { start: "2026-12-20" },
    [CHAIN.BSC]: { start: "2026-12-20" },
    [CHAIN.ROBINHOOD]: { start: "2026-12-20" },
  },
  methodology: {
    Fees: "INOLAH's integrator fees on LI.FI swaps and bridges at execution prices when available. Excludes LI.FI's own share, bridge fees and separate payments.",
    UserFees: "Users pay INOLAH's integrator fees on swaps and bridges routed through LI.FI.",
    Revenue: "INOLAH retains the full integrator fee recorded by LI.FI on swaps and bridges.",
    ProtocolRevenue: "INOLAH retains the full integrator fee recorded by LI.FI on swaps and bridges.",
  },
  breakdownMethodology: { Fees: feeBreakdown, UserFees: feeBreakdown, Revenue: feeBreakdown, ProtocolRevenue: feeBreakdown },
};

export default adapter;
