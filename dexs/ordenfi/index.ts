import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";

const ORDENFI_ROUTER_ARC = "0x11A77a75f468E57Fa8C009F54764E389B4f3fE32";
const NATIVE_ZERO = "0x0000000000000000000000000000000000000000";

const ORDENFI_ACTION_EVENT =
  "event OrdenFiAction(address indexed user, bytes32 indexed actionType, address indexed tokenIn, address recipient, uint256 amountIn, string tag)";

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const dailyVolume = options.createBalances();

  const logs = await options.getLogs({
    target: ORDENFI_ROUTER_ARC,
    eventAbi: ORDENFI_ACTION_EVENT,
  });

  for (const log of logs) {
    const tokenIn = String(log.tokenIn).toLowerCase();
    const amountIn = BigInt(log.amountIn);
    if (tokenIn === NATIVE_ZERO) {
      // Arc native gas token is 18-decimal USDC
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
  adapter: {
    [CHAIN.ARC]: {
      fetch,
      start: "2026-12-05",
      meta: {
        methodology: {
          Volume:
            "Total on-chain volume routed through OrdenFiRouter on Arc Mainnet (swaps, CCTP v2 bridges, and routed stablecoin transfers via OrdenFiAction events).",
        },
      },
    },
  },
};

export default adapter;
