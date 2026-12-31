import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { getStarknetBlockRange, getStarknetEvents } from "../../helpers/starknet";

const starknet = sdk.chains.starknet;

const FACTORY = "0x02a93ef8c7679a5f9b1fcf7286a6e1cadf2e9192be4bcb5cb2d1b39062697527";
// Pair event: Swap(sender, amount_0_in: u256, amount_1_in: u256, amount_0_out: u256, amount_1_out: u256, to)
const SWAP_SELECTOR = starknet.getSelectorFromName("Swap");

// every pair has one of these on a side, the other side (NSTR, nstSTRK, sSTRK) is often unpriced
const QUOTE_TOKENS = [ADDRESSES.starknet.USDC, ADDRESSES.starknet.ETH, ADDRESSES.starknet.STRK];

const address = "core::starknet::contract_address::ContractAddress";
const abis = {
  all_pairs: { name: "all_pairs", type: "function", inputs: [], outputs: [{ type: `core::array::Array::<${address}>` }], state_mutability: "view" },
  token_0: { name: "token_0", type: "function", inputs: [], outputs: [{ type: address }], state_mutability: "view", customType: "address" },
  token_1: { name: "token_1", type: "function", inputs: [], outputs: [{ type: address }], state_mutability: "view", customType: "address" },
};

const uint256 = (data: string[], i: number) => BigInt(data[i]) + (BigInt(data[i + 1]) << 128n);

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  const pairList = await starknet.call({ target: FACTORY, abi: abis.all_pairs });
  const pairs: string[] = pairList.map((pair: any) => starknet.addAddressPadding(pair));
  const token0s: string[] = await starknet.multiCall({ abi: abis.token_0, calls: pairs });
  const token1s: string[] = await starknet.multiCall({ abi: abis.token_1, calls: pairs });
  const pairTokens = new Map(pairs.map((pair, i) => [BigInt(pair), { token0: token0s[i], token1: token1s[i] }]));

  const { fromBlock, toBlock } = await getStarknetBlockRange(options);
  const swaps = await getStarknetEvents({ fromBlock, toBlock, keys: [[SWAP_SELECTOR]] });

  for (const { from_address, data } of swaps) {
    const tokens = pairTokens.get(BigInt(from_address));
    if (!tokens) continue;
    if (QUOTE_TOKENS.includes(tokens.token0)) dailyVolume.add(tokens.token0, uint256(data, 1) + uint256(data, 5));
    else dailyVolume.add(tokens.token1, uint256(data, 3) + uint256(data, 7));
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.STARKNET],
  start: "2024-06-13",
  methodology: {
    Volume: "Swap events emitted by every pair created by the Nostra Pools factory on Starknet, valued on the USDC, ETH or STRK side of each swap.",
  },
};

export default adapter;
