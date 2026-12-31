import * as sdk from "@defillama/sdk";
import { ethers } from "ethers";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { addOneToken } from "../../helpers/prices";
import { queryAllium } from "../../helpers/allium";

// Uniswap V2 fork, factory from the uswap-me TVL adapter (DefiLlama-Adapters registries/uniswapV2.js)
const FACTORY = "TQ4F8Gr1qRKcMva64qYweAJNAVtgfj6ZJd";
const SWAP_TOPIC = "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822";
const SWAP_FEE = 0.003;
// factory feeTo TT3yox9EXP54G3du4CzmqMoRY5TacNshYk is set; pairs mint 1/6 of fee growth to it
const PROTOCOL_SHARE = 1 / 6;

const fetch = async (options: FetchOptions) => {
  // Tron RPCs only serve eth_call at the latest block; pairs and their tokens never change
  const api = new sdk.ChainApi({ chain: CHAIN.TRON });
  const pairs: string[] = await api.fetchList({ lengthAbi: "uint256:allPairsLength", itemAbi: "function allPairs(uint256) view returns (address)", target: FACTORY });
  const token0s: string[] = await api.multiCall({ abi: "address:token0", calls: pairs });
  const token1s: string[] = await api.multiCall({ abi: "address:token1", calls: pairs });
  const pairTokens: Record<string, [string, string]> = {};
  pairs.forEach((pair, i) => { pairTokens[sdk.util.tronToEvmAddress(pair).toLowerCase()] = [token0s[i], token1s[i]]; });

  const swaps: { pair: string; data: string }[] = await queryAllium(`
    select lower(address_evm) as pair, data
    from tron.raw.logs
    where block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      and block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      and topic0 = '${SWAP_TOPIC}'
      and lower(address_evm) in (${Object.keys(pairTokens).map((a) => `'${a}'`).join(",")})
  `);

  const dailyVolume = options.createBalances();
  const coder = ethers.AbiCoder.defaultAbiCoder();
  for (const { pair, data } of swaps) {
    const [token0, token1] = pairTokens[pair];
    const [amount0In, amount1In, amount0Out, amount1Out] = coder.decode(["uint256", "uint256", "uint256", "uint256"], data);
    addOneToken({ chain: options.chain, balances: dailyVolume, token0, token1, amount0: amount0In, amount1: amount1In });
    addOneToken({ chain: options.chain, balances: dailyVolume, token0, token1, amount0: amount0Out, amount1: amount1Out });
  }

  const dailyFees = dailyVolume.clone(SWAP_FEE, METRIC.SWAP_FEES);
  const dailyRevenue = dailyVolume.clone(SWAP_FEE * PROTOCOL_SHARE, "Swap Fees To Protocol");
  const dailySupplySideRevenue = dailyVolume.clone(SWAP_FEE * (1 - PROTOCOL_SHARE), "Swap Fees To LPs");

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.TRON],
  start: "2020-10-28",
  dependencies: [Dependencies.ALLIUM],
  methodology: {
    Volume: "Value of tokens swapped on Uswap pairs on Tron.",
    Fees: "A 0.3% fee paid by traders on every swap.",
    UserFees: "A 0.3% fee paid by traders on every swap.",
    Revenue: "One sixth of the 0.3% swap fee (0.05% of volume), minted as LP tokens to the Uswap fee address.",
    ProtocolRevenue: "One sixth of the 0.3% swap fee (0.05% of volume), minted as LP tokens to the Uswap fee address.",
    SupplySideRevenue: "Five sixths of the 0.3% swap fee (0.25% of volume), kept in the pools for liquidity providers.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: "A 0.3% fee paid by traders on every swap.",
    },
    UserFees: {
      [METRIC.SWAP_FEES]: "A 0.3% fee paid by traders on every swap.",
    },
    Revenue: {
      "Swap Fees To Protocol": "One sixth of the swap fee, minted as LP tokens to the Uswap fee address.",
    },
    ProtocolRevenue: {
      "Swap Fees To Protocol": "One sixth of the swap fee, minted as LP tokens to the Uswap fee address.",
    },
    SupplySideRevenue: {
      "Swap Fees To LPs": "Five sixths of the swap fee, kept in the pools for liquidity providers.",
    },
  },
};

export default adapter;
