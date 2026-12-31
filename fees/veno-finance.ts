import { Balances } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Contract addresses
const CONTRACTS = {
  [CHAIN.CRONOS]: {
    LCRO: "0x9Fae23A2700FEeCd5b93e43fDBc03c76AA7C08A6",
    LATOM: "0xac974ee7fc5d083112c809ccb3fce4a4f385750d",
    FEE_DISTRIBUTOR: "0x4758DE8640cF7FEf229c20299Ad853C86c0C1e39", // feeDist() of the Veno Reservoir
  },
  [CHAIN.ERA]: {
    LETH: "0xE7895ed01a1a6AAcF1c2E955aF14E7cf612E7F9d",
  }
};

// Fee rates: https://docs.veno.finance/veno-finance/protocol/fees-and-rewards
const CRONOS_FEE_RATE = 0.1; // 10% on staking rewards
const ZKSYNC_FEE_RATE = 0.12; // 12% on staking rewards
const ZKSYNC_KILN_SHARE = 0.5; // half of the fee goes to Kiln, the other half to VNO lockers

const LABELS = {
  STAKERS: 'Staking Rewards To Stakers',
  KILN: 'Staking Rewards To Kiln',
  TREASURY: 'Staking Rewards To Treasury',
  VNO_LOCKERS: 'Staking Rewards To VNO Lockers',
};

// The rate growth is net of the Veno fee: accrueReward adds the full amount to the pool and mints nothing to the treasury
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

// gross rewards = stakers yield / (1 - fee rate)
function splitRewards(options: FetchOptions, stakersYield: Balances, feeRate: number, feeShares: { vnoLockers: number, kiln: number }) {
  const { vnoLockers, kiln } = feeShares;
  const feeToYield = feeRate / (1 - feeRate);
  const dailyFees = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  dailyFees.addBalances(stakersYield.clone(1 / (1 - feeRate)), METRIC.STAKING_REWARDS);
  dailyProtocolRevenue.addBalances(stakersYield.clone(feeToYield * (1 - vnoLockers - kiln)), LABELS.TREASURY);
  dailyHoldersRevenue.addBalances(stakersYield.clone(feeToYield * vnoLockers), LABELS.VNO_LOCKERS);
  dailySupplySideRevenue.addBalances(stakersYield, LABELS.STAKERS);
  dailySupplySideRevenue.addBalances(stakersYield.clone(feeToYield * kiln), LABELS.KILN);

  const dailyRevenue = dailyProtocolRevenue.clone();
  dailyRevenue.addBalances(dailyHoldersRevenue);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
}

async function getVnoLockersShare(options: FetchOptions): Promise<number> {
  const target = CONTRACTS[CHAIN.CRONOS].FEE_DISTRIBUTOR;
  const [reservoir, treasury, bot] = (await options.toApi.batchCall([
    { target, abi: 'uint256:reservoirShares' },
    { target, abi: 'uint256:treasuryShares' },
    { target, abi: 'uint256:botShares' },
  ])).map(Number);
  return reservoir / (reservoir + treasury + bot);
}

const fetchCronosFees = async (options: FetchOptions) => {
  const stakersYield = options.createBalances();

  // LCRO - Liquid CRO
  const croYield = await calculateLSTYield(options, CONTRACTS[CHAIN.CRONOS].LCRO, 'getTotalPooledCro');
  if (croYield > 0) {
    stakersYield.addCGToken("crypto-com-chain", croYield);
  }

  // LATOM - Liquid ATOM (ATOM uses 6 decimals)
  const atomYield = await calculateLSTYield(options, CONTRACTS[CHAIN.CRONOS].LATOM, 'getTotalPooledToken', 6);
  if (atomYield > 0) {
    stakersYield.addCGToken("cosmos", atomYield);
  }

  return splitRewards(options, stakersYield, CRONOS_FEE_RATE, { vnoLockers: await getVnoLockersShare(options), kiln: 0 });
};

const fetchZkSyncFees = async (options: FetchOptions) => {
  const stakersYield = options.createBalances();

  // LETH - Liquid ETH
  const ethYield = await calculateLSTYield(options, CONTRACTS[CHAIN.ERA].LETH, 'getTotalPooledToken');
  if (ethYield > 0) {
    stakersYield.addGasToken(ethYield * 1e18);
  }

  return splitRewards(options, stakersYield, ZKSYNC_FEE_RATE, { vnoLockers: 1 - ZKSYNC_KILN_SHARE, kiln: ZKSYNC_KILN_SHARE });
};

const methodology = {
  Fees: "Staking rewards earned on CRO, ATOM and ETH staked through Veno, before fees. Excludes TIA staking and the 0.2% withdrawal fee.",
  Revenue: "Veno's fee on staking rewards: 10% on Cronos and 6% on zkSync Era (half of a 12% fee). Excludes the 0.2% withdrawal fee.",
  ProtocolRevenue: "Part of the 10% fee on Cronos staking rewards kept by Veno, about 48% of it. Nothing is kept on zkSync Era.",
  HoldersRevenue: "Part of Veno's fee paid to users who lock VNO in the Reservoir: about 52% of the 10% fee on Cronos, and 6% of staking rewards on zkSync Era.",
  SupplySideRevenue: "Staking rewards left to stakers, 90% on Cronos and 88% on zkSync Era, plus the 6% paid to the staking provider Kiln on zkSync Era.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: "Staking rewards on CRO, ATOM and ETH before the Veno fee.",
  },
  Revenue: {
    [LABELS.TREASURY]: "Part of the 10% fee on Cronos staking rewards kept by Veno, about 48% of it.",
    [LABELS.VNO_LOCKERS]: "Part of the staking fee paid to VNO lockers: about 52% of the 10% fee on Cronos, and 6% of staking rewards on zkSync Era.",
  },
  ProtocolRevenue: {
    [LABELS.TREASURY]: "Part of the 10% fee on Cronos staking rewards kept by Veno, about 48% of it.",
  },
  HoldersRevenue: {
    [LABELS.VNO_LOCKERS]: "Part of the staking fee paid to VNO lockers: about 52% of the 10% fee on Cronos, and 6% of staking rewards on zkSync Era.",
  },
  SupplySideRevenue: {
    [LABELS.STAKERS]: "Staking rewards left to LCRO, LATOM and LETH holders: 90% on Cronos, 88% on zkSync Era.",
    [LABELS.KILN]: "Half of the 12% fee on zkSync Era, paid to the staking provider Kiln.",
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
