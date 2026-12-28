import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Contracts and fee split: https://primordia.ink/docs.html
const PRIMORDIA = "0x7747667409567632A95a3b09f860966d0ed6b92e";
const HOOK = "0xD3bF88E9770743F50674FCB8Bc993d805516e8Cc";
const ROYALTY_SPLIT = "0x7B70B04C7Fe4560a87731395636ce77F7796f67c";

const FEE_EVENT = "event FeeTaken(address indexed token, bool buy, uint256 fee, uint256 toHolders, uint256 toCreator)";
const ROYALTY_EVENT = "event Released(uint256 toCreator, uint256 toHolders)";

// fundParts / totalParts in CreatorSplit 0xA539Fbb3Fd63E47c37A24e8BBE7fbc5d07594D3F (swaps)
const SWAP_CREATOR_TO_FUND = 5n;
// fundParts / totalParts in CreatorSplit 0x76B478c249eAFB4f21648def0cd321B00a617D54 (royalties)
const ROYALTY_CREATOR_TO_FUND = 3n;

// Pool openedAt + SNIPE_WINDOW in the hook: 2026-12-24 01:56:28 UTC
const EARLY_BUYS_END = 1798077388;

const LABELS = {
  SWAP: "Swap Fees",
  EARLY: "Early-Buy Fees",
  ROYALTY: "NFT Royalties",
  SWAP_HOLDERS: "Swap Fees To Holders",
  SWAP_CREATOR: "Swap Fees To Creator",
  EARLY_CREATOR: "Early-Buy Fees To Creator",
  SWAP_FUND: "Swap Fees To Ink Ecosystem Fund",
  ROYALTY_HOLDERS: "NFT Royalties To Holders",
  ROYALTY_CREATOR: "NFT Royalties To Creator",
  ROYALTY_FUND: "NFT Royalties To Ink Ecosystem Fund",
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const isLaunchWindow = options.startTimestamp < EARLY_BUYS_END;

  const swapFees = await options.getLogs({ target: HOOK, eventAbi: FEE_EVENT });
  for (const log of swapFees) {
    // The hook is open to pools of other tokens
    if (log.token.toLowerCase() !== PRIMORDIA.toLowerCase()) continue;
    const fee = BigInt(log.fee);
    const toHolders = BigInt(log.toHolders);
    // Holders get 2% of every swap, so the normal 3% fee is 1.5x their share and the rest is the early-buy fee
    const early = isLaunchWindow && log.buy ? fee - (toHolders * 3n) / 2n : 0n;
    const creatorShare = BigInt(log.toCreator) - early;
    const toFund = creatorShare / SWAP_CREATOR_TO_FUND;
    const toCreator = creatorShare - toFund;

    if (early > 0n) {
      dailyFees.addGasToken(early, LABELS.EARLY);
      dailyRevenue.addGasToken(early, LABELS.EARLY_CREATOR);
      dailyProtocolRevenue.addGasToken(early, LABELS.EARLY_CREATOR);
    }
    dailyFees.addGasToken(fee - early, LABELS.SWAP);
    dailySupplySideRevenue.addGasToken(toFund, LABELS.SWAP_FUND);
    dailyRevenue.addGasToken(toHolders, LABELS.SWAP_HOLDERS);
    dailyRevenue.addGasToken(toCreator, LABELS.SWAP_CREATOR);
    dailyHoldersRevenue.addGasToken(toHolders, LABELS.SWAP_HOLDERS);
    dailyProtocolRevenue.addGasToken(toCreator, LABELS.SWAP_CREATOR);
  }

  const royalties = await options.getLogs({ target: ROYALTY_SPLIT, eventAbi: ROYALTY_EVENT });
  for (const log of royalties) {
    const toHolders = BigInt(log.toHolders);
    const creatorShare = BigInt(log.toCreator);
    const toFund = creatorShare / ROYALTY_CREATOR_TO_FUND;
    const toCreator = creatorShare - toFund;

    dailyFees.addGasToken(toHolders + creatorShare, LABELS.ROYALTY);
    dailySupplySideRevenue.addGasToken(toFund, LABELS.ROYALTY_FUND);
    dailyRevenue.addGasToken(toHolders, LABELS.ROYALTY_HOLDERS);
    dailyRevenue.addGasToken(toCreator, LABELS.ROYALTY_CREATOR);
    dailyHoldersRevenue.addGasToken(toHolders, LABELS.ROYALTY_HOLDERS);
    dailyProtocolRevenue.addGasToken(toCreator, LABELS.ROYALTY_CREATOR);
  }

  return { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.INK],
  start: "2026-12-24",
  methodology: {
    Fees: "The 3% fee on every PRIM swap in the project's Uniswap v4 pool and the 5% royalty on sales of its world NFTs, both in ETH. Also the one-time early-buy fee: buys in the first 20 minutes of trading on December 24, 2026 paid extra on top of the 3%, falling from 80% in total to 3%.",
    SupplySideRevenue: "The part of the creator's income passed on to the Ink ecosystem fund: 0.2% of every swap and 1% of every NFT sale.",
    Revenue: "Swap fees and NFT royalties kept by the project and its holders: 2.8% of every swap and 4% of every NFT sale, plus the one-time early-buy fee from the first 20 minutes of trading on December 24, 2026.",
    ProtocolRevenue: "The creator's share after the Ink ecosystem fund is paid: 0.8% of every swap and 2% of every NFT sale, plus the one-time early-buy fee from the first 20 minutes of trading on December 24, 2026.",
    HoldersRevenue: "ETH paid to holders who have activated their worlds: 2% of every swap and 2% of every NFT sale, counted when it is credited to them, not when they claim it.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.SWAP]: "The normal 3% fee the pool's hook takes in ETH on each PRIM buy and sell.",
      [LABELS.EARLY]: "One-time anti-sniper fee on buys in the first 20 minutes of trading on December 24, 2026, on top of the normal 3%. It fell from 80% in total to 3% and ended for good.",
      [LABELS.ROYALTY]: "The 5% royalty on world NFT sales, counted when the royalty contract pays it out.",
    },
    SupplySideRevenue: {
      [LABELS.SWAP_FUND]: "0.2% of every swap, passed on from the creator's share to the Ink ecosystem fund.",
      [LABELS.ROYALTY_FUND]: "1% of every NFT sale, passed on from the creator's share to the Ink ecosystem fund.",
    },
    Revenue: {
      [LABELS.SWAP_HOLDERS]: "2% of every swap, credited to holders with active worlds.",
      [LABELS.SWAP_CREATOR]: "0.8% of every swap, kept by the creator.",
      [LABELS.EARLY_CREATOR]: "The one-time early-buy fee from the first 20 minutes of trading on December 24, 2026, all of it to the creator.",
      [LABELS.ROYALTY_HOLDERS]: "2% of every NFT sale, credited to holders with active worlds.",
      [LABELS.ROYALTY_CREATOR]: "2% of every NFT sale, kept by the creator.",
    },
    ProtocolRevenue: {
      [LABELS.SWAP_CREATOR]: "0.8% of every swap, kept by the creator.",
      [LABELS.EARLY_CREATOR]: "The one-time early-buy fee from the first 20 minutes of trading on December 24, 2026, all of it to the creator.",
      [LABELS.ROYALTY_CREATOR]: "2% of every NFT sale, kept by the creator.",
    },
    HoldersRevenue: {
      [LABELS.SWAP_HOLDERS]: "2% of every swap, credited to holders with active worlds.",
      [LABELS.ROYALTY_HOLDERS]: "2% of every NFT sale, credited to holders with active worlds.",
    },
  },
};

export default adapter;
