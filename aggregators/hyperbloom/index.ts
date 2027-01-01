import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

// Same arguments, different name: the Ink router is a newer build that logs BloomSwap instead of TransformedERC20.
const SWAP_ARGS = "(address indexed taker, address inputToken, address outputToken, uint256 inputTokenAmount, uint256 outputTokenAmount)";

// HyperBloom's own fee on a swap and the part of it that goes to the Ink ecosystem fund, by the time they took effect.
// Fees that API partners add for themselves are not included.
type Rate = { from: number; fee: number; fundShare: number };

const chainConfig: Record<string, { routers: string[]; eventAbi: string; rates: Rate[]; start: string }> = {
  [CHAIN.HYPERLIQUID]: {
    routers: [
      "0x4212a77e4533eca49643d7b731f5fb1b2782fe94", // new
      "0x74cddb25b3f230200b28d79ce85c43991648954a", // old
    ],
    eventAbi: `event TransformedERC20${SWAP_ARGS}`,
    rates: [
      { from: 0, fee: 0.00025, fundShare: 0 }, // 0.025%
      { from: 1798156800, fee: 0, fundShare: 0 }, // no fee on HyperEVM since 2026-12-25
    ],
    start: "2025-05-31",
  },
  [CHAIN.INK]: {
    routers: ["0x35C679c7e32708Dc46e67d22F756fB9Ea965b742"],
    eventAbi: `event BloomSwap${SWAP_ARGS}`,
    rates: [
      { from: 0, fee: 0.0005, fundShare: 0 }, // 0.05%
      // Since 2026-12-27 11:00 UTC every swap pays half of the fee to the fund, 0xee4E85A823484c4564D98032A915AeCAC5b9e3b0:
      // https://explorer.inkonchain.com/tx/0xf4db9f0eb77e66cef44c8c4a84ab85aaaead6716c8b608712aefe7420d029902
      { from: 1798369200, fee: 0.0005, fundShare: 0.5 },
      { from: 1798800540, fee: 0.001, fundShare: 0.5 }, // 0.1% since 2027-01-01 10:49 UTC
    ],
    start: "2026-12-19",
  },
};

const LABELS = {
  FEES: "Swap Fees",
  PROTOCOL: "Swap Fees To HyperBloom",
  FUND: "Swap Fees To Ink Ecosystem Fund",
};
const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

const fetch = async (options: FetchOptions) => {
  const { chain, createBalances, getLogs, startTimestamp } = options;
  const { routers, eventAbi, rates } = chainConfig[chain];
  const dailyVolume = createBalances();

  const logs = await getLogs({ targets: routers, eventAbi });
  for (const { inputToken, outputToken, inputTokenAmount, outputTokenAmount } of logs) {
    if (chain !== CHAIN.INK) {
      dailyVolume.add(inputToken, inputTokenAmount);
      continue;
    }
    // One side per swap, the core asset where there is one: most coins traded on Ink are young and have no reliable price.
    const token = (address: string) => (address.toLowerCase() === NATIVE ? ADDRESSES.ink.WETH : address);
    addOneToken({
      chain,
      balances: dailyVolume,
      token0: token(inputToken),
      amount0: inputTokenAmount,
      token1: token(outputToken),
      amount1: outputTokenAmount,
    });
  }

  const { fee, fundShare } = rates.filter(({ from }) => from <= startTimestamp).pop()!;
  const dailyFees = dailyVolume.clone(fee, LABELS.FEES);
  const dailyRevenue = dailyVolume.clone(fee * (1 - fundShare), LABELS.PROTOCOL);
  const dailySupplySideRevenue = dailyVolume.clone(fee * fundShare, LABELS.FUND);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const FEES = "HyperBloom's fee on every swap. Ink: 0.1% since 2027-01-01, 0.05% before. HyperEVM: none since 2026-12-25, 0.025% before.";
const REVENUE = "The part of the fee HyperBloom keeps: half on Ink since 2026-12-27, all of it before and on HyperEVM.";
const FUND = "Half of the fee on Ink since 2026-12-27, paid to the Ink ecosystem fund inside every swap.";

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Volume: "Value of the swaps routed through HyperBloom's routers, one side per swap.",
    Fees: `${FEES} Positive slippage, limit order fees and fees added by API partners are not included.`,
    UserFees: FEES,
    Revenue: REVENUE,
    ProtocolRevenue: REVENUE,
    SupplySideRevenue: FUND,
  },
  breakdownMethodology: {
    Fees: { [LABELS.FEES]: FEES },
    UserFees: { [LABELS.FEES]: FEES },
    Revenue: { [LABELS.PROTOCOL]: REVENUE },
    ProtocolRevenue: { [LABELS.PROTOCOL]: REVENUE },
    SupplySideRevenue: { [LABELS.FUND]: FUND },
  },
};

export default adapter;
