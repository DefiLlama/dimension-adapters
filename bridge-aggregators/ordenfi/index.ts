import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";

// Verified OrdenFiRouter on Arc Mainnet: https://explorer.arc.io/address/0x11A77a75f468E57Fa8C009F54764E389B4f3fE32?tab=contract
const ORDENFI_ROUTER_ARC = "0x11A77a75f468E57Fa8C009F54764E389B4f3fE32";
const NATIVE_ZERO = "0x0000000000000000000000000000000000000000";
// keccak256("BRIDGE_CCTP")
const ACTION_BRIDGE_CCTP = "0x2feffd6831e9df7d7dec38e57cb0ce65f9a7fb9ebdd39679fd39c8fb02b13883";

const ORDENFI_ACTION_EVENT =
  "event OrdenFiAction(address indexed user, bytes32 indexed actionType, address indexed tokenIn, address recipient, uint256 amountIn, string tag)";

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const dailyBridgeVolume = options.createBalances();

  const logs = await options.getLogs({
    target: ORDENFI_ROUTER_ARC,
    eventAbi: ORDENFI_ACTION_EVENT,
  });

  for (const log of logs) {
    if (String(log.actionType).toLowerCase() !== ACTION_BRIDGE_CCTP) continue;
    const tokenIn = String(log.tokenIn).toLowerCase();
    const amountIn = BigInt(log.amountIn);
    if (tokenIn === NATIVE_ZERO) {
      // Arc native gas token is 18-decimal USDC; convert to 6-decimal ERC-20 USDC units.
      dailyBridgeVolume.add(ADDRESSES.arc.USDC, amountIn / 10n ** 12n);
    } else {
      dailyBridgeVolume.add(tokenIn, amountIn);
    }
  }

  return { dailyBridgeVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ARC],
  start: "2026-12-05",
  fetch,
  meta: {
    methodology: {
      BridgeVolume: "Total cross-chain USDC bridge volume routed through OrdenFiRouter on Arc Mainnet via Circle CCTP v2 (OrdenFiAction BRIDGE_CCTP events).",
    },
  },
};

export default adapter;
