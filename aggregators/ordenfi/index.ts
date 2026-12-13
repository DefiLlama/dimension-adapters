import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Verified OrdenFiRouter on Arc Mainnet: https://explorer.arc.io/address/0x11A77a75f468E57Fa8C009F54764E389B4f3fE32?tab=contract
const ORDENFI_ROUTER = "0x11A77a75f468E57Fa8C009F54764E389B4f3fE32";
const ACTION_SWAP = "0x497a7733c30c446bed91d579fce5ede8c3e0fbcdbe90a491d0a07e91d5b88b71"; // keccak256("SWAP")

const ORDENFI_ACTION_EVENT =
  "event OrdenFiAction(address indexed user, bytes32 indexed actionType, address indexed tokenIn, address recipient, uint256 amountIn, string tag)";

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const dailyVolume = options.createBalances();
  const logs = await options.getLogs({ target: ORDENFI_ROUTER, eventAbi: ORDENFI_ACTION_EVENT });

  logs
    .filter((log) => log.actionType === ACTION_SWAP)
    .forEach((log) => dailyVolume.add(log.tokenIn, log.amountIn));

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // swaps are executed by LI.FI (integrator "ordenfi"), already counted in the LI.FI adapter
  chains: [CHAIN.ARC],
  start: "2026-12-05",
  fetch,
  methodology: {
    Volume: "Value of tokens sold in swaps made through the OrdenFi app on Arc, routed via LI.FI. Cross-chain bridges and plain USDC sends are not included.",
  },
};

export default adapter;
