import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { fetchTransfersFromLIFIAPI, LifiFeeCost } from "../helpers/aggregators/lifi";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

// INOLAH's LI.FI integrator ids; LI.FI's FeeForwarder pays their fee share to
// 0x53a7fcdbB5D9a8d6A9f2b83D6e70cd1eFdAf76C6 (InoSwap.org) and 0x5c351ec169f98beED8fb2913Cf4Cca110d332383 (inolah)
const INTEGRATORS = ["inolah", "InoSwap.org"];
const SWAP_FEES = "Swap Integrator Fees";
const BRIDGE_FEES = "Bridge Integrator Fees";
const RADAR_SALE_FEES = "Radar Sale Fees";

// Since 2026-12-20, a sell made in INOLAH's Radar pays INOLAH's share outside LI.FI: the seller sends it, in the coin
// received (or a dollar token), to the fees wallet 0x5c351ec169f98beED8fb2913Cf4Cca110d332383 right after the swap.
// INOLAH reads each payment on chain before counting it, and publishes the totals per token: no wallet nor transaction.
const RADAR_NETWORKS: Record<string, string> = {
  [CHAIN.CRONOS]: "cronos",
  [CHAIN.ETHEREUM]: "ethereum",
  [CHAIN.BASE]: "base",
  [CHAIN.BSC]: "bnb",
  [CHAIN.ROBINHOOD]: "robinhood",
};
const RADAR_COIN_FEES_START = Date.UTC(2026, 11, 20) / 1000;

type FeeCostWithPrice = LifiFeeCost & { token: LifiFeeCost["token"] & { decimals: number; priceUSD: string } };

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const transfers = await fetchTransfersFromLIFIAPI(options.startTimestamp, options.endTimestamp, INTEGRATORS, options.chain);

  for (const { sending, receiving, substatus, feeCosts } of transfers) {
    if (substatus === "REFUNDED") continue;
    const label = receiving.chainId === sending.chainId ? SWAP_FEES : BRIDGE_FEES;
    // Radar's sells pay the fee in the token sold, often too new to have a price here:
    // value it with the USD price LI.FI recorded at the time of the swap, as the volume does.
    for (const { feeSplit, token } of (feeCosts ?? []) as FeeCostWithPrice[]) {
      if (!feeSplit) continue;
      const usd = Number(feeSplit.integratorFee) / 10 ** Number(token.decimals) * Number(token.priceUSD);
      if (Number.isFinite(usd) && usd > 0) dailyFees.addUSDValue(usd, label);
    }
  }

  const network = RADAR_NETWORKS[options.chain];
  if (network && options.endTimestamp > RADAR_COIN_FEES_START) {
    const { fees } = await fetchURL(`https://inolah.com/api/fees/coin?chain=${network}&from=${options.startTimestamp}&to=${options.endTimestamp}`);
    for (const { token, amount } of fees as { token: string; amount: string }[]) {
      if (token === "native") dailyFees.addGasToken(amount, RADAR_SALE_FEES);
      else dailyFees.add(token, amount, RADAR_SALE_FEES);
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
  [RADAR_SALE_FEES]: "Since 2026-12-20, INOLAH's share on Radar sells, paid by the seller in the coin received (or a dollar token) to INOLAH's fees wallet right after the swap; each payment is read on chain by INOLAH before it is counted.",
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
    Fees: "INOLAH's integrator fee on swaps and cross-chain transfers routed through LI.FI (LI.FI's own share and bridge fees excluded), and since 2026-12-20 the share Radar sells pay in coin to INOLAH's fees wallet.",
    UserFees: "Users pay INOLAH's integrator fee on swaps and cross-chain transfers routed through LI.FI, and INOLAH's share on Radar sells.",
    Revenue: "INOLAH keeps all of its fees.",
    ProtocolRevenue: "INOLAH keeps all of its fees.",
  },
  breakdownMethodology: { Fees: feeBreakdown, UserFees: feeBreakdown, Revenue: feeBreakdown, ProtocolRevenue: feeBreakdown },
};

export default adapter;
