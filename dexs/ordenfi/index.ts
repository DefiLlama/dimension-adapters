import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";

// Payment volume only. Swaps routed by the same contracts are in aggregators/ordenfi.
// Contract list: https://ordenfi.xyz/docs/contracts
const ROUTERS = [
  "0x11A77a75f468E57Fa8C009F54764E389B4f3fE32", // OrdenFiRouter
  "0x0123735279dbF2E327B7ac1071fB470bd72e9CA5", // OrdenFiRouterV2
  "0xa207bb7c8550311a5d255eb6f78207935f2e7523", // OrdenFiRouterV3
];
const DISPERSE = "0x1E24dB5F90a5BaF8e11A4736F835Dfc43dCB23a0"; // OrdenFiDisperse, batch payments
const ESCROW = "0x206ffcc9510E9ffF0F0262D2d7485D8Cc13f023F"; // OrdenFiEscrow

const SEND_ACTIONS = [
  "0x8871bab5db9eccc8cfc81155ca1f8684ef307ee875d710ea5004458ba0b3cda9", // keccak256("SEND_NATIVE")
  "0xabe10091a9dd3b4a136c5c04d76935b6c180b5737ebaee6fd6fb40159e10d874", // keccak256("SEND_ERC20")
];

// Written by the app when a user tops up their own agent wallet, which is not a payment either.
const AGENT_FUNDING_TAG = "ordenfi.xyz:agent-fund";

const abi = {
  action:
    "event OrdenFiAction(address indexed user, bytes32 indexed actionType, address indexed tokenIn, address recipient, uint256 amountIn, string tag)",
  dispersedToken:
    "event DispersedToken(address indexed token, address indexed sender, uint256 totalAmount, uint256 recipientCount)",
  dispersedNative: "event DispersedNative(address indexed sender, uint256 totalAmount, uint256 recipientCount)",
  released:
    "event PaymentReleased(uint256 indexed taskId, address indexed client, address indexed agent, uint256 netAmount, uint256 feeAmount)",
  getTask: "function getTask(uint256) view returns (tuple(uint256 id, address client, address agent, address token, uint256 amount, uint256 createdAt, uint256 deadline, uint8 status, string taskDetailsUri, string proofUri))",
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  const actions = await options.getLogs({ targets: ROUTERS, eventAbi: abi.action });
  actions
    .filter((log) => SEND_ACTIONS.includes(log.actionType.toLowerCase()))
    .filter((log) => log.user.toLowerCase() !== log.recipient.toLowerCase()) // a transfer to yourself is not a payment
    .filter((log) => log.tag !== AGENT_FUNDING_TAG)
    .forEach((log) => dailyVolume.add(log.tokenIn, log.amountIn)); // tokenIn is the null address for native USDC

  const tokenBatches = await options.getLogs({ target: DISPERSE, eventAbi: abi.dispersedToken });
  tokenBatches.forEach((log) => dailyVolume.add(log.token, log.totalAmount));
  const nativeBatches = await options.getLogs({ target: DISPERSE, eventAbi: abi.dispersedNative });
  nativeBatches.forEach((log) => dailyVolume.add(ADDRESSES.null, log.totalAmount));

  // PaymentReleased has no token, so it is read from the task.
  const released = await options.getLogs({ target: ESCROW, eventAbi: abi.released });
  const tasks = await options.api.multiCall({ target: ESCROW, abi: abi.getTask, calls: released.map((log) => log.taskId.toString()) });
  released.forEach((log, i) => dailyVolume.add(tasks[i].token, log.netAmount));

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ARC],
  start: "2026-12-05",
  fetch,
  methodology: {
    Volume:
      "Value of payments made with Ordenfi on Arc: direct sends (by the user or their AI agent), invoice payments, batch payments, and escrow payouts to the worker. Excludes swaps, bridge transfers, deposits still held in escrow, transfers a wallet makes to itself, and top-ups of a user's own agent wallet.",
  },
};

export default adapter;
