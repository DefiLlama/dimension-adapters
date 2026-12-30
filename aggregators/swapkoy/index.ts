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

  const v1 = await options.getLogs({ target: ROUTER_V1, eventAbi: SWAPPED_V1 });
  const v2 = await options.getLogs({ target: ROUTER_V2, eventAbi: SWAPPED_V2 });
  [...v1, ...v2].forEach((l: any) => dailyVolume.add(l.tokenIn, l.amountIn));

  const charged = v2.filter((l: any) => BigInt(l.fee) > 0n);
  if (charged.length) {
    const shareBps = BigInt(await options.toApi.call({ target: ROUTER_V2, abi: "uint256:referrerShareBps" }));
    charged.forEach((l: any) => {
      const fee = BigInt(l.fee);
      const toReferrer = l.referrer === ZERO ? 0n : (fee * shareBps) / 10000n;
      dailyFees.add(l.tokenOut, fee, SWAP_FEES);
      dailySupplySideRevenue.add(l.tokenOut, toReferrer, REFERRER_SHARE);
      dailyRevenue.add(l.tokenOut, fee - toReferrer, TREASURY_SHARE);
    });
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
    Volume: "Value of the tokens users sold through the Swapkoy routers.",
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
