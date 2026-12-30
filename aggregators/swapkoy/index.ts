import { ChainApi } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Both routers serve swaps; v2 adds native ether, plain allowances and an output fee (0 at launch).
const ROUTER_V1 = "0x6F41d20ccacD55c2FAf871Ead45d3659fF4e90A4";
const ROUTER_V2 = "0x41d256AC170254c15bB890De41d1eCCEC95870Af";

const SWAPPED_V1 =
  "event Swapped(address indexed sender, address indexed recipient, address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut)";
const SWAPPED_V2 =
  "event Swapped(address indexed sender, address indexed recipient, address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut, uint256 fee, address referrer)";

const SWAP_FEES = "Swap Fees";
const REFERRER_SHARE = "Swap Fees To Referrers";
const TREASURY_SHARE = "Swap Fees To Treasury";
const ZERO = "0x0000000000000000000000000000000000000000";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // Volume is what each swap delivered (net output plus fee). The event's amountIn is the requested amount: the router
  // refunds any input a route did not use, so amountIn could count tokens that were never swapped.
  const v1 = await options.getLogs({ target: ROUTER_V1, eventAbi: SWAPPED_V1 });
  v1.forEach((l: any) => dailyVolume.add(l.tokenOut, l.amountOut));

  const v2 = await options.getLogs({ target: ROUTER_V2, eventAbi: SWAPPED_V2, onlyArgs: false });
  for (const log of v2) {
    const { tokenOut, amountOut, fee, referrer } = log.args;
    dailyVolume.add(tokenOut, BigInt(amountOut) + BigInt(fee));
    if (BigInt(fee) === 0n) continue;

    let toReferrer = 0n;
    if (referrer !== ZERO) {
      // the share in force at the swap, not at the end of the window
      const api = new ChainApi({ chain: options.chain, block: Number(log.blockNumber) });
      const shareBps = await api.call({ target: ROUTER_V2, abi: "uint256:referrerShareBps" });
      toReferrer = (BigInt(fee) * BigInt(shareBps)) / 10000n;
    }
    dailyFees.add(tokenOut, fee, SWAP_FEES);
    dailySupplySideRevenue.add(tokenOut, toReferrer, REFERRER_SHARE);
    dailyRevenue.add(tokenOut, BigInt(fee) - toReferrer, TREASURY_SHARE);
  }

  return { dailyVolume, dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2026-11-09",
  methodology: {
    Volume: "Value of the tokens that swaps through the Swapkoy routers delivered, before the fee.",
    Fees: "Fee taken from the tokens users receive. It is 0 at launch and capped at 0.5% in the router contract.",
    UserFees: "All fees are paid by the users who swap.",
    Revenue: "Swap fees minus the part paid to referrers.",
    ProtocolRevenue: "Swap fees kept by the Swapkoy treasury.",
    SupplySideRevenue: "Part of the swap fees paid to the referrer that brought the swap.",
  },
  breakdownMethodology: {
    Fees: { [SWAP_FEES]: "Fee taken from the tokens users receive." },
    UserFees: { [SWAP_FEES]: "Fee taken from the tokens users receive." },
    Revenue: { [TREASURY_SHARE]: "Swap fees kept by the Swapkoy treasury." },
    ProtocolRevenue: { [TREASURY_SHARE]: "Swap fees kept by the Swapkoy treasury." },
    SupplySideRevenue: { [REFERRER_SHARE]: "Part of the swap fees paid to referrers." },
  },
};

export default adapter;
