import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// AscendRouter splits validator rewards per getParams(): 90% to the a0G vault, 10% to the fee wallet
const ASCEND_ROUTER = "0x4af366C80Eb17F24923fE956Cc21A11A6864B33a";
const W0G = "0x1Cd0690fF9a693f5EF2dD976660a8dAFc81A109c";
const A0G_VAULT = "0x4b3c2f55fa67679b382c979a082df1b32079b4cb";
const FEE_WALLET = "0x07458e5f2e1b7d0ab0e6aae55b9e0ce2424fc514";

const DISTRIBUTED = "event Distributed(address indexed recipient, uint256 amount)";

const LABELS = {
  TO_HOLDERS: "Staking Rewards To a0G Holders",
  TO_PROTOCOL: "Staking Rewards To Protocol",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const logs = await options.getLogs({ target: ASCEND_ROUTER, eventAbi: DISTRIBUTED });
  for (const log of logs) {
    const recipient = log.recipient.toLowerCase();
    if (recipient === A0G_VAULT) {
      dailyFees.add(W0G, log.amount, METRIC.STAKING_REWARDS);
      dailySupplySideRevenue.add(W0G, log.amount, LABELS.TO_HOLDERS);
    } else if (recipient === FEE_WALLET) {
      dailyFees.add(W0G, log.amount, METRIC.STAKING_REWARDS);
      dailyRevenue.add(W0G, log.amount, LABELS.TO_PROTOCOL);
    } else {
      throw new Error(`ascend-staked-0g: unknown AscendRouter recipient ${log.recipient}`);
    }
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "0G staking rewards earned by the a0G stake and distributed by the AscendRouter.",
  Revenue: "Ascend's fee on staking rewards, 10% in the AscendRouter split since launch.",
  ProtocolRevenue: "Ascend's fee on staking rewards, 10% in the AscendRouter split since launch, sent to the protocol fee wallet.",
  SupplySideRevenue: "Staking rewards sent to the a0G vault (90% since launch), raising the a0G exchange rate for holders.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: "0G validator rewards for the a0G stake, wrapped to W0G and split by the AscendRouter.",
  },
  Revenue: {
    [LABELS.TO_PROTOCOL]: "10% of staking rewards sent to the protocol fee wallet.",
  },
  ProtocolRevenue: {
    [LABELS.TO_PROTOCOL]: "10% of staking rewards sent to the protocol fee wallet.",
  },
  SupplySideRevenue: {
    [LABELS.TO_HOLDERS]: "90% of staking rewards sent to the a0G vault for a0G holders.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.OG],
  start: "2026-02-11",
  methodology,
  breakdownMethodology,
};

export default adapter;
