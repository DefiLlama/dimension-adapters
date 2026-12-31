import { CHAIN } from "../helpers/chains";
import { FetchOptions, SimpleAdapter, FetchResultFees } from "../adapters/types";
import { toncenterPost } from "./ton";

interface TonLstExportConfigs {
  poolAddress: string;
  // Optional override for the protocol's commission as a percentage (0-100).
  // When omitted, the helper reads `governance_fee` directly from the pool's
  // get_pool_full_data() on-chain. The on-chain value is preferred so the
  // adapter stays correct when the pool's governance updates the rate.
  feeShareRatio?: number;
  methodology?: any;
}

// `get_pool_full_data` is the canonical getter on the TON Liquid Staking
// Protocol pool contract — see the official interface spec at
// https://github.com/ton-blockchain/liquid-staking-contract/blob/main/docs/get-method-interface.md
//
// Stack layout (with `tvm.Slice` input arg that the contract ignores):
//   stack[0]  : input slice echoed back by the runtime
//   stack[3]  : total_balance         (TON accounted by the pool, in nanoton)
//   stack[12] : governance_fee        (share of pool profit sent to governance,
//                                      encoded as a 24-bit fraction of 2**24;
//                                      stack[13] in the newer layout)
//   stack[14] : supply                (number of pool jettons issued;
//                                      stack[18] in the newer layout)
const STACK_TOTAL_BALANCE = 3;
// The getter has two layouts, told apart by length (the echoed input slice
// included): 31 values in the original contract (Tonstakers, Stakee), and 35
// in its newer version (KTON), which adds instant_withdrawal_fee,
// accrued_governance_fee, disbalance_tolerance and
// credit_start_prior_elections_end before supply. total_balance is at the
// same place in both.
const STACK_LAYOUTS: Record<number, { governanceFee: number; supply: number }> = {
  31: { governanceFee: 12, supply: 14 },
  35: { governanceFee: 13, supply: 18 },
};
const GOVERNANCE_FEE_DENOM = 2 ** 24; // per the 24-bit encoding in the spec

interface PoolSnapshot {
  totalBalance: number;
  supply: number;
  governanceFeeFraction: number; // 0..1, e.g. 0.16 for Tonstakers
}

// Toncenter serves past state at any seqno except ~1-2 days old ones, where most of its liteservers
// fail with "cannot load state ... gc'd" and ~1 call in 5 succeeds (2026-11-07). The sdk retries 4
// times, so retry that error a few more rounds. Match the prefix, the sdk cuts the message short.
const STATE_GC_ROUNDS = 6;

export async function runGetMethodAtSeqno(payload: any) {
  for (let round = 1; ; round++) {
    try {
      return await toncenterPost({ path: 'runGetMethod', body: payload, version: 2 });
    } catch (e: any) {
      if (round >= STATE_GC_ROUNDS || !String(e?.message).includes('cannot load state')) throw e;
    }
  }
}

async function fetchPoolSnapshot(blockNumber: number, poolAddress: string): Promise<PoolSnapshot> {
  const payload = {
    address: poolAddress,
    method: "get_pool_full_data",
    stack: [
      [
        "tvm.Slice",
        "te6cckEBAQEAJAAAQ4AbUzrTQYTUv8s/I9ds2TSZgRjyrgl2S2LKcZMEFcxj6PARy3rF",
      ],
    ],
    seqno: blockNumber,
  };

  const data = await runGetMethodAtSeqno(payload);
  const stack = data.result.stack;
  const layout = STACK_LAYOUTS[stack.length];
  if (!layout) {
    throw new Error(`Unknown get_pool_full_data layout: ${stack.length} values`);
  }
  const totalBalance = parseInt(stack[STACK_TOTAL_BALANCE][1], 16);
  const supply = parseInt(stack[layout.supply][1], 16);
  const governanceFeeRaw = parseInt(stack[layout.governanceFee][1], 16);
  return {
    totalBalance,
    supply,
    governanceFeeFraction: governanceFeeRaw / GOVERNANCE_FEE_DENOM,
  };
}

const fetchFees = async (options: FetchOptions, config: TonLstExportConfigs): Promise<FetchResultFees> => {
  const fromBlock = await options.getFromBlock();
  const toBlock = await options.getToBlock();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const yesterday = await fetchPoolSnapshot(fromBlock, config.poolAddress);
  const today = await fetchPoolSnapshot(toBlock, config.poolAddress);

  if (!yesterday.totalBalance || !today.totalBalance) {
    throw new Error('Invalid data');
  }

  // Net rewards distributed to depositors over the window. The pool's share
  // rate (total_balance / supply) grows by the per-jetton yield NET of the
  // governance fee, so multiplying by today's supply converts the rate delta
  // back into total TON paid out to depositors.
  const depositorRewardsTon =
    ((today.totalBalance / today.supply) - (yesterday.totalBalance / yesterday.supply))
    * (today.supply / 1e9);

  // Prefer the on-chain governance_fee snapshot (today's value). Fall back to
  // the explicit feeShareRatio override only when the pool exposes no fee
  // field (governanceFeeFraction === 0 with config.feeShareRatio set).
  const feeFraction = config.feeShareRatio !== undefined
    ? config.feeShareRatio / 100
    : today.governanceFeeFraction;

  // depositorRewards = totalRewards * (1 - feeFraction)  =>  totalRewards = depositorRewards / (1 - feeFraction)
  // For pools with no governance fee, totalRewards == depositorRewards (no fee inflation needed).
  const totalRewardsTon = feeFraction < 1
    ? depositorRewardsTon / (1 - feeFraction)
    : depositorRewardsTon;
  const protocolRewardsTon = totalRewardsTon - depositorRewardsTon;

  dailyFees.addCGToken("the-open-network", totalRewardsTon, 'TON Staking Rewards');
  dailyRevenue.addCGToken("the-open-network", protocolRewardsTon, 'Staking Rewards Protocol Commission');
  dailySupplySideRevenue.addCGToken("the-open-network", depositorRewardsTon, 'Staking Rewards To Stakers');

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

export function tonLstExport(exportConfig: TonLstExportConfigs) {
  const adapter: SimpleAdapter = {
    version: 1,
    methodology: exportConfig.methodology ?? {
      Fees: 'TON staking rewards earned by the pool from validators.',
      UserFees: 'TON staking rewards earned on user deposits.',
      Revenue: 'Share of staking rewards retained by pool governance (read on-chain from the pool contract).',
      ProtocolRevenue: 'Share of staking rewards retained by pool governance.',
      SupplySideRevenue: 'Net staking rewards distributed to LST holders after commission/protocol fees.',
    },
    breakdownMethodology: {
      Fees: {
        'TON Staking Rewards': 'All rewards collected from TON Liquid Staking.',
      },
      Revenue: {
        'Staking Rewards Protocol Commission': 'Amount of rewards are collected by protocol.',
      },
      SupplySideRevenue: {
        'Staking Rewards To Stakers': 'Net staking rewards distributed to LST holders after commission/protocol fees.',
      },
    },
    fetch: (options: FetchOptions) => fetchFees(options, exportConfig),
    chains: [CHAIN.TON],
  };
  return adapter;
}
