import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getHookPoolSwaps, wrapNative } from "../../dexs/xtrahype-dex";

const XTRA_ROUTER = "0x5bD884eebE512E20fD04CA3BA3c6e02959a88642";
const SWAPPED_EVENT = "event Swapped(address indexed sender, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 fee, address feeIn)";

const BPS = 10_000n;
const PIPS = 1_000_000n;

const LABELS = {
  ROUTER_FEES: "Router Fees",
  ROUTER_FEES_TO_PROTOCOL: "Router Fees To Protocol",
  ROUTER_FEES_TO_XLP: "Router Fees To xLP Vault",
  LP_FEES: "Hook Pool LP Fees",
};

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const feeSplitter = await options.api.call({ target: XTRA_ROUTER, abi: "function feeRecipient() view returns (address)" });
  const protocolBps = BigInt(await options.api.call({ target: feeSplitter, abi: "uint16:walletBps" }));

  const routerSwaps = await options.getLogs({ target: XTRA_ROUTER, eventAbi: SWAPPED_EVENT });
  for (const swap of routerSwaps) {
    const token = wrapNative(swap.feeIn);
    const fee = BigInt(swap.fee);
    const toProtocol = (fee * protocolBps) / BPS;
    dailyFees.add(token, fee, LABELS.ROUTER_FEES);
    dailyRevenue.add(token, toProtocol, LABELS.ROUTER_FEES_TO_PROTOCOL);
    dailySupplySideRevenue.add(token, fee - toProtocol, LABELS.ROUTER_FEES_TO_XLP);
  }

  for (const swap of await getHookPoolSwaps(options)) {
    const [token, amountIn] = swap.amount0 < 0n ? [swap.token0, -swap.amount0] : [swap.token1, -swap.amount1];
    const fee = (amountIn * swap.feePips) / PIPS;
    dailyFees.add(token, fee, LABELS.LP_FEES);
    dailySupplySideRevenue.add(token, fee, LABELS.LP_FEES);
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  doublecounted: true, // the hook pools' LP fees are also counted by fees/uniswap-v4
  start: "2026-12-12",
  methodology: {
    Fees: "Fees traders pay on Xtrahype: the router fee on every swap through the Xtrahype router, plus the LP fee on every swap in Xtrahype's own Uniswap v4 pools.",
    Revenue: "The share of the Xtrahype router fee paid to the protocol wallet, as set in the router's fee splitter.",
    ProtocolRevenue: "The share of the Xtrahype router fee paid to the protocol wallet, as set in the router's fee splitter.",
    SupplySideRevenue: "The rest of the Xtrahype router fee, paid to the xLP liquidity vault, plus all LP fees in Xtrahype's own pools, earned by their liquidity providers.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.ROUTER_FEES]: "Fee the Xtrahype router charges on each swap, in the input token or the output token.",
      [LABELS.LP_FEES]: "Dynamic LP fee the XtraHook sets on each swap in Xtrahype's own Uniswap v4 pools.",
    },
    Revenue: {
      [LABELS.ROUTER_FEES_TO_PROTOCOL]: "Share of the router fee the fee splitter pays to the protocol wallet.",
    },
    ProtocolRevenue: {
      [LABELS.ROUTER_FEES_TO_PROTOCOL]: "Share of the router fee the fee splitter pays to the protocol wallet.",
    },
    SupplySideRevenue: {
      [LABELS.ROUTER_FEES_TO_XLP]: "Rest of the router fee, paid to the xLP liquidity vault.",
      [LABELS.LP_FEES]: "LP fees in Xtrahype's own pools, earned by their liquidity providers.",
    },
  },
};

export default adapter;
