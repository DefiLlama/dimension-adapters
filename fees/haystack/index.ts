import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import {
  addAsset,
  getAppCalls,
  getTotalReceived,
  HAYLAUNCH_ADDRESS,
  HAYLAUNCH_APP_ID,
  PROTOCOL_FEE_ESCROW,
  ROUTER_V3_APP_ID,
  ROUTER_V4_APP_ID,
  routerSwapsIn,
  routerV3ReferrerFeesIn,
  walk,
} from "../../helpers/haystack";

const USDC_ASSET_ID = 31566704;
const HAY_ASSET_ID = 3160000000;

// Contract account of the HAY staking app 3321763884
const STAKING_ACCOUNT = 'OLSICPA5V6IPWORUVWQKCJTSFKLP7P5JORZBICKU6CH7W7EVMDALLWD7SQ';
// Buyback account: receives all fees as USDC and splits them between stakers, the treasury and HAY buy-and-burn
const BUYBACK_ACCOUNT = 'HAYBUYTCKOLZKATO4HOZ4A7JSQ5Q6ULNBL7UJUI7HR4X23G3ULII4MBBBM';
// Autoswap account: takes the fee escrow's assets, swaps them to USDC for the buyback account, and passes HAY fees
// straight to the staking account
const AUTOSWAP_ACCOUNT = 'YM5EVOUH254B7MOSLGK5HQVDFHMNE2F7TSBVNXAKXCDR7DMZELOZSYSLPY';
// Protocol treasury
const TREASURY_ACCOUNT = 'R6KP6FOKGJM6I53EIJESWNCZBYS3UO4EY56SF3LZXFTNJBXIOAP7LEGCBQ';
// ARC-54 burn account
const BONFIRE_BURN_ACCOUNT = 'BNFIREKGRXEHCFOEQLTX3PU5SUCMRKDU7WHNBGZA4SXPW42OAHZBP7BPHY';

const LABELS = {
  HAYSTACK_FEES: METRIC.TRADING_FEES,
  REFERRAL_FEES: 'Referral Fees',
  CREATOR_FEES: METRIC.CREATOR_FEES,
  STAKING_REWARDS: METRIC.STAKING_REWARDS,
  BUY_BACK: METRIC.TOKEN_BUY_BACK,
};

// HayLaunch pays a token's creator its share of each curve trade's fee with this note ("Creator pool fee" is the
// creator's Pact pool fee after graduation, not a Haystack fee)
const CREATOR_SWAP_FEE_NOTE = Buffer.from('Creator swap fee').toString('base64');

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;
  const received = (sender: string, receiver: string, assetId: number) =>
    getTotalReceived(startTimestamp, endTimestamp, sender, receiver, assetId);

  // Every Haystack fee is paid to the protocol fee escrow. The autoswap account swaps what it holds to USDC for the
  // buyback account, every 6 hours; boost payments are swept into the same USDC. So the USDC the buyback account
  // receives is the protocol's revenue, at what its conversion brought in, boosts included.
  const buybackUsdc = await received('', BUYBACK_ACCOUNT, USDC_ASSET_ID);
  // HAY fees aren't swapped: the autoswap account takes them from the escrow and sends them to stakers
  const escrowHay = await received(PROTOCOL_FEE_ESCROW, AUTOSWAP_ACCOUNT, HAY_ASSET_ID);

  const treasuryUsdc = await received(BUYBACK_ACCOUNT, TREASURY_ACCOUNT, USDC_ASSET_ID);
  const stakingUsdc = await received(BUYBACK_ACCOUNT, STAKING_ACCOUNT, USDC_ASSET_ID);
  const stakingHay = await received(AUTOSWAP_ACCOUNT, STAKING_ACCOUNT, HAY_ASSET_ID);
  const burnedHay = await received(BUYBACK_ACCOUNT, BONFIRE_BURN_ACCOUNT, HAY_ASSET_ID);

  const dailyRevenue = options.createBalances();
  dailyRevenue.addToken(String(USDC_ASSET_ID), buybackUsdc, LABELS.HAYSTACK_FEES);
  dailyRevenue.addToken(String(HAY_ASSET_ID), escrowHay, LABELS.HAYSTACK_FEES);

  const dailyProtocolRevenue = options.createBalances();
  dailyProtocolRevenue.addToken(String(USDC_ASSET_ID), treasuryUsdc, LABELS.HAYSTACK_FEES);

  const dailyHoldersRevenue = options.createBalances();
  dailyHoldersRevenue.addToken(String(USDC_ASSET_ID), stakingUsdc, LABELS.STAKING_REWARDS);
  dailyHoldersRevenue.addToken(String(HAY_ASSET_ID), stakingHay, LABELS.STAKING_REWARDS);
  dailyHoldersRevenue.addToken(String(HAY_ASSET_ID), burnedHay, LABELS.BUY_BACK);

  // Fees users pay that don't reach the protocol, counted when paid
  const dailySupplySideRevenue = options.createBalances();
  const add = (assetId: number, amount: number | bigint, label: string) => addAsset(dailySupplySideRevenue, assetId, amount, label);

  // The Haystack Router's referrer share (25% of the swap fee) when the swap has a referrer: with none, the escrow
  // takes it and it is revenue. v4 logs it in its Swap event; v3, which served the router API until 2026-11-05, pays
  // it in its finalize call. Each swap ran on one app or the other, so the two never overlap.
  for await (const root of getAppCalls(ROUTER_V4_APP_ID, startTimestamp, endTimestamp)) {
    for (const { swap } of routerSwapsIn(root)) {
      if (swap.referrer !== PROTOCOL_FEE_ESCROW) add(swap.assetOut, swap.referrerFee, LABELS.REFERRAL_FEES);
    }
  }
  for await (const root of getAppCalls(ROUTER_V3_APP_ID, startTimestamp, endTimestamp)) {
    for (const fee of routerV3ReferrerFeesIn(root)) {
      if (fee.referrer !== PROTOCOL_FEE_ESCROW) add(fee.assetId, fee.amount, LABELS.REFERRAL_FEES);
    }
  }

  // HayLaunch's creator share of bonding-curve trade fees
  for await (const root of getAppCalls(HAYLAUNCH_APP_ID, startTimestamp, endTimestamp)) {
    walk(root, (txn) => {
      if (txn.sender !== HAYLAUNCH_ADDRESS || txn.note !== CREATOR_SWAP_FEE_NOTE) return;
      const pay = txn['payment-transaction'];
      const axfer = txn['asset-transfer-transaction'];
      if (pay) add(0, pay.amount, LABELS.CREATOR_FEES);
      else if (axfer) add(axfer['asset-id'], axfer.amount, LABELS.CREATOR_FEES);
    });
  }

  const dailyFees = options.createBalances();
  dailyFees.addBalances(dailyRevenue);
  dailyFees.addBalances(dailySupplySideRevenue);

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ALGORAND],
  start: '2025-09-01',
  methodology: {
    Fees: "Fees users pay to Haystack: Haystack Router swap fees, HayLaunch bonding-curve trading fees and metadata fees, HayMarkets prediction fees, asset boosts, AI image and pinning payments, First Stage fees and order fees, including the shares paid to referrers and token creators. The HayMarkets market creator share (0.1%) is not counted.",
    UserFees: "All fees are paid by users.",
    Revenue: "Every fee paid to the Haystack protocol fee escrow, plus boosts. Counted when the autoswap converts it to USDC (every 6 hours), at the USDC the conversion brought in; HAY fees are counted when they are passed on to stakers.",
    ProtocolRevenue: "25% of the USDC revenue, sent to the Haystack treasury.",
    HoldersRevenue: "70% of the USDC revenue and all HAY fees go to HAY stakers; 5% of the USDC revenue buys HAY that is burned.",
    SupplySideRevenue: "The Haystack Router's referrer share (25% of the swap fee) when a swap has a referrer, and HayLaunch token creators' share of bonding-curve trading fees, counted when paid.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.HAYSTACK_FEES]: "Fees paid to the Haystack protocol fee escrow and boosts, as converted to USDC, and HAY fees.",
      [LABELS.REFERRAL_FEES]: "Haystack Router swap fees paid to the swap's referrer.",
      [LABELS.CREATOR_FEES]: "HayLaunch bonding-curve trading fees paid to the token's creator.",
    },
    Revenue: {
      [LABELS.HAYSTACK_FEES]: "Fees paid to the Haystack protocol fee escrow and boosts, as converted to USDC, and HAY fees.",
    },
    ProtocolRevenue: {
      [LABELS.HAYSTACK_FEES]: "25% of the USDC revenue, sent to the Haystack treasury.",
    },
    HoldersRevenue: {
      [LABELS.STAKING_REWARDS]: "70% of the USDC revenue and all HAY fees, sent to the HAY staking contract.",
      [LABELS.BUY_BACK]: "HAY bought with 5% of the USDC revenue and burned.",
    },
    SupplySideRevenue: {
      [LABELS.REFERRAL_FEES]: "Haystack Router swap fees paid to the swap's referrer.",
      [LABELS.CREATOR_FEES]: "HayLaunch bonding-curve trading fees paid to the token's creator.",
    },
  },
};

export default adapter;
