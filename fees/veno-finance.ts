import { Balances } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Contract addresses
const CONTRACTS = {
  [CHAIN.CRONOS]: {
    LCRO: "0x9Fae23A2700FEeCd5b93e43fDBc03c76AA7C08A6",
    LATOM: "0xac974ee7fc5d083112c809ccb3fce4a4f385750d",
  },
  [CHAIN.ERA]: {
    LETH: "0xE7895ed01a1a6AAcF1c2E955aF14E7cf612E7F9d",
  }
};

// Fee on staking rewards and who receives it:
// https://docs.veno.finance/veno-finance/protocol/fees-and-rewards
// https://docs.veno.finance/veno-finance/protocol/reservoir
const CRONOS_FEE = { rate: 0.1, protocol: 1, vnoLockers: 0, kiln: 0 };
const ZKSYNC_FEE = { rate: 0.12, protocol: 0, vnoLockers: 0.5, kiln: 0.5 };

const STAKING_REWARDS_TO_HOLDERS = 'Staking Rewards To Holders';
const STAKING_REWARDS_TO_KILN = 'Staking Rewards To Kiln';
const STAKING_REWARDS_TO_VNO_LOCKERS = 'Staking Rewards To VNO Lockers';

// Yield of the liquid staking token holders. It is already net of the Veno fee: LiquidCro.accrueReward adds the whole
// reported amount to totalPooledCro and mints no shares to the treasury, so all of it belongs to holders.
// https://repo.sourcify.dev/25/0x4A0607d4635f2Ca9773b1b292882A16Dbc553289
async function calculateLSTYield(
  options: FetchOptions,
  tokenAddress: string,
  totalPooledMethod: string,
  decimals: number = 18
): Promise<number> {
  const supplyBefore = await options.fromApi.call({
    target: tokenAddress,
    abi: 'uint256:totalSupply',
    permitFailure: true,
  });
  const supplyAfter = await options.toApi.call({
    target: tokenAddress,
    abi: 'uint256:totalSupply',
    permitFailure: true,
  });

  if (!supplyBefore || !supplyAfter || supplyBefore == 0 || supplyAfter == 0) {
    return 0;
  }

  const pooledBefore = await options.fromApi.call({
    target: tokenAddress,
    abi: `uint256:${totalPooledMethod}`,
  });
  const pooledAfter = await options.toApi.call({
    target: tokenAddress,
    abi: `uint256:${totalPooledMethod}`,
  });

  // Calculate yield: (change in exchange rate) * current supply
  const stakingYield = (pooledAfter / supplyAfter - pooledBefore / supplyBefore) * (supplyAfter / 10 ** decimals);
  return stakingYield > 0 ? stakingYield : 0;
}

// gross rewards = holders yield / (1 - fee rate)
function splitRewards(options: FetchOptions, holdersYield: Balances, fee: typeof CRONOS_FEE) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const totalFee = holdersYield.clone(fee.rate / (1 - fee.rate));
  const protocolFee = totalFee.clone(fee.protocol);
  const vnoLockersFee = totalFee.clone(fee.vnoLockers);

  dailyFees.addBalances(holdersYield.clone(1 / (1 - fee.rate)), METRIC.STAKING_REWARDS);
  dailyRevenue.addBalances(protocolFee, METRIC.PROTOCOL_FEES);
  dailyRevenue.addBalances(vnoLockersFee, STAKING_REWARDS_TO_VNO_LOCKERS);
  dailyProtocolRevenue.addBalances(protocolFee, METRIC.PROTOCOL_FEES);
  dailyHoldersRevenue.addBalances(vnoLockersFee, STAKING_REWARDS_TO_VNO_LOCKERS);
  dailySupplySideRevenue.addBalances(holdersYield, STAKING_REWARDS_TO_HOLDERS);
  dailySupplySideRevenue.addBalances(totalFee.clone(fee.kiln), STAKING_REWARDS_TO_KILN);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
}

const fetchCronosFees = async (options: FetchOptions) => {
  const holdersYield = options.createBalances();

  // LCRO - Liquid CRO
  const croYield = await calculateLSTYield(options, CONTRACTS[CHAIN.CRONOS].LCRO, 'getTotalPooledCro');
  if (croYield > 0) {
    holdersYield.addCGToken("crypto-com-chain", croYield);
  }

  // LATOM - Liquid ATOM (ATOM uses 6 decimals)
  const atomYield = await calculateLSTYield(options, CONTRACTS[CHAIN.CRONOS].LATOM, 'getTotalPooledToken', 6);
  if (atomYield > 0) {
    holdersYield.addCGToken("cosmos", atomYield);
  }

  return splitRewards(options, holdersYield, CRONOS_FEE);
};

const fetchZkSyncFees = async (options: FetchOptions) => {
  const holdersYield = options.createBalances();

  // LETH - Liquid ETH
  const ethYield = await calculateLSTYield(options, CONTRACTS[CHAIN.ERA].LETH, 'getTotalPooledToken');
  if (ethYield > 0) {
    holdersYield.addGasToken(ethYield * 1e18);
  }

  return splitRewards(options, holdersYield, ZKSYNC_FEE);
};

const methodology = {
  Fees: "Total staking rewards earned from delegated CRO, ATOM, TIA, and ETH.",
  Revenue: "Veno charges a 10% fee on staking rewards on Cronos (includes validator commission) and a 12% fee on zkSync Era (split 50/50 between VNO lockers in the Reservoir and Kiln). Additionally, a 0.2% withdrawal fee is charged when users unstake.",
  ProtocolRevenue: "On Cronos: 10% of staking rewards. On zkSync Era: none, the Veno half of the fee goes to VNO lockers.",
  SupplySideRevenue: "On Cronos: 90% of staking rewards. On zkSync Era: 88% of staking rewards to stakers and 6% to Kiln, the staking provider.",
  HoldersRevenue: "On zkSync Era: 6% of staking rewards (50% of the 12% fee) go to VNO lockers in the Reservoir.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: "Staking rewards before the Veno fee.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "10% of staking rewards on Cronos.",
    [STAKING_REWARDS_TO_VNO_LOCKERS]: "6% of staking rewards on zkSync Era, half of the 12% fee.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: "10% of staking rewards on Cronos.",
  },
  HoldersRevenue: {
    [STAKING_REWARDS_TO_VNO_LOCKERS]: "6% of staking rewards on zkSync Era, half of the 12% fee, sent to VNO lockers in the Reservoir.",
  },
  SupplySideRevenue: {
    [STAKING_REWARDS_TO_HOLDERS]: "Staking rewards left to LCRO, LATOM and LETH holders: 90% on Cronos, 88% on zkSync Era.",
    [STAKING_REWARDS_TO_KILN]: "Half of the 12% zkSync Era fee, paid to Kiln, the staking provider.",
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology,
  breakdownMethodology,
  adapter: {
    [CHAIN.CRONOS]: {
      fetch: fetchCronosFees,
      start: '2022-10-01',
    },
    [CHAIN.ERA]: {
      fetch: fetchZkSyncFees,
      start: '2024-01-01',
    }
  }
}

export default adapter;
