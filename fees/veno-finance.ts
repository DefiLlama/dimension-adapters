import { Balances } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Contract addresses
const CONTRACTS = {
  [CHAIN.CRONOS]: {
    LCRO: "0x9Fae23A2700FEeCd5b93e43fDBc03c76AA7C08A6",
    LATOM: "0xac974ee7fc5d083112c809ccb3fce4a4f385750d",
    // Splits the LCRO and LATOM fees between the VNO Reservoir and the Veno treasury, deployed on 2023-01-12
    FEE_DISTRIBUTOR: "0x4758DE8640cF7FEf229c20299Ad853C86c0C1e39",
  },
  [CHAIN.ERA]: {
    LETH: "0xE7895ed01a1a6AAcF1c2E955aF14E7cf612E7F9d",
  }
};

// Fee on staking rewards and who receives it:
// https://docs.veno.finance/veno-finance/protocol/fees-and-rewards
// https://docs.veno.finance/veno-finance/protocol/reservoir
const CRONOS_FEE_RATE = 0.1;
const ZKSYNC_FEE = { rate: 0.12, protocol: 0, vnoLockers: 0.5, kiln: 0.5 };
const FEE_DISTRIBUTOR_START = 1673568000; // 2023-01-13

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

type Fee = typeof ZKSYNC_FEE;

// gross rewards = holders yield / (1 - fee rate)
function splitRewards(options: FetchOptions, rewards: { holdersYield: Balances, fee: Fee }[]) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const { holdersYield, fee } of rewards) {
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
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
}

const cronosFee = (vnoLockers: number): Fee => ({ rate: CRONOS_FEE_RATE, protocol: 1 - vnoLockers, vnoLockers, kiln: 0 });

// FeeDistributor pays reservoirShares / totalShares of each token to the Reservoir. botShares only count for CRO.
// https://repo.sourcify.dev/25/0x4758DE8640cF7FEf229c20299Ad853C86c0C1e39
async function getCronosFees(options: FetchOptions) {
  if (options.fromTimestamp < FEE_DISTRIBUTOR_START) return { cro: cronosFee(0), atom: cronosFee(0) };

  const [reservoir, treasury, bot] = (await Promise.all(
    ['reservoirShares', 'treasuryShares', 'botShares'].map((method) =>
      options.toApi.call({ target: CONTRACTS[CHAIN.CRONOS].FEE_DISTRIBUTOR, abi: `uint256:${method}` })
    )
  )).map(Number);

  return {
    cro: cronosFee(reservoir / (reservoir + treasury + bot)),
    atom: cronosFee(reservoir / (reservoir + treasury)),
  };
}

const fetchCronosFees = async (options: FetchOptions) => {
  const croHoldersYield = options.createBalances();
  const atomHoldersYield = options.createBalances();

  // LCRO - Liquid CRO
  const croYield = await calculateLSTYield(options, CONTRACTS[CHAIN.CRONOS].LCRO, 'getTotalPooledCro');
  if (croYield > 0) {
    croHoldersYield.addCGToken("crypto-com-chain", croYield);
  }

  // LATOM - Liquid ATOM (ATOM uses 6 decimals)
  const atomYield = await calculateLSTYield(options, CONTRACTS[CHAIN.CRONOS].LATOM, 'getTotalPooledToken', 6);
  if (atomYield > 0) {
    atomHoldersYield.addCGToken("cosmos", atomYield);
  }

  const fees = await getCronosFees(options);
  return splitRewards(options, [
    { holdersYield: croHoldersYield, fee: fees.cro },
    { holdersYield: atomHoldersYield, fee: fees.atom },
  ]);
};

const fetchZkSyncFees = async (options: FetchOptions) => {
  const holdersYield = options.createBalances();

  // LETH - Liquid ETH
  const ethYield = await calculateLSTYield(options, CONTRACTS[CHAIN.ERA].LETH, 'getTotalPooledToken');
  if (ethYield > 0) {
    holdersYield.addGasToken(ethYield * 1e18);
  }

  return splitRewards(options, [{ holdersYield, fee: ZKSYNC_FEE }]);
};

const methodology = {
  Fees: "Total staking rewards earned from delegated CRO, ATOM, TIA, and ETH.",
  Revenue: "Veno charges a 10% fee on staking rewards on Cronos (includes validator commission, split between VNO lockers in the Reservoir and the Veno treasury) and a 12% fee on zkSync Era (split 50/50 between VNO lockers in the Reservoir and Kiln). Additionally, a 0.2% withdrawal fee is charged when users unstake.",
  ProtocolRevenue: "On Cronos: the part of the 10% fee that is not sent to the Reservoir, about 48%. On zkSync Era: none, the Veno half of the fee goes to VNO lockers.",
  SupplySideRevenue: "On Cronos: 90% of staking rewards. On zkSync Era: 88% of staking rewards to stakers and 6% to Kiln, the staking provider.",
  HoldersRevenue: "On Cronos: the Reservoir share of the 10% fee set in the FeeDistributor contract, about 52%, goes to VNO lockers. On zkSync Era: 6% of staking rewards (50% of the 12% fee) go to VNO lockers in the Reservoir.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: "Staking rewards before the Veno fee.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "The part of the 10% Cronos fee kept by Veno, about 48%.",
    [STAKING_REWARDS_TO_VNO_LOCKERS]: "The Reservoir share of the 10% Cronos fee, about 52%, and half of the 12% zkSync Era fee.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: "The part of the 10% Cronos fee kept by Veno, about 48%.",
  },
  HoldersRevenue: {
    [STAKING_REWARDS_TO_VNO_LOCKERS]: "The Reservoir share of the 10% Cronos fee, about 52%, and half of the 12% zkSync Era fee, sent to VNO lockers in the Reservoir.",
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
