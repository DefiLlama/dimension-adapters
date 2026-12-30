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
const REFERRER_SHARE_SET = "event ReferrerShareSet(uint256 shareBps)";

const SWAP_FEES = "Swap Fees";
const REFERRER_SHARE = "Swap Fees To Referrers";
const TREASURY_SHARE = "Swap Fees To Treasury";
const ZERO = "0x0000000000000000000000000000000000000000";

// The referrer's share of the fee in force at a swap: the last ReferrerShareSet before it, in block and log order, or
// the share at the end of the block before the window.
const referrerShares = async (options: FetchOptions) => {
  const changes = await options.getLogs({ target: ROUTER_V2, eventAbi: REFERRER_SHARE_SET, onlyArgs: false });
  const api = new ChainApi({ chain: options.chain, block: (await options.getFromBlock()) - 1 });
  const initial = await api.call({ target: ROUTER_V2, abi: "uint256:referrerShareBps" });
  const index = (log: any) => Number(log.logIndex ?? log.index);
  const before = (a: any, b: any) => Number(a.blockNumber) - Number(b.blockNumber) || index(a) - index(b);
  changes.sort(before);
  return (swap: any) => BigInt(changes.filter((c: any) => before(c, swap) < 0).pop()?.args.shareBps ?? initial);
};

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
  const paid = v2.filter((log: any) => BigInt(log.args.fee) > 0n);
  const shareAt = paid.some((log: any) => log.args.referrer !== ZERO) ? await referrerShares(options) : () => 0n;
  v2.forEach((log: any) => dailyVolume.add(log.args.tokenOut, BigInt(log.args.amountOut) + BigInt(log.args.fee)));
  for (const log of paid) {
    const { tokenOut, fee, referrer } = log.args;
    const toReferrer = referrer === ZERO ? 0n : (BigInt(fee) * shareAt(log)) / 10000n;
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
