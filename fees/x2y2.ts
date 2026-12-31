import { id, zeroPadValue } from "ethers";
import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

const X2Y2_EXCHANGE = "0x74312363e45dcaba76c59ec49a7aa8a65a67eed3";
const EV_INVENTORY =
  "event EvInventory(bytes32 indexed itemHash, address maker, address taker, uint256 orderSalt, uint256 settleSalt, uint256 intent, uint256 delegateType, uint256 deadline, address currency, bytes dataMask, (uint256 price, bytes data) item, (uint8 op, uint256 orderIdx, uint256 itemIdx, uint256 price, bytes32 itemHash, address executionDelegate, bytes dataReplacement, uint256 bidIncentivePct, uint256 aucMinIncrementPct, uint256 aucIncDurationSecs, (uint256 percentage, address to)[] fees) detail)";

const LAUNCH_FEE_WALLET = "0x099ba539cde20ff8b87b18460024a9e3acc9e025"; // Received marketplace fees until 2022-02-23, then creator royalties for X2Y2's own NFT collection
const FEE_CONTRACT = "0xd823c605807cc5e6bd6fc0d7e4eea50d3e2d66cd"; // Replaced the launch fee wallet as the fee recipient on 2022-02-23

const FEE_SHARING_SETTER = "0xf704353b5c98577d3b4274614e62fc79676d33bd"; // Pays X2Y2's fees out in WETH to hodlers and team and treasury
const HOLDERS = new Set([
  "0xc8c3cc5be962b6d281e4a53dbcce1359f76a1b85", // X2Y2 token stakers
  "0xc2f44bc508b6b50047a2f3afb1984ed105070be1", // X2Y2 token presale buyers
]);

// locked team and treasury tokens (VestingContractWithFeeSharing)
const TEAM_AND_TREASURY = new Set([
  "0x6d11992a247ae0d726cb967a70fc981e8308b723",
  "0x13c19498de6f026eff6dfc56e56febe73d50c101",
]);

const TRANSFER =
  "event Transfer(address indexed from, address indexed to, uint256 value)";
const PAYOUT_TOPICS = [
  id("Transfer(address,address,uint256)"),
  zeroPadValue(FEE_SHARING_SETTER, 32),
];

const LABEL_MARKETPLACE_FEES = "Marketplace Fees";
const LABEL_CREATOR_FEES_TO_CREATORS = "Creator Fees To Creators";
const LABEL_FEES_TO_HOLDERS = "Marketplace Fees To Stakers And Presale Buyers";
const LABEL_FEES_TO_TEAM_AND_TREASURY = "Marketplace Fees To Team And Treasury";

const fetch = async ({ createBalances, getLogs }: FetchOptions) => {
  const marketplaceFees = createBalances();
  const creatorFees = createBalances();
  const holderPayouts = createBalances();
  const teamAndTreasuryPayouts = createBalances();

  const [trades, payouts] = await Promise.all([
    getLogs({ target: X2Y2_EXCHANGE, eventAbi: EV_INVENTORY }),
    getLogs({
      target: ADDRESSES.ethereum.WETH,
      eventAbi: TRANSFER,
      topics: PAYOUT_TOPICS,
    }),
  ]);

  trades.forEach((trade) => {
    trade.detail.fees.forEach((fee: any, index: number) => {
      const recipient = fee.to.toLowerCase();
      const isMarketplaceFee =
        recipient === FEE_CONTRACT ||
        (recipient === LAUNCH_FEE_WALLET && index === 0);
      const amount =
        (BigInt(trade.detail.price) * BigInt(fee.percentage)) / 1000000n;
      const fees = isMarketplaceFee ? marketplaceFees : creatorFees;
      fees.add(trade.currency, amount);
    });
  });

  payouts.forEach((payout) => {
    const recipient = payout.to.toLowerCase();
    if (HOLDERS.has(recipient)) {
      holderPayouts.add(ADDRESSES.ethereum.WETH, payout.value);
    }
    if (TEAM_AND_TREASURY.has(recipient)) {
      teamAndTreasuryPayouts.add(ADDRESSES.ethereum.WETH, payout.value);
    }
  });

  const dailyFees = createBalances();
  dailyFees.addBalances(marketplaceFees, LABEL_MARKETPLACE_FEES);
  dailyFees.addBalances(creatorFees, METRIC.CREATOR_FEES);

  return {
    dailyFees,
    dailyRevenue: marketplaceFees.clone(1, LABEL_MARKETPLACE_FEES),
    dailySupplySideRevenue: creatorFees.clone(
      1,
      LABEL_CREATOR_FEES_TO_CREATORS,
    ),
    dailyHoldersRevenue: holderPayouts.clone(1, LABEL_FEES_TO_HOLDERS),
    dailyProtocolRevenue: teamAndTreasuryPayouts.clone(
      1,
      LABEL_FEES_TO_TEAM_AND_TREASURY,
    ),
  };
};

const methodology = {
  Fees: "Creator royalties paid on NFT trades on X2Y2, plus marketplace fees charged by X2Y2.",
  Revenue:
    "Marketplace fees charged by X2Y2 on NFT trades, all of which went to holders of staked or locked X2Y2 tokens.",
  SupplySideRevenue:
    "Creator royalties paid on NFT trades on X2Y2, which go to the collections' creators.",
  HoldersRevenue:
    "Marketplace fees paid to X2Y2 stakers and presale buyers, counted on the day they're paid out (usually the day after the trade).",
  ProtocolRevenue:
    "Marketplace fees paid to the team and treasury for their locked X2Y2 tokens, counted on the day they're paid out.",
};
const breakdownMethodology = {
  Fees: {
    [LABEL_MARKETPLACE_FEES]:
      "Marketplace fees charged by X2Y2 on NFT trades. X2Y2 charged 2% at launch, 0% in April 2022, and 0.5% from May 2022 onwards.",
    [METRIC.CREATOR_FEES]: methodology.SupplySideRevenue,
  },
  Revenue: {
    [LABEL_MARKETPLACE_FEES]: methodology.Revenue,
  },
  SupplySideRevenue: {
    [LABEL_CREATOR_FEES_TO_CREATORS]: methodology.SupplySideRevenue,
  },
  HoldersRevenue: {
    [LABEL_FEES_TO_HOLDERS]: methodology.HoldersRevenue,
  },
  ProtocolRevenue: {
    [LABEL_FEES_TO_TEAM_AND_TREASURY]: methodology.ProtocolRevenue,
  },
};

export default {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2022-02-04",
  deadFrom: "2025-05-06", // marketplace closed on 2025-04-30, last fee payout on 2025-05-05
  methodology,
  breakdownMethodology,
} satisfies SimpleAdapter;
