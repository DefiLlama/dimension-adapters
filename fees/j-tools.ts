import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";
import { getSolanaReceived } from "../helpers/token";

const FEE_PAID_EVENT = "event FeePaid(bytes32 indexed priceId, address indexed payer, bytes32 indexed refTag, uint256 amount, uint256 units, uint32 priceVersion, bytes32 paramsHash)";

// each emits FeePaid and forwards the fee to the treasury, source: https://etherscan.io/address/0x87633bac04fB1534B9D4310438482f5F963E2ca5#code
const BSC_FEE_CONTRACTS = [
  "0xD4C724AcDBE0C7ED0aa0fbf38C71285Df2C92419", // TokenFactory
  "0x392E896Dd93710AA76796EEAd118b3A387Ec570A", // MultiSender
  "0x87633bac04fB1534B9D4310438482f5F963E2ca5", // ServicePayments
  "0x1DbfcB45F57E321CB4eCfde1636c5cF1dDDa79ff", // FeeRouter
];
const TREASURY = "0x705D0860564fe4D139FdCbB87ef6809c28cCf3c8"; // its own FeePaid payments are team tests

const SOLANA_FEE_WALLET = "2gBAaYynpMQhY9W1ByESHfh4yy7EaycCcwZkdpVYijtC";
// team test and operations wallets funded by the fee wallet, confirmed by J Tools in PR #11756
const SOLANA_TEAM_WALLETS = [
  "516Y5XZvsBrcy7JHVYE3kKUfYQsJFFu1yvS6sLqZEqX9",
  "F19DBCbxhvfMwNsvBjZ7D9Y7QwY7mVtJykHCq6joPyA4",
  "Hq4Wxs7XgoeLdEWFCuXZtA2389N6DFR8BKbJKztYPSEo",
  "GuzgyfX88ca3AwtDcuodYEq8cv7H7g5DKNKYBaqEhA38",
  "Eotx2aeod4kEK9hNiditgH3pfErG8iF61VfWwv4LS98y",
  "6LtnniTyzKQ7WDy5PJ2VtH5Q2Sjf8wuZDt6Tjf37Aqfc",
  "BB4us5Dmi1i2VX1duxTVg3E1GMAxT8YpXnbFX42e6FZd",
  "6m8SBhe146gNrkAJCw5nCdTrQuM7kDNGQSxodAtpcYiB",
];

const SERVICE_FEES_TO_TREASURY = "Service Fees To Treasury";

const fetchBsc = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const logs = await options.getLogs({ targets: BSC_FEE_CONTRACTS, eventAbi: FEE_PAID_EVENT });
  for (const log of logs) {
    if (log.payer.toLowerCase() !== TREASURY.toLowerCase()) dailyFees.addGasToken(log.amount, METRIC.SERVICE_FEES);
  }
  return dailyFees;
};

const fetchSolana = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const received = await getSolanaReceived({
    options,
    target: SOLANA_FEE_WALLET,
    mints: [ADDRESSES.solana.SOL],
    blacklists: SOLANA_TEAM_WALLETS,
  });
  dailyFees.addBalances(received, METRIC.SERVICE_FEES);
  return dailyFees;
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.chain === CHAIN.SOLANA ? await fetchSolana(options) : await fetchBsc(options);
  const dailyRevenue = dailyFees.clone(1, SERVICE_FEES_TO_TREASURY);
  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const methodology = {
  Fees: "Fees users pay in BNB or SOL for J Tools services: token creation, multisender, liquidity and lock tools, launchpad helpers and trading bots. Payments from J Tools' own wallets are left out. Not included: the BNB Chain Volume Bot fee and four.meme curve-sell fees charged through J Tools.",
  UserFees: "Fees users pay in BNB or SOL for J Tools services.",
  Revenue: "All service fees, kept by J Tools. Partner referral commissions (15-25% of referred fees, tracked off-chain, none paid out yet) are not subtracted.",
  ProtocolRevenue: "All service fees, kept in the J Tools treasury and fee wallet. Partner referral commissions (15-25% of referred fees, tracked off-chain, none paid out yet) are not subtracted.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SERVICE_FEES]: "Fees paid for J Tools services, in BNB on BNB Chain and SOL on Solana.",
  },
  UserFees: {
    [METRIC.SERVICE_FEES]: "Fees users pay for J Tools services, in BNB on BNB Chain and SOL on Solana.",
  },
  Revenue: {
    [SERVICE_FEES_TO_TREASURY]: "Service fees kept by J Tools.",
  },
  ProtocolRevenue: {
    [SERVICE_FEES_TO_TREASURY]: "Service fees kept in the J Tools treasury and fee wallet.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.BSC]: { start: "2026-11-14" },
    [CHAIN.SOLANA]: { start: "2026-03-31" },
  },
  dependencies: [Dependencies.ALLIUM],
  methodology,
  breakdownMethodology,
};

export default adapter;
