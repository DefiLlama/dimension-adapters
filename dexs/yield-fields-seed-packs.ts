import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Yield Fields CornHub proxy, https://yieldfields.fun/docs
const CORN_HUB = "0x8C1e23Bc90F88DdC8CBA7256798aCbD745072524";

const projectWallets = new Set([
  "0x11ec1bd59efc667c5d9bbb5b5cd365dec8dee2cb", // Former treasury signer
  "0xb44e16db19937b0b0a1c1a238063515b18b97a84", // Game operator
]);

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const packs = await options.getLogs({
    target: CORN_HUB,
    eventAbi: "event PacksPurchased(address indexed purchaser, uint8 indexed packId, uint32 qty, uint256 paid)",
  });
  for (const { purchaser, paid } of packs) {
    if (!projectWallets.has(purchaser.toLowerCase())) dailyVolume.addGasToken(paid);
  }
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-20",
  fetch,
  methodology: {
    Volume: "Gross ETH players spend on Seed Packs at the CornHub, excluding purchases by project wallets.",
  },
};

export default adapter;
