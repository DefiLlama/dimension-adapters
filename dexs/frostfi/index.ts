import { chains } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { addOneToken } from "../../helpers/prices";
import { queryEventsInWindow } from "../../helpers/sui";

// The clmm_pool package as first published: event and object types keep that id across upgrades. https://frostfi.io/docs/status
const CLMM_PACKAGE = '0x912756b2f0799eb5a2a403d2966693d0ed39845a312444e11813ab197a380e05';
const SWAP_EVENT = `${CLMM_PACKAGE}::pool::SwapEvent`;

const PROTOCOL_FEES = 'Swap Fees To Protocol';
const REFERRAL_FEES = 'Swap Fees To Referrers';

async function getPoolCoins(poolIds: string[]): Promise<Record<string, string[]>> {
  const pools = await chains.sui.getObjects({ objectIds: poolIds, skipLayout: true });
  const poolCoins: Record<string, string[]> = {};
  poolIds.forEach((id, i) => {
    if (!pools[i]) throw new Error(`FrostFi pool ${id} not found`);
    poolCoins[id] = chains.sui.parseStructTag(pools[i]!.type).typeParams;
  });
  return poolCoins;
}

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const swaps = await queryEventsInWindow(SWAP_EVENT, options);
  const poolCoins = await getPoolCoins([...new Set(swaps.map((swap) => swap.pool))]);

  for (const swap of swaps) {
    const [coinA, coinB] = poolCoins[swap.pool];
    const [coinIn, coinOut] = swap.atob ? [coinA, coinB] : [coinB, coinA];
    // protocol_fee_amount is already net of the partner's ref_fee_amount
    const lpFee = BigInt(swap.fee_amount) - BigInt(swap.protocol_fee_amount) - BigInt(swap.ref_fee_amount);

    addOneToken({ balances: dailyVolume, token0: coinIn, amount0: swap.amount_in, token1: coinOut, amount1: swap.amount_out });
    dailyFees.add(coinIn, swap.fee_amount, METRIC.SWAP_FEES);
    dailyRevenue.add(coinIn, swap.protocol_fee_amount, PROTOCOL_FEES);
    dailySupplySideRevenue.add(coinIn, lpFee, METRIC.LP_FEES);
    dailySupplySideRevenue.add(coinIn, swap.ref_fee_amount, REFERRAL_FEES);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: 'Value of every swap on FrostFi concentrated-liquidity pools, from on-chain swap events. Each swap is counted once, on the core-asset side of the pair.',
  Fees: 'Swap fees paid by traders on FrostFi concentrated-liquidity pools. Fees are dynamic: each pool has a base fee from its tier, raised during volatile trading.',
  UserFees: 'Swap fees paid by traders on FrostFi concentrated-liquidity pools.',
  Revenue: 'The protocol\'s share of swap fees, net of referral fees.',
  ProtocolRevenue: 'The protocol\'s share of swap fees, net of referral fees.',
  SupplySideRevenue: 'Swap fees earned by liquidity providers, plus fees paid to referral partners.',
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: 'Swap fees paid by traders, charged on the input coin of each swap.',
  },
  Revenue: {
    [PROTOCOL_FEES]: 'The protocol\'s share of swap fees.',
  },
  ProtocolRevenue: {
    [PROTOCOL_FEES]: 'The protocol\'s share of swap fees.',
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: 'Swap fees earned by liquidity providers.',
    [REFERRAL_FEES]: 'Swap fees paid to referral partners that routed the swap.',
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SUI],
  start: '2026-12-29',
  methodology,
  breakdownMethodology,
};

export default adapter;
