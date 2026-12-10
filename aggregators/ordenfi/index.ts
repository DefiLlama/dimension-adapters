import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";

const ORDENFI_ROUTER_ARC = "0x11A77a75f468E57Fa8C009F54764E389B4f3fE32";
const NATIVE_ZERO = "0x0000000000000000000000000000000000000000";
// keccak256("SWAP")
const ACTION_SWAP = "0x497a7733c30c446bed91d579fce5ede8c3e0fbcdbe90a491d0a07e91d5b88b71";

const ORDENFI_ACTION_EVENT =
  "event OrdenFiAction(address indexed user, bytes32 indexed actionType, address indexed tokenIn, address recipient, uint256 amountIn, string tag)";

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const dailyVolume = options.createBalances();

  const logs = await options.getLogs({
    target: ORDENFI_ROUTER_ARC,
    eventAbi: ORDENFI_ACTION_EVENT,
  });

  for (const log of logs) {
    if (String(log.actionType).toLowerCase() !== ACTION_SWAP) continue;
    const tokenIn = String(log.tokenIn).toLowerCase();
    const amountIn = BigInt(log.amountIn);
    if (tokenIn === NATIVE_ZERO) {
      dailyVolume.add(ADDRESSES.null, amountIn);
    } else {
      dailyVolume.add(tokenIn, amountIn);
    }
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ARC],
  start: "2026-12-05",
  fetch,
  meta: {
    methodology: {
      Volume: "Total swap volume routed through OrdenFiRouter on Arc Mainnet via OrdenFiAction (SWAP) events.",
    },
  },
};

export default adapter;
