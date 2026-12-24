import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// OctopadTrade (https://octopad.trade): Octopad's terminal router on Ink. It buys and sells any coin on Ink with ETH,
// routing through Uniswap v4, Uniswap v3, Calamari and InkySwap pools. Verified on https://explorer.inkonchain.com
const TRADE = "0xacA5307265308cf89834Dad29Ef72bd738308F0f";

// `eth` is the ETH the trader paid (a buy) or received (a sell), before Octopad's fee
const TRADED = "event Traded(address indexed trader, address indexed coin, bool buy, uint256 eth, uint256 coins, uint256 fee)";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const logs = await options.getLogs({ target: TRADE, eventAbi: TRADED });
  logs.forEach((log: any) => dailyVolume.add(ADDRESSES.ink.WETH, log.eth));
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-20", // OctopadTrade deployed at block 64226795
  methodology: {
    Volume: "The ETH side of every buy and sell routed through OctopadTrade, Octopad's terminal router for any coin on Ink.",
  },
};

export default adapter;
