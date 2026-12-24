import { FetchOptions, SimpleAdapter } from "../adapters/types";
import ADDRESSES from "../helpers/coreAssets.json";
import { CHAIN } from "../helpers/chains";
import { addOneToken } from "../helpers/prices";

// https://github.com/orbs-network/liquidity-hub/blob/master/script/input/config.json
const LIQUIDITY_HUB = "0x9B350b26B82F3c088e1C0C345a904ee5EB655E15";

// Partner refs that Liquidity Hub tags QuickSwap orders with
const QUICKSWAP_REFS = [
  "0xaa9c9f1cd814ad4284ef1f6c30500563f27339ac",
  "0xefacd63dfc145ffea81e1ed85f48454e3b98f964",
];

const RESOLVED_EVENT = "event Resolved(bytes32 indexed orderHash, address indexed swapper, address indexed ref, address inToken, address outToken, uint256 inAmount, uint256 outAmount)";

const wrapNative = (token: string) => token === ADDRESSES.null ? ADDRESSES.polygon.WMATIC_2 : token;

const fetch = async ({ chain, createBalances, getLogs }: FetchOptions) => {
  const dailyVolume = createBalances();
  const swaps = await getLogs({ target: LIQUIDITY_HUB, eventAbi: RESOLVED_EVENT });

  swaps
    .filter(({ ref }) => QUICKSWAP_REFS.includes(ref.toLowerCase()))
    .forEach(({ inToken, outToken, inAmount, outAmount }) => addOneToken({
      chain,
      balances: dailyVolume,
      token0: wrapNative(inToken),
      amount0: inAmount,
      token1: wrapNative(outToken),
      amount1: outAmount,
    }));

  return { dailyVolume };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.POLYGON],
  start: '2024-11-20',
  methodology: {
    Volume: "Value of QuickSwap trades on Polygon that were filled through Orbs Liquidity Hub.",
  },
}

export default adapter;
