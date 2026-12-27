import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Contract list and fee split: https://primordia.ink/docs.html. The source of every contract below is verified.
// PRIM, a DN404 token: 1 PRIM = 1 world NFT.
const PRIMORDIA = "0x7747667409567632A95a3b09f860966d0ed6b92e";
// Uniswap v4 hook of the PRIM/ETH pool. The pool has no LP fee, the hook takes the whole fee in ETH.
const HOOK = "0xD3bF88E9770743F50674FCB8Bc993d805516e8Cc";
// Receives the 5% NFT royalty and splits it 3 parts to the creator, 2 parts to holders.
const ROYALTY_SPLIT = "0x7B70B04C7Fe4560a87731395636ce77F7796f67c";

const FEE_EVENT = "event FeeTaken(address indexed token, bool buy, uint256 fee, uint256 toHolders, uint256 toCreator)";
const ROYALTY_EVENT = "event Released(uint256 toCreator, uint256 toHolders)";

// Both creator shares are paid to immutable splitters that pass a fixed part on to the Ink ecosystem fund.
// Swaps, 0xA539Fbb3Fd63E47c37A24e8BBE7fbc5d07594D3F: fundParts / totalParts = 1 / 5 of the creator's 1%, so 0.2% of a swap,
// which is a tenth of the 2% holders get.
const SWAP_HOLDERS_TO_FUND = 10n;
// Royalties, 0x76B478c249eAFB4f21648def0cd321B00a617D54: fundParts / totalParts = 1 / 3 of the creator's 3%, so 1% of a sale.
const ROYALTY_CREATOR_TO_FUND = 3n;

const LABELS = {
  SWAP: "Swap Fees",
  ROYALTY: "NFT Royalties",
  SWAP_HOLDERS: "Swap Fees To Holders",
  SWAP_CREATOR: "Swap Fees To Creator",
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

  const swapFees = await options.getLogs({ target: HOOK, eventAbi: FEE_EVENT });
  for (const log of swapFees) {
    // The hook is open: other tokens can launch pools through it.
    if (log.token.toLowerCase() !== PRIMORDIA.toLowerCase()) continue;
    const toHolders = BigInt(log.toHolders);
    // Derived from the holders' share because toCreator also carries the early-buy extra, which is not shared with the fund.
    // toHolders is 0 only for 34 buys in the first two minutes of trading, before any holder had an active world:
    // the fund's part of those (0.027 ETH in total) is not separable in the event and stays in the creator's share.
    const toFund = toHolders / SWAP_HOLDERS_TO_FUND;
    const toCreator = BigInt(log.toCreator) - toFund;

    dailyFees.addGasToken(log.fee, LABELS.SWAP);
    dailySupplySideRevenue.addGasToken(toFund, LABELS.SWAP_FUND);
    dailyRevenue.addGasToken(toHolders, LABELS.SWAP_HOLDERS);
    dailyRevenue.addGasToken(toCreator, LABELS.SWAP_CREATOR);
    dailyHoldersRevenue.addGasToken(toHolders, LABELS.SWAP_HOLDERS);
    dailyProtocolRevenue.addGasToken(toCreator, LABELS.SWAP_CREATOR);
  }

  const royalties = await options.getLogs({ target: ROYALTY_SPLIT, eventAbi: ROYALTY_EVENT });
  for (const log of royalties) {
    const toHolders = BigInt(log.toHolders);
    const toFund = BigInt(log.toCreator) / ROYALTY_CREATOR_TO_FUND;
    const toCreator = BigInt(log.toCreator) - toFund;

    dailyFees.addGasToken(toHolders + BigInt(log.toCreator), LABELS.ROYALTY);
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
    Fees: "The 3% fee on every PRIM swap in the project's Uniswap v4 pool and the 5% royalty on sales of its world NFTs, both in ETH. Buys in the first 20 minutes of trading on December 24, 2026 paid a higher fee that fell from 80% to 3%.",
    SupplySideRevenue: "The part of the creator's income passed on to the Ink ecosystem fund: 0.2% of every swap and 1% of every NFT sale.",
    Revenue: "Swap fees and NFT royalties kept by the project and its holders: 2.8% of every swap and 4% of every NFT sale, plus the higher fee on buys in the first 20 minutes of trading.",
    ProtocolRevenue: "The creator's share after the Ink ecosystem fund is paid: 0.8% of every swap and 2% of every NFT sale, plus the higher fee on buys in the first 20 minutes of trading.",
    HoldersRevenue: "ETH paid to holders who have activated their worlds: 2% of every swap and 2% of every NFT sale, counted when it is credited to them, not when they claim it.",
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.SWAP]: "The fee the pool's hook took in ETH on each PRIM buy and sell.",
      [LABELS.ROYALTY]: "The 5% royalty on world NFT sales, counted when the royalty contract pays it out.",
    },
    SupplySideRevenue: {
      [LABELS.SWAP_FUND]: "0.2% of every swap, passed on from the creator's share to the Ink ecosystem fund.",
      [LABELS.ROYALTY_FUND]: "1% of every NFT sale, passed on from the creator's share to the Ink ecosystem fund.",
    },
    Revenue: {
      [LABELS.SWAP_HOLDERS]: "2% of every swap, credited to holders with active worlds.",
      [LABELS.SWAP_CREATOR]: "0.8% of every swap, plus the higher fee on buys in the first 20 minutes of trading, kept by the creator.",
      [LABELS.ROYALTY_HOLDERS]: "2% of every NFT sale, credited to holders with active worlds.",
      [LABELS.ROYALTY_CREATOR]: "2% of every NFT sale, kept by the creator.",
    },
    ProtocolRevenue: {
      [LABELS.SWAP_CREATOR]: "0.8% of every swap, plus the higher fee on buys in the first 20 minutes of trading, kept by the creator.",
      [LABELS.ROYALTY_CREATOR]: "2% of every NFT sale, kept by the creator.",
    },
    HoldersRevenue: {
      [LABELS.SWAP_HOLDERS]: "2% of every swap, credited to holders with active worlds.",
      [LABELS.ROYALTY_HOLDERS]: "2% of every NFT sale, credited to holders with active worlds.",
    },
  },
};

export default adapter;
