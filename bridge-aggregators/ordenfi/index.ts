import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Verified OrdenFiRouter on Arc Mainnet: https://explorer.arc.io/address/0x11A77a75f468E57Fa8C009F54764E389B4f3fE32?tab=contract
const ORDENFI_ROUTER = "0x11A77a75f468E57Fa8C009F54764E389B4f3fE32";
const ACTION_BRIDGE_CCTP = "0x2feffd6831e9df7d7dec38e57cb0ce65f9a7fb9ebdd39679fd39c8fb02b13883"; // keccak256("BRIDGE_CCTP")

const ORDENFI_ACTION_EVENT =
  "event OrdenFiAction(address indexed user, bytes32 indexed actionType, address indexed tokenIn, address recipient, uint256 amountIn, string tag)";

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const dailyBridgeVolume = options.createBalances();
  const logs = await options.getLogs({ target: ORDENFI_ROUTER, eventAbi: ORDENFI_ACTION_EVENT });

  logs
    .filter((log) => log.actionType === ACTION_BRIDGE_CCTP)
    .forEach((log) => dailyBridgeVolume.add(log.tokenIn, log.amountIn));

  return { dailyBridgeVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // transfers are executed by Circle CCTP
  chains: [CHAIN.ARC],
  start: "2026-12-05",
  fetch,
  methodology: {
    BridgeVolume: "USDC sent from Arc to other chains through the OrdenFi app using Circle CCTP. Same-chain swaps and plain USDC sends are not included.",
  },
};

export default adapter;
