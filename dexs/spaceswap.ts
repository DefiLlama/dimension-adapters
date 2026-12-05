import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// Live SpaceSwap factory on Flare (source name SpaceSwapV2Factory, on-chain version 3).
// Deployed in block 75185178 (2026-11-23 06:46:41 UTC).
const FACTORY = "0x04b5A9533aCE70f4Be7b8fc262659ecd3b3544d4";
const FACTORY_START = "2026-11-22";
const FACTORY_DEPLOY_TS = 1795416401; // block 75185178

// SpaceSwap Swap event is not the Uniswap V2 shape, so getUniV2LogAdapter cannot be used.
// AtomicAMM.sol: event Swap(address indexed sender, address indexed to, address tokenIn, uint256 amountIn, uint256 amountOut);
const SWAP_EVENT = "event Swap(address indexed sender, address indexed to, address tokenIn, uint256 amountIn, uint256 amountOut)";

// Constant-product fee is 0.30% of amountIn (amountIn * 997 / 1000 in AtomicAMM.sol).
// Of that, the treasury accrues amountIn / 2000 = 0.05%, and LPs keep the remaining 0.25%.
const SWAP_FEE = 0.003;
const PROTOCOL_FEE = 0.0005; // amountIn / 2000
const LP_FEE = SWAP_FEE - PROTOCOL_FEE;

async function fetch(options: FetchOptions) {
  const dailyVolume = options.createBalances();

  // Hourly windows can end before the factory has code; calling allPairsLength then fails.
  if (options.endTimestamp > FACTORY_DEPLOY_TS) {
    const length = await options.api.call({ target: FACTORY, abi: "uint256:allPairsLength" });
    const pairs: string[] = await options.api.multiCall({
      target: FACTORY,
      abi: "function allPairs(uint256) view returns (address)",
      calls: Array.from({ length: Number(length) }, (_, i) => i),
    });

    if (pairs.length) {
      const logs = await options.getLogs({ targets: pairs, eventAbi: SWAP_EVENT });
      for (const log of logs) dailyVolume.add(log.tokenIn, log.amountIn);
    }
  }

  const dailyFees = dailyVolume.clone(SWAP_FEE, METRIC.SWAP_FEES);
  const dailyProtocolRevenue = dailyVolume.clone(PROTOCOL_FEE, METRIC.PROTOCOL_FEES);
  const dailySupplySideRevenue = dailyVolume.clone(LP_FEE, METRIC.LP_FEES);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue: dailyProtocolRevenue.clone(),
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
}

const methodology = {
  Volume: "Swap volume on SpaceSwap pairs, counted once on the input token (amountIn from the Swap event).",
  Fees: "0.30% swap fee charged on amountIn (constant-product 997/1000 in AtomicAMM.sol). This rate has been unchanged since the live factory was deployed on 2026-11-22.",
  UserFees: "Same as Fees: traders pay the 0.30% swap fee.",
  Revenue: "The 0.05% treasury cut of amountIn (amountIn / 2000), accrued in the pair and later withdrawn to the SpaceSwap treasury.",
  ProtocolRevenue: "Same as Revenue: the 0.05% treasury cut.",
  SupplySideRevenue: "The remaining 0.25% of amountIn, which stays in the pool for liquidity providers.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "0.30% of each swap's amountIn.",
  },
  UserFees: {
    [METRIC.SWAP_FEES]: "0.30% of each swap's amountIn.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "0.05% of each swap's amountIn, accrued for the treasury.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: "0.05% of each swap's amountIn, accrued for the treasury.",
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "0.25% of each swap's amountIn, kept in the pool for LPs.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.FLARE],
  start: FACTORY_START,
  methodology,
  breakdownMethodology,
};

export default adapter;
