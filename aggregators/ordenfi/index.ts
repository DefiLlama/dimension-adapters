import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { isCoreAsset } from "../../helpers/prices";

// Verified OrdenFiRouter v1 on Arc Mainnet: https://explorer.arc.io/address/0x11A77a75f468E57Fa8C009F54764E389B4f3fE32?tab=contract
const ORDENFI_ROUTER_V1 = "0x11A77a75f468E57Fa8C009F54764E389B4f3fE32";
// Verified OrdenFiRouterV2 on Arc Mainnet: https://explorer.arc.io/address/0x0123735279dbF2E327B7ac1071fB470bd72e9CA5?tab=contract
const ORDENFI_ROUTER_V2 = "0x0123735279dbF2E327B7ac1071fB470bd72e9CA5";

const ACTION_SWAP = "0x497a7733c30c446bed91d579fce5ede8c3e0fbcdbe90a491d0a07e91d5b88b71"; // keccak256("SWAP")
const NATIVE = ADDRESSES.null;
const PROTOCOL_SWAP_FEES = "Protocol Swap Fees";
const PARTNER_FEES = "Partner Fees";

const ORDENFI_ACTION_EVENT =
  "event OrdenFiAction(address indexed user, bytes32 indexed actionType, address indexed tokenIn, address recipient, uint256 amountIn, string tag)";

const SWAP_EXECUTED_V2_EVENT =
  "event SwapExecutedV2(address indexed payer, address indexed recipient, address indexed tokenOut, address tokenIn, uint256 amountIn, uint256 grossOut, uint256 netOut, uint256 protocolFee, address partnerRecipient, uint256 partnerFee, bytes32 routeHash)";

const isNative = (token: string) => token.toLowerCase() === NATIVE;

const addTokenAmount = (
  balances: ReturnType<FetchOptions["createBalances"]>,
  token: string,
  amount: bigint,
  label?: string,
) => {
  if (amount <= 0n) return;
  if (isNative(token)) {
    balances.addGasToken(amount, label);
  } else {
    balances.add(token, amount, label);
  }
};

const addSwapVolume = (
  balances: ReturnType<FetchOptions["createBalances"]>,
  chain: string,
  tokenIn: string,
  amountIn: bigint,
  tokenOut: string,
  amountOut: bigint,
) => {
  const isPriced = (token: string) => isNative(token) || isCoreAsset(chain, token);
  if (!isPriced(tokenIn) && isPriced(tokenOut)) {
    addTokenAmount(balances, tokenOut, amountOut);
  } else {
    addTokenAmount(balances, tokenIn, amountIn);
  }
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const v1Logs = await options.getLogs({
    target: ORDENFI_ROUTER_V1,
    eventAbi: ORDENFI_ACTION_EVENT,
  });

  for (const log of v1Logs) {
    if (String(log.actionType).toLowerCase() !== ACTION_SWAP) continue;
    addTokenAmount(dailyVolume, String(log.tokenIn), BigInt(log.amountIn));
  }

  const v2Logs = await options.getLogs({
    target: ORDENFI_ROUTER_V2,
    eventAbi: SWAP_EXECUTED_V2_EVENT,
  });

  for (const log of v2Logs) {
    const tokenIn = String(log.tokenIn);
    const tokenOut = String(log.tokenOut);
    const amountIn = BigInt(log.amountIn);
    const grossOut = BigInt(log.grossOut);
    const protocolFee = BigInt(log.protocolFee);
    const partnerFee = BigInt(log.partnerFee);

    addSwapVolume(dailyVolume, options.chain, tokenIn, amountIn, tokenOut, grossOut);

    if (protocolFee > 0n) {
      addTokenAmount(dailyFees, tokenOut, protocolFee, PROTOCOL_SWAP_FEES);
      addTokenAmount(dailyRevenue, tokenOut, protocolFee, PROTOCOL_SWAP_FEES);
      addTokenAmount(dailyProtocolRevenue, tokenOut, protocolFee, PROTOCOL_SWAP_FEES);
    }
    if (partnerFee > 0n) {
      addTokenAmount(dailyFees, tokenOut, partnerFee, PARTNER_FEES);
      addTokenAmount(dailySupplySideRevenue, tokenOut, partnerFee, PARTNER_FEES);
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
};

const breakdownMethodology = {
  Fees: {
    [PROTOCOL_SWAP_FEES]:
      "Optional protocol fee deducted from swap output on OrdenFiRouterV2 and sent to the OrdenFi treasury.",
    [PARTNER_FEES]:
      "Optional Developer API partner integrator fee (0-100 bps) deducted from swap output and paid directly to partner recipients.",
  },
  Revenue: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol swap fees retained by the OrdenFi treasury.",
  },
  ProtocolRevenue: {
    [PROTOCOL_SWAP_FEES]:
      "Protocol swap fees retained by the OrdenFi treasury.",
  },
  SupplySideRevenue: {
    [PARTNER_FEES]:
      "Integrator fees paid directly on-chain to Developer API partner recipients.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true,
  chains: [CHAIN.ARC],
  start: "2026-12-05",
  fetch,
  methodology: {
    Volume:
      "Total swap volume routed through OrdenFiRouter v1 and OrdenFiRouterV2 on Arc Mainnet.",
    Fees:
      "Optional protocol fee and Developer API partner integrator fees deducted from swap output on OrdenFiRouterV2.",
    Revenue:
      "Protocol swap fees sent to the OrdenFi treasury.",
    ProtocolRevenue:
      "Protocol swap fees retained by the OrdenFi treasury.",
    SupplySideRevenue:
      "Optional integrator fees paid directly to Developer API partner recipients.",
  },
  breakdownMethodology,
};

export default adapter;
