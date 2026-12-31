import { Interface } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

// Iceberg (https://iceberg.cash) is a prop firm: customers pay USDC for a trading account, funded traders are paid from an on-chain pool.
const USDC = ADDRESSES.arbitrum.USDC_CIRCLE;

// Payout pools, both verified contracts from the same deployer.
const POOLS = [
  "0x822c9019ef4752a9426ef1683a5d55ceace56754", // IcebergPayoutVaultV4, migrated its balance to V5 on 2026-10-05
  "0x8c7b159c64afe387bc9dce19aa75c01ba75520e5", // IcebergPayoutVaultV5, listed on https://docs.iceberg.cash/transparency
];
// "Infra budget" on https://docs.iceberg.cash/transparency. Every account purchase pays a share to it.
const INFRA = "0x3c0f9570dfed500a5938b61813ba39858ef95140";

// Operator and test wallets. https://stats.iceberg.cash/revenue excludes "operator and test accounts" from its customer totals, and the
// gap between its "All trader wallets" and "Customer wallets" payouts equals the payouts to these three wallets on every day.
const OPERATOR_WALLETS = [
  "0x65575330d0fd8bec814cbb99279b6bf9c67d59f0",
  "0x1eca20dc7f01411043472870bddb9e59a4f21a95",
  "0x8c36c40a3fb27f12ccd8cb22adfedfac0379081c",
];

const TRANSFER_EVENT = "event Transfer(address indexed from, address indexed to, uint256 value)";
const PAYOUT_EVENT = "event TraderTransferred(bytes32 indexed paymentId, address indexed recipient, uint256 amount)";
const SHARE_EVENT = "event ShareDelivered(bytes32 indexed paymentId, uint8 indexed kind, address indexed recipient, uint256 amount)";
const transfer = new Interface([TRANSFER_EVENT]);

const LABELS = {
  accountFees: "Account Fees",
  netAccountFees: "Net Account Fees",
  traderPayouts: "Trader Payouts",
  purchaseReferrals: "Referral Commissions On Purchases",
  payoutReferrals: "Referral Commissions On Payouts",
};

// Iceberg's 20% cut of each payout is delivered in shares, numbered in the `Release` struct of the pool contract. Kinds 2 (referrer) and
// 4 (the referrer's own referrer) go to third parties. Kinds 1 (team) and 3 (depositor of the $30,000 insurance fund) stay in revenue:
// https://docs.iceberg.cash/transparency calls that fund "our own money", so Iceberg is paying itself.
const REFERRAL_SHARE_KINDS = [2, 4];

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // 1. Every purchase pays the infra wallet, so its senders are the possible customers.
  const infraLogs = await options.getLogs({
    target: USDC,
    eventAbi: TRANSFER_EVENT,
    topics: transfer.encodeFilterTopics("Transfer", [null, INFRA]) as string[],
  });
  const customers = [...new Set<string>(infraLogs.map((log) => log.from.toLowerCase()))].filter((wallet) => !OPERATOR_WALLETS.includes(wallet));

  // 2. Load everything those wallets sent and add it up per customer and transaction.
  const payments: Record<string, { pool: bigint; infra: bigint; referrals: bigint }> = {};
  if (customers.length) {
    const customerLogs = await options.getLogs({
      target: USDC,
      eventAbi: TRANSFER_EVENT,
      topics: transfer.encodeFilterTopics("Transfer", [customers, null]) as string[], // holds a list of senders, which getLogs accepts but its type omits
      onlyArgs: false, // keeps the transaction hash
    });
    for (const { transactionHash, args } of customerLogs) {
      const payment = (payments[`${transactionHash}:${args.from}`.toLowerCase()] ??= { pool: 0n, infra: 0n, referrals: 0n });
      const to = args.to.toLowerCase();
      if (POOLS.includes(to)) payment.pool += args.value;
      else if (to === INFRA) payment.infra += args.value;
      else payment.referrals += args.value;
    }
  }

  // 3. A purchase pays a pool and the infra wallet in one transaction. Pool top-ups, the pool migration and spam never do both.
  for (const { pool, infra, referrals } of Object.values(payments)) {
    if (pool === 0n || infra === 0n) continue;
    dailyFees.add(USDC, pool + infra + referrals, LABELS.accountFees);
    dailySupplySideRevenue.add(USDC, referrals, LABELS.purchaseReferrals);
  }

  // 4. Trader payouts sent by the pools.
  const payoutLogs = await options.getLogs({ targets: POOLS, eventAbi: PAYOUT_EVENT });
  for (const { recipient, amount } of payoutLogs) {
    if (!OPERATOR_WALLETS.includes(recipient.toLowerCase())) dailySupplySideRevenue.add(USDC, amount, LABELS.traderPayouts);
  }

  // 5. Referral commissions that come with payouts.
  const shareLogs = await options.getLogs({ targets: POOLS, eventAbi: SHARE_EVENT });
  for (const { kind, amount } of shareLogs) {
    if (REFERRAL_SHARE_KINDS.includes(Number(kind))) dailySupplySideRevenue.add(USDC, amount, LABELS.payoutReferrals);
  }

  // 6. Revenue is what is left.
  const dailyRevenue = dailyFees.clone(1, LABELS.netAccountFees);
  dailyRevenue.subtract(dailySupplySideRevenue, LABELS.netAccountFees);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const methodology = {
  Fees: "Full price customers pay in USDC for trading accounts, including the part sent to referrers. Excludes purchases by Iceberg's operator and test wallets, purchases made with account credit, deposits that top up the payout pool, and ICE token fees.",
  Revenue: "Account fees left after trader payouts and referral commissions. Includes the share of each payout Iceberg pays to its own team and insurance fund wallets. Negative when payouts exceed sales.",
  ProtocolRevenue: "Account fees kept by Iceberg after trader payouts and referral commissions, including the share of each payout paid to its own team and insurance fund wallets. Negative when payouts exceed sales.",
  SupplySideRevenue: "Profits paid to funded traders and commissions paid to referrers. Excludes payouts to Iceberg's operator and test wallets.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.accountFees]: "All USDC a customer pays for a trading account: the payout pool, infra and referral parts together.",
  },
  Revenue: {
    [LABELS.netAccountFees]: "Account fees minus trader payouts and referral commissions.",
  },
  ProtocolRevenue: {
    [LABELS.netAccountFees]: "Account fees minus trader payouts and referral commissions.",
  },
  SupplySideRevenue: {
    [LABELS.traderPayouts]: "The traders' 80% share of their profits, paid in USDC from the payout pool.",
    [LABELS.purchaseReferrals]: "Commissions paid to referrers out of the account price, in the same transaction as the purchase.",
    [LABELS.payoutReferrals]: "Commissions paid to referrers from the payout pool when a trader they referred is paid.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2026-09-21", // first customer purchase; the two purchases on 2026-09-16 look like team tests
  // Accounts are paid for upfront and trader profits are paid out later, so payouts can exceed sales in any hour or day.
  allowNegativeValue: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
