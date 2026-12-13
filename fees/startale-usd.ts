import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// USDSC yield is minted to a RewardRedistributor, which takes fee_on_yield_bps for Startale and splits the rest
const USDSC = "0x3f99231dD03a9F0E7e3421c92B7b90fbe012985a";
const REDISTRIBUTORS = [
  "0xfee1467934428df54c696b36a4747c5be86674cc",
  "0xda798684ffd5eb509c2ab7b8352ec55b31f18201",
];
// M yield is valued at $1 since coins has gaps in M prices, as in fees/metamask-musd
const USD_UNIT = 1e6;

const DISTRIBUTED = "event Distributed(uint256 minted, uint256 feeToStartale, uint256 toEarnVault, uint256 toSUSDSCVault, uint256 toStartaleExtra, uint256 S_base, uint256 T_earn, uint256 T_yield)";

const LABELS = {
  FEE_ON_YIELD: "Fee On Yield To Startale",
  UNALLOCATED_YIELD: "Unallocated Yield To Startale",
  EARN_VAULT: "Yield To Startale Earn Depositors",
  SUSDSC: "Yield To sUSDSC Stakers",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [recipient, logs] = await Promise.all([
    options.toApi.call({ target: USDSC, abi: "address:yieldRecipient" }),
    options.getLogs({ targets: REDISTRIBUTORS, eventAbi: DISTRIBUTED }),
  ]);
  if (!REDISTRIBUTORS.includes(recipient.toLowerCase())) throw new Error(`startale-usd: unknown USDSC yield recipient ${recipient}`);

  for (const log of logs) {
    dailyFees.addUSDValue(Number(log.minted) / USD_UNIT, METRIC.ASSETS_YIELDS);
    dailyRevenue.addUSDValue(Number(log.feeToStartale) / USD_UNIT, LABELS.FEE_ON_YIELD);
    dailyRevenue.addUSDValue(Number(log.toStartaleExtra) / USD_UNIT, LABELS.UNALLOCATED_YIELD);
    dailySupplySideRevenue.addUSDValue(Number(log.toEarnVault) / USD_UNIT, LABELS.EARN_VAULT);
    dailySupplySideRevenue.addUSDValue(Number(log.toSUSDSCVault) / USD_UNIT, LABELS.SUSDSC);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Yield earned by the M backing Startale USD (USDSC), minted as USDSC to the USDSC reward redistributor.",
  Revenue: "Startale's fee on yield (0.3% since launch) plus the yield on USDSC held outside Startale Earn and the sUSDSC vault, both sent to the Startale treasury.",
  ProtocolRevenue: "Startale's fee on yield (0.3% since launch) plus the yield on USDSC held outside Startale Earn and the sUSDSC vault, both sent to the Startale treasury.",
  SupplySideRevenue: "Yield passed on to Startale Earn depositors and sUSDSC stakers, pro rata to their share of the USDSC supply.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Yield earned by the M backing USDSC, claimed by the reward redistributor.",
  },
  Revenue: {
    [LABELS.FEE_ON_YIELD]: "Fee on every yield claim (fee_on_yield_bps, 0.3% since launch), sent to the Startale treasury.",
    [LABELS.UNALLOCATED_YIELD]: "Yield on USDSC held in wallets, liquidity pools and other venues, sent to the Startale treasury.",
  },
  ProtocolRevenue: {
    [LABELS.FEE_ON_YIELD]: "Fee on every yield claim (fee_on_yield_bps, 0.3% since launch), sent to the Startale treasury.",
    [LABELS.UNALLOCATED_YIELD]: "Yield on USDSC held in wallets, liquidity pools and other venues, sent to the Startale treasury.",
  },
  SupplySideRevenue: {
    [LABELS.EARN_VAULT]: "Share of the yield sent to the Startale Earn vault for its depositors.",
    [LABELS.SUSDSC]: "Share of the yield sent to the sUSDSC vault, raising its share price.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SONEIUM],
  start: "2025-11-26",
  methodology,
  breakdownMethodology,
};

export default adapter;
