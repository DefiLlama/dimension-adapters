import { Interface } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

const USDC = ADDRESSES.arbitrum.USDC_CIRCLE;

// Payout pools and "Infra budget" wallet: https://docs.iceberg.cash/transparency
const POOLS = [
  "0x822c9019ef4752a9426ef1683a5d55ceace56754", // IcebergPayoutVaultV4, same deployer as V5
  "0x8c7b159c64afe387bc9dce19aa75c01ba75520e5", // IcebergPayoutVaultV5
];
const INFRA = "0x3c0f9570dfed500a5938b61813ba39858ef95140";

// Iceberg's own wallets: their payouts equal the gap between "All trader wallets" and "Customer wallets" on https://stats.iceberg.cash/revenue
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

// `Release.kind` in the pool contract: 2 = referrer, 4 = the referrer's referrer. 1 (team) and 3 (Iceberg's own insurance fund deposit) stay in revenue.
const REFERRAL_SHARE_KINDS = [2, 4];

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const infraLogs = await options.getLogs({
    target: USDC,
    eventAbi: TRANSFER_EVENT,
    topics: transfer.encodeFilterTopics("Transfer", [null, INFRA]) as string[],
  });
  const customers = [...new Set<string>(infraLogs.map((log) => log.from.toLowerCase()))].filter((wallet) => !OPERATOR_WALLETS.includes(wallet));

  const payments: Record<string, { total: bigint; pool: bigint; infra: bigint; referrals: bigint }> = {};
  if (customers.length) {
    const customerLogs = await options.getLogs({
      target: USDC,
      eventAbi: TRANSFER_EVENT,
      topics: transfer.encodeFilterTopics("Transfer", [customers, null]) as string[],
      onlyArgs: false,
    });
    for (const { transactionHash, args } of customerLogs) {
      const payment = (payments[`${transactionHash}:${args.from}`.toLowerCase()] ??= { total: 0n, pool: 0n, infra: 0n, referrals: 0n });
      const to = args.to.toLowerCase();
      payment.total += args.value;
      if (POOLS.includes(to)) payment.pool += args.value;
      else if (to === INFRA) payment.infra += args.value;
      else if (!OPERATOR_WALLETS.includes(to)) payment.referrals += args.value;
    }
  }

  // A purchase pays a pool and the infra wallet in one transaction; pool top-ups and spam never do both.
  for (const { total, pool, infra, referrals } of Object.values(payments)) {
    if (pool === 0n || infra === 0n) continue;
    dailyFees.add(USDC, total, LABELS.accountFees);
    dailySupplySideRevenue.add(USDC, referrals, LABELS.purchaseReferrals);
  }

  const payoutLogs = await options.getLogs({ targets: POOLS, eventAbi: PAYOUT_EVENT });
  for (const { recipient, amount } of payoutLogs) {
    if (!OPERATOR_WALLETS.includes(recipient.toLowerCase())) dailySupplySideRevenue.add(USDC, amount, LABELS.traderPayouts);
  }

  const shareLogs = await options.getLogs({ targets: POOLS, eventAbi: SHARE_EVENT });
  for (const { kind, recipient, amount } of shareLogs) {
    if (REFERRAL_SHARE_KINDS.includes(Number(kind)) && !OPERATOR_WALLETS.includes(recipient.toLowerCase())) dailySupplySideRevenue.add(USDC, amount, LABELS.payoutReferrals);
  }

  const dailyRevenue = dailyFees.clone(1, LABELS.netAccountFees);
  dailyRevenue.subtract(dailySupplySideRevenue, LABELS.netAccountFees);

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue };
};

const methodology = {
  Fees: "Full price customers pay in USDC for trading accounts, including the part sent to referrers. Excludes purchases by Iceberg's operator and test wallets, purchases made with account credit, deposits that top up the payout pool, and ICE token fees.",
  Revenue: "Account fees left after trader payouts and referral commissions. Includes the payout shares and referral commissions Iceberg pays to its own team, insurance fund and operator wallets. Negative when payouts exceed sales.",
  ProtocolRevenue: "Account fees kept by Iceberg after trader payouts and referral commissions, including the payout shares and referral commissions paid to its own team, insurance fund and operator wallets. Negative when payouts exceed sales.",
  SupplySideRevenue: "Profits paid to funded traders and commissions paid to referrers. Excludes payouts and commissions to Iceberg's operator and test wallets.",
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
  start: "2026-09-16",
  allowNegativeValue: true, // accounts are paid for upfront and trader profits later, so payouts can exceed sales
  methodology,
  breakdownMethodology,
};

export default adapter;
