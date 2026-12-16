import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";
import { getSolanaReceived } from "../helpers/token";

// J Tools (https://j.tools, https://x.com/jtools_official): no-code tools for token creators and traders on
// Solana and EVM chains (token creation, multisender, liquidity and lock tools, launchpad helpers, trading bots).
//
// EVM: every paid action goes through one of four J Tools contracts built on the same fee base (TokenFactory,
// MultiSender, ServicePayments, FeeRouter). Each charge emits FeePaid with the fee in the chain's native token and
// forwards that amount to the J Tools treasury 0x705D0860564fe4D139FdCbB87ef6809c28cCf3c8 in the same call, so the
// contracts never hold a balance. Sources are verified, e.g.
// https://etherscan.io/address/0x87633bac04fB1534B9D4310438482f5F963E2ca5#code
// TokenFactory, MultiSender and ServicePayments share one CREATE2 address on every chain. FeeRouter's address
// differs per chain because its constructor takes the chain's wrapped native token and V2 router.
//
// Solana: tool fees are SOL transfers to the J Tools fee wallet, counted with Allium. Only native SOL is counted, so
// the dust tokens address poisoners send to the wallet are left out.

const FEE_PAID_EVENT = "event FeePaid(bytes32 indexed priceId, address indexed payer, bytes32 indexed refTag, uint256 amount, uint256 units, uint32 priceVersion, bytes32 paramsHash)";

const TOKEN_FACTORY = "0xD4C724AcDBE0C7ED0aa0fbf38C71285Df2C92419";
const MULTI_SENDER = "0x392E896Dd93710AA76796EEAd118b3A387Ec570A";
const SERVICE_PAYMENTS = "0x87633bac04fB1534B9D4310438482f5F963E2ca5";

const SOLANA_FEE_WALLET = "2gBAaYynpMQhY9W1ByESHfh4yy7EaycCcwZkdpVYijtC";
const TREASURY = "0x705D0860564fe4D139FdCbB87ef6809c28cCf3c8";

// J Tools team wallets: the team's test and operations wallets, all of them funded by the fee wallet itself. SOL
// they send to the fee wallet is the team's own money coming back, so it is not counted as a fee.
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

const SERVICE_FEES = METRIC.SERVICE_FEES;

// start: the day the fee contracts were deployed (BNB Chain: TokenFactory at block 133532793; the other chains on
// 2026-11-26). Solana: first fee received by the fee wallet, 2026-03-31.
const chainConfig: Record<string, { start: string; feeRouter?: string }> = {
  [CHAIN.ETHEREUM]: { start: "2026-11-26", feeRouter: "0x429A62143C29533BeD28d1ab2Ca6d72e0F137141" },
  [CHAIN.BSC]: { start: "2026-11-14", feeRouter: "0x1DbfcB45F57E321CB4eCfde1636c5cF1dDDa79ff" },
  [CHAIN.BASE]: { start: "2026-11-26", feeRouter: "0x68BB7ab4458Ed1Cd62D0660A1c97bced0E2F35f2" },
  [CHAIN.ARBITRUM]: { start: "2026-11-26", feeRouter: "0x5F4473FBBD2C51D76B9c9DB12CfF0bF01A642706" },
  [CHAIN.ROBINHOOD]: { start: "2026-11-26", feeRouter: "0x6B865f12A5FadF01441d41FF7A08f502277FE248" },
  [CHAIN.SOLANA]: { start: "2026-03-31" },
};

const fetchEvm = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const { feeRouter } = chainConfig[options.chain];
  const logs = await options.getLogs({
    targets: [TOKEN_FACTORY, MULTI_SENDER, SERVICE_PAYMENTS, feeRouter!],
    eventAbi: FEE_PAID_EVENT,
  });
  for (const log of logs) {
    // The treasury paying a fee to itself is a team test.
    if (log.payer.toLowerCase() === TREASURY.toLowerCase()) continue;
    dailyFees.addGasToken(log.amount, SERVICE_FEES);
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
  dailyFees.addBalances(received, SERVICE_FEES);
  return dailyFees;
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.chain === CHAIN.SOLANA ? await fetchSolana(options) : await fetchEvm(options);
  return { dailyFees, dailyUserFees: dailyFees.clone() };
};

const methodology = {
  Fees: "Fees users pay to use J Tools: token creation, multisender, liquidity and lock tools, launchpad helpers, trading bots and other paid services. On EVM chains each fee is read from the FeePaid event of the J Tools fee contracts; on Solana it is the SOL received by the J Tools fee wallet. Payments from J Tools team wallets (the treasury itself on EVM, wallets funded by the fee wallet on Solana) are left out. Not included: the BNB Chain Volume Bot fee and four.meme curve-sell fees charged through J Tools, which emit no FeePaid event. Revenue is not reported because partner commissions are a tier share of the fee tracked off-chain, so the split cannot be read on-chain.",
  UserFees: "All fees are paid by J Tools users.",
};

const breakdownMethodology = {
  Fees: {
    [SERVICE_FEES]: "Fees paid for J Tools tools and services, in the chain's native token (ETH, BNB or SOL).",
  },
  UserFees: {
    [SERVICE_FEES]: "Same as the Fees component.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  dependencies: [Dependencies.ALLIUM],
  // Partner commissions are a tier share of the fee, tracked off-chain, so no revenue split is derived from
  // FeePaid logs or fee-wallet transfers. Only gross fees are reported.
  skipBreakdownValidation: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
