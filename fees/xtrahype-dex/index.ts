// Xtrahype DEX fees on Elysium:
// 1. Router fee: XtraRouter takes feeBps (10 bps today) of each swap, in the input token or, for some output tokens,
//    the output token. It goes to a splitter that pays `walletBps` to the protocol wallet and the rest to the XLP
//    vault (the liquidity vault anyone can deposit into). Both numbers are read on-chain, so a change of split shows up.
// 2. LP fees in Xtrahype's own hook pools: they go to the liquidity providers of those pools.
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { hookPoolSwaps } from "../../dexs/xtrahype-dex";

// XtraRouter, the Xtrahype swap router on Elysium
const XTRA_ROUTER = "0x5bD884eebE512E20fD04CA3BA3c6e02959a88642";
const SWAPPED_EVENT =
  "event Swapped(address indexed sender, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 fee, address feeIn)";

const BPS = 10_000n;
const PIPS = 1_000_000n;

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // Where router fees go, and the protocol's share, at the end of the window.
  const recipient: string = await options.api.call({ target: XTRA_ROUTER, abi: "address:feeRecipient" });
  // The splitter has walletBps(). If the router ever pays an address without it, the split is unknown: the router fee
  // then counts in Fees only, not as anyone's revenue.
  const walletBps = await options.api.call({ target: recipient, abi: "uint16:walletBps", permitFailure: true });
  const protocolBps = walletBps === null || walletBps === undefined ? null : BigInt(walletBps);

  // 1. router fees
  const swaps = await options.getLogs({ target: XTRA_ROUTER, eventAbi: SWAPPED_EVENT });
  for (const s of swaps) {
    const fee = BigInt(s.fee);
    if (fee === 0n) continue;
    dailyFees.add(s.feeIn, fee, "Router fee");
    dailyUserFees.add(s.feeIn, fee, "Router fee");
    if (protocolBps === null) continue; // split unknown: see above
    const toProtocol = (fee * protocolBps) / BPS;
    dailyRevenue.add(s.feeIn, toProtocol, "Router fee to the protocol");
    dailySupplySideRevenue.add(s.feeIn, fee - toProtocol, "Router fee to the XLP vault");
  }

  // 2. hook-pool LP fees (fee in pips of the amount paid in)
  for (const s of await hookPoolSwaps(options)) {
    const fee = (s.amountIn * s.feePips) / PIPS;
    if (fee === 0n) continue;
    dailyFees.add(s.token, fee, "Hook pool LP fee");
    dailyUserFees.add(s.token, fee, "Hook pool LP fee");
    dailySupplySideRevenue.add(s.token, fee, "Hook pool LP fee");
  }

  return { dailyFees, dailyUserFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ELYSIUM],
  // the hook-pool LP fees are also in Elysium's Uniswap v4 PoolManager, which fees/uniswap-v4 tracks
  doublecounted: true,
  start: "2026-12-11",
  // Only for a router fee whose split cannot be read (fee recipient without walletBps): it is then in Fees alone.
  skipBreakdownValidation: true,
  methodology: {
    Fees: "Router fee on every swap through the Xtrahype router, plus the LP fee paid on every swap in Xtrahype's own Uniswap v4 hook pools.",
    UserFees: "Router fee on every swap through the Xtrahype router, plus the LP fee on every swap in Xtrahype's own Uniswap v4 hook pools: traders pay both.",
    Revenue: "The protocol wallet's share of the router fee (the fee splitter's walletBps, read on-chain; 50% today).",
    ProtocolRevenue: "The protocol wallet's share of the router fee (the fee splitter's walletBps, read on-chain; 50% today).",
    SupplySideRevenue: "The rest of the router fee, which goes to the XLP liquidity vault, plus all hook-pool LP fees, which go to the pools' liquidity providers.",
  },
  breakdownMethodology: {
    Fees: {
      "Router fee": "feeBps (10 bps today) of each swap through the Xtrahype router.",
      "Hook pool LP fee": "The dynamic LP fee XtraHook sets on each swap in Xtrahype's own pools.",
    },
    UserFees: {
      "Router fee": "feeBps (10 bps today) of each swap through the Xtrahype router, paid by the trader.",
      "Hook pool LP fee": "The dynamic LP fee XtraHook sets on each swap in Xtrahype's own pools, paid by the trader.",
    },
    Revenue: { "Router fee to the protocol": "The wallet share of the router fee." },
    ProtocolRevenue: { "Router fee to the protocol": "The wallet share of the router fee." },
    SupplySideRevenue: {
      "Router fee to the XLP vault": "The rest of the router fee, paid to the XLP vault.",
      "Hook pool LP fee": "LP fees in Xtrahype's own pools, earned by their liquidity providers.",
    },
  },
};

export default adapter;
