import { Adapter, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

// v4.fun (formerly agen.space) launchpad hooks; each hook's factory() exposes hook() and treasury()
const HOOKS_WITHOUT_RATE = [
  "0xa3a48A91B52e8553a9422f7eD71497d76405B8Cc",
  "0xcf8f482e998d18793414d10c9fc48fc8277ab8cc",
];
const HOOKS_WITH_RATE = [
  "0x4ea047fb50257ff005c5b1448d164151aa8c38cc",
  "0xe693a6978cae40520c1aa040ab0ff2d44454f8cc",
  "0xd8164b16ebbc01979d47246e7e51bfea18a0b8cc",
];

const FEE_TAKEN = "event FeeTaken(bytes32 indexed poolId, bool isBuy, uint256 etherLeg, uint256 fee)";
const FEE_TAKEN_WITH_RATE = "event FeeTaken(bytes32 indexed poolId, bool isBuy, uint256 etherLeg, uint256 fee, uint24 creatorFeePpm)";

const PLATFORM_FEE_PPM = 5_000n;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyVolume = options.createBalances();

  const logs = (await Promise.all([
    options.getLogs({ targets: HOOKS_WITHOUT_RATE, eventAbi: FEE_TAKEN }),
    options.getLogs({ targets: HOOKS_WITH_RATE, eventAbi: FEE_TAKEN_WITH_RATE }),
  ])).flat();

  let volume = 0n;
  let fees = 0n;
  for (const log of logs) {
    volume += BigInt(log.etherLeg);
    fees += BigInt(log.fee);
  }
  const platformFees = volume * PLATFORM_FEE_PPM / 1_000_000n;

  dailyVolume.addGasToken(volume);
  dailyFees.addGasToken(fees, METRIC.TRADING_FEES);
  dailyProtocolRevenue.addGasToken(platformFees, "Trading Fees To Agen Treasury");
  dailySupplySideRevenue.addGasToken(fees - platformFees, "Trading Fees To Creators");

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyProtocolRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume:
    "ETH value of every buy and sell through a v4.fun Uniswap v4 market.",
  Fees:
    "Trading fee on the ETH leg of every buy and sell: a 0.50% platform fee plus the creator fee set for each market (1% on the first markets, 0-15% on later ones).",
  Revenue:
    "0.50% platform fee on the ETH leg of every trade, kept by the v4.fun treasury.",
  ProtocolRevenue:
    "0.50% platform fee on the ETH leg of every trade, kept by the v4.fun treasury.",
  SupplySideRevenue:
    "Creator fee on the ETH leg of every trade, paid to the token creator.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]:
      "0.50% platform fee plus the per-market creator fee on the ETH leg of every buy or sell in a v4.fun market.",
  },
  Revenue: {
    "Trading Fees To Agen Treasury":
      "0.50% platform fee on the ETH leg of every trade, kept by the v4.fun treasury.",
  },
  ProtocolRevenue: {
    "Trading Fees To Agen Treasury":
      "0.50% platform fee on the ETH leg of every trade, kept by the v4.fun treasury.",
  },
  SupplySideRevenue: {
    "Trading Fees To Creators":
      "Creator fee on the ETH leg of every trade, paid to the token creator.",
  },
};

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true,
  methodology,
  breakdownMethodology,
  chains: [CHAIN.ROBINHOOD],
  fetch,
  start: "2026-08-14",
};

export default adapter;
