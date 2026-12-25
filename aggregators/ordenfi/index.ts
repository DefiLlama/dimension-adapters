import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { isCoreAsset } from "../../helpers/prices";

// Verified OrdenFiRouter on Arc Mainnet: https://explorer.arc.io/address/0x11A77a75f468E57Fa8C009F54764E389B4f3fE32?tab=contract
const ORDENFI_ROUTER_V1 = "0x11A77a75f468E57Fa8C009F54764E389B4f3fE32";
// Verified OrdenFiRouterV2 on Arc Mainnet: https://explorer.arc.io/address/0x0123735279dbF2E327B7ac1071fB470bd72e9CA5?tab=contract
const ORDENFI_ROUTER_V2 = "0x0123735279dbF2E327B7ac1071fB470bd72e9CA5";
// Verified OrdenFiRouterV3 on Arc Mainnet: https://explorer.arc.io/address/0xa207bb7c8550311a5d255eb6f78207935f2e7523?tab=contract
const ORDENFI_ROUTER_V3 = "0xa207bb7c8550311a5d255eb6f78207935f2e7523";
const ACTION_SWAP = "0x497a7733c30c446bed91d579fce5ede8c3e0fbcdbe90a491d0a07e91d5b88b71"; // keccak256("SWAP")

const ORDENFI_ACTION_EVENT =
  "event OrdenFiAction(address indexed user, bytes32 indexed actionType, address indexed tokenIn, address recipient, uint256 amountIn, string tag)";
const SWAP_EXECUTED_V2_EVENT =
  "event SwapExecutedV2(address indexed payer, address indexed recipient, address indexed tokenOut, address tokenIn, uint256 amountIn, uint256 grossOut, uint256 netOut, uint256 protocolFee, address partnerRecipient, uint256 partnerFee, bytes32 routeHash)";

const PROTOCOL_FEES = "Protocol Swap Fees";
const PROTOCOL_FEES_TO_TREASURY = "Protocol Swap Fees To Treasury";
const PARTNER_FEES = "Partner Fees";
const PARTNER_FEES_TO_INTEGRATORS = "Partner Fees To Integrators";

const isPriced = (token: string) => token === ADDRESSES.null || isCoreAsset(CHAIN.ARC, token);

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const v1Logs = await options.getLogs({ target: ORDENFI_ROUTER_V1, eventAbi: ORDENFI_ACTION_EVENT });
  v1Logs
    .filter((log) => log.actionType === ACTION_SWAP)
    .forEach((log) => dailyVolume.add(log.tokenIn, log.amountIn));

  const v2v3Logs = await options.getLogs({
    targets: [ORDENFI_ROUTER_V2, ORDENFI_ROUTER_V3],
    eventAbi: SWAP_EXECUTED_V2_EVENT,
  });
  v2v3Logs.forEach((log) => {
    if (!isPriced(log.tokenIn) && isPriced(log.tokenOut)) dailyVolume.add(log.tokenOut, log.grossOut);
    else dailyVolume.add(log.tokenIn, log.amountIn);

    dailyFees.add(log.tokenOut, log.protocolFee, PROTOCOL_FEES);
    dailyRevenue.add(log.tokenOut, log.protocolFee, PROTOCOL_FEES_TO_TREASURY);
    dailyFees.add(log.tokenOut, log.partnerFee, PARTNER_FEES);
    dailySupplySideRevenue.add(log.tokenOut, log.partnerFee, PARTNER_FEES_TO_INTEGRATORS);
  });

  return { dailyVolume, dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // swaps settle through LI.FI, KyberSwap, or Uniswap, which already count them
  chains: [CHAIN.ARC],
  start: "2026-12-05",
  fetch,
  methodology: {
    Volume: "Value of tokens swapped through the OrdenFi routers (v1, v2, and v3) on Arc, settled via LI.FI, KyberSwap, or Uniswap. Cross-chain bridges and plain USDC sends are not included.",
    Fees: "Protocol fee and partner integrator fee taken from the output of swaps routed through OrdenFiRouterV2 and OrdenFiRouterV3.",
    Revenue: "Protocol fee taken from OrdenFiRouterV2 and OrdenFiRouterV3 swaps, sent to the OrdenFi treasury.",
    ProtocolRevenue: "Protocol fee taken from OrdenFiRouterV2 and OrdenFiRouterV3 swaps, sent to the OrdenFi treasury.",
    SupplySideRevenue: "Partner integrator fee taken from OrdenFiRouterV2 and OrdenFiRouterV3 swaps, paid to the partner's recipient address.",
  },
  breakdownMethodology: {
    Fees: {
      [PROTOCOL_FEES]: "OrdenFi protocol fee (up to 1%) taken from the swap output on OrdenFiRouterV2 and OrdenFiRouterV3.",
      [PARTNER_FEES]: "Partner integrator fee (up to 1%) taken from the swap output on OrdenFiRouterV2 and OrdenFiRouterV3.",
    },
    Revenue: {
      [PROTOCOL_FEES_TO_TREASURY]: "Protocol fee sent to the OrdenFi treasury.",
    },
    ProtocolRevenue: {
      [PROTOCOL_FEES_TO_TREASURY]: "Protocol fee sent to the OrdenFi treasury.",
    },
    SupplySideRevenue: {
      [PARTNER_FEES_TO_INTEGRATORS]: "Partner fee paid to the integrator's recipient address.",
    },
  },
};

export default adapter;
