import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import {
  addAsset,
  ALGO_ASSET_ID,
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

const USDC_ASSET_ID = Number(ADDRESSES.algorand.USDC);
const HAY_ASSET_ID = 3160000000;

// Contract account of the HAY staking app 3321763884
const STAKING_ACCOUNT = 'OLSICPA5V6IPWORUVWQKCJTSFKLP7P5JORZBICKU6CH7W7EVMDALLWD7SQ';
// Receives all fees as USDC and splits them between stakers, the treasury and HAY buy-and-burn
const BUYBACK_ACCOUNT = 'HAYBUYTCKOLZKATO4HOZ4A7JSQ5Q6ULNBL7UJUI7HR4X23G3ULII4MBBBM';
// Swaps the fee escrow's assets and boost payments to USDC for the buyback account every 6 hours; sends HAY fees to stakers
const AUTOSWAP_ACCOUNT = 'YM5EVOUH254B7MOSLGK5HQVDFHMNE2F7TSBVNXAKXCDR7DMZELOZSYSLPY';
const TREASURY_ACCOUNT = 'R6KP6FOKGJM6I53EIJESWNCZBYS3UO4EY56SF3LZXFTNJBXIOAP7LEGCBQ';
// ARC-54 burn account
const BONFIRE_BURN_ACCOUNT = 'BNFIREKGRXEHCFOEQLTX3PU5SUCMRKDU7WHNBGZA4SXPW42OAHZBP7BPHY';

// "Creator pool fee" notes are Pact pool fees after graduation, not Haystack fees
const CREATOR_SWAP_FEE_NOTE = Buffer.from('Creator swap fee').toString('base64');

const LABELS = {
  HAYSTACK_FEES: 'Haystack Fees',
  HAYSTACK_FEES_TO_PROTOCOL: 'Haystack Fees To Protocol',
  HAYSTACK_FEES_TO_TREASURY: 'Haystack Fees To Treasury',
  REFERRAL_FEES: 'Router Referral Fees',
  REFERRAL_FEES_TO_REFERRERS: 'Router Fees To Referrers',
  CREATOR_FEES: METRIC.CREATOR_FEES,
  CREATOR_FEES_TO_CREATORS: 'Creator Fees To Token Creators',
  STAKING_REWARDS: METRIC.STAKING_REWARDS,
  BUY_BACK: METRIC.TOKEN_BUY_BACK,
};

const fetch = async (options: FetchOptions) => {
  const { startTimestamp, endTimestamp } = options;
  const received = (sender: string, receiver: string, assetId: number) =>
    getTotalReceived(startTimestamp, endTimestamp, sender, receiver, assetId);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const addRevenue = (assetId: number, amount: number) => {
    addAsset(dailyFees, assetId, amount, LABELS.HAYSTACK_FEES);
    addAsset(dailyRevenue, assetId, amount, LABELS.HAYSTACK_FEES_TO_PROTOCOL);
  };
  const addReferralFee = (assetId: number, amount: number | bigint) => {
    addAsset(dailyFees, assetId, amount, LABELS.REFERRAL_FEES);
    addAsset(dailySupplySideRevenue, assetId, amount, LABELS.REFERRAL_FEES_TO_REFERRERS);
  };
  const addCreatorFee = (assetId: number, amount: number) => {
    addAsset(dailyFees, assetId, amount, LABELS.CREATOR_FEES);
    addAsset(dailySupplySideRevenue, assetId, amount, LABELS.CREATOR_FEES_TO_CREATORS);
  };

  addRevenue(USDC_ASSET_ID, await received('', BUYBACK_ACCOUNT, USDC_ASSET_ID));
  addRevenue(HAY_ASSET_ID, await received(PROTOCOL_FEE_ESCROW, AUTOSWAP_ACCOUNT, HAY_ASSET_ID));

  addAsset(dailyProtocolRevenue, USDC_ASSET_ID, await received(BUYBACK_ACCOUNT, TREASURY_ACCOUNT, USDC_ASSET_ID), LABELS.HAYSTACK_FEES_TO_TREASURY);
  addAsset(dailyHoldersRevenue, USDC_ASSET_ID, await received(BUYBACK_ACCOUNT, STAKING_ACCOUNT, USDC_ASSET_ID), LABELS.STAKING_REWARDS);
  addAsset(dailyHoldersRevenue, HAY_ASSET_ID, await received(AUTOSWAP_ACCOUNT, STAKING_ACCOUNT, HAY_ASSET_ID), LABELS.STAKING_REWARDS);
  addAsset(dailyHoldersRevenue, HAY_ASSET_ID, await received(BUYBACK_ACCOUNT, BONFIRE_BURN_ACCOUNT, HAY_ASSET_ID), LABELS.BUY_BACK);

  // a swap without a referrer pays the referrer share to the fee escrow, already counted as revenue
  for await (const root of getAppCalls(ROUTER_V4_APP_ID, startTimestamp, endTimestamp)) {
    for (const swap of routerSwapsIn(root)) {
      if (swap.referrer !== PROTOCOL_FEE_ESCROW) addReferralFee(swap.assetOut, swap.referrerFee);
    }
  }
  for await (const root of getAppCalls(ROUTER_V3_APP_ID, startTimestamp, endTimestamp)) {
    for (const fee of routerV3ReferrerFeesIn(root)) {
      if (fee.referrer !== PROTOCOL_FEE_ESCROW) addReferralFee(fee.assetId, fee.amount);
    }
  }

  for await (const root of getAppCalls(HAYLAUNCH_APP_ID, startTimestamp, endTimestamp)) {
    walk(root, (txn) => {
      if (txn.sender !== HAYLAUNCH_ADDRESS || txn.note !== CREATOR_SWAP_FEE_NOTE) return;
      const pay = txn['payment-transaction'];
      const axfer = txn['asset-transfer-transaction'];
      if (pay) addCreatorFee(ALGO_ASSET_ID, pay.amount);
      else if (axfer) addCreatorFee(axfer['asset-id'], axfer.amount);
    });
  }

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
      [LABELS.REFERRAL_FEES]: "The referrer share (25%) of Haystack Router swap fees on swaps that have a referrer.",
      [LABELS.CREATOR_FEES]: "The token creator's share of HayLaunch bonding-curve trading fees.",
    },
    Revenue: {
      [LABELS.HAYSTACK_FEES_TO_PROTOCOL]: "Fees paid to the Haystack protocol fee escrow and boosts, as converted to USDC, and HAY fees.",
    },
    ProtocolRevenue: {
      [LABELS.HAYSTACK_FEES_TO_TREASURY]: "25% of the USDC revenue, sent to the Haystack treasury.",
    },
    HoldersRevenue: {
      [LABELS.STAKING_REWARDS]: "70% of the USDC revenue and all HAY fees, sent to the HAY staking contract.",
      [LABELS.BUY_BACK]: "HAY bought with 5% of the USDC revenue and burned.",
    },
    SupplySideRevenue: {
      [LABELS.REFERRAL_FEES_TO_REFERRERS]: "The referrer share (25%) of Haystack Router swap fees, paid to the swap's referrer.",
      [LABELS.CREATOR_FEES_TO_CREATORS]: "The token creator's share of HayLaunch bonding-curve trading fees, paid to the creator.",
    },
  },
};

export default adapter;
