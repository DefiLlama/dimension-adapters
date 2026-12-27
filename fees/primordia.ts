import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Contract list and fee split: https://primordia.ink/docs.html. The source of every contract below is verified.
// PRIM, a DN404 token: 1 PRIM = 1 world NFT.
const PRIMORDIA = "0x7747667409567632A95a3b09f860966d0ed6b92e";
// Uniswap v4 hook of the PRIM/ETH pool. The pool has no LP fee, the hook takes the whole fee in ETH.
const HOOK = "0xD3bF88E9770743F50674FCB8Bc993d805516e8Cc";
// Uniswap v4 PoolManager on Ink and the id of the PRIM/ETH pool (currency0 is ETH). Only read for the launch window.
const POOL_MANAGER = "0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32";
const POOL_ID = "0x5aeb2741164519eb5bccdbfb40e401188cfb3692cdaaf36a064cf4f527dca4e3";
// Receives the 5% NFT royalty and splits it 3 parts to the creator, 2 parts to holders.
const ROYALTY_SPLIT = "0x7B70B04C7Fe4560a87731395636ce77F7796f67c";

const FEE_EVENT = "event FeeTaken(address indexed token, bool buy, uint256 fee, uint256 toHolders, uint256 toCreator)";
const ROYALTY_EVENT = "event Released(uint256 toCreator, uint256 toHolders)";
const SWAP_EVENT = "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)";

// Both creator shares are paid to immutable splitters that pass a fixed part on to the Ink ecosystem fund.
// Swaps, 0xA539Fbb3Fd63E47c37A24e8BBE7fbc5d07594D3F: fundParts / totalParts = 1 / 5 of the creator's 1%, so 0.2% of a swap.
const SWAP_CREATOR_TO_FUND = 5n;
// Royalties, 0x76B478c249eAFB4f21648def0cd321B00a617D54: fundParts / totalParts = 1 / 3 of the creator's 3%, so 1% of a sale.
const ROYALTY_CREATOR_TO_FUND = 3n;

// Trading opened 2026-12-24 01:36:28 UTC. For 20 minutes (SNIPE_WINDOW in the hook) buys paid an early-buy fee on top of the
// normal 3%, falling from 80% in total to 3%. The extra went to the creator's wallet and is not shared with the fund.
const EARLY_BUYS_END = 1798077388; // 2026-12-24 01:56:28 UTC
const NORMAL_FEE_BPS = 300n; // FEE_BPS in the hook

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

const logIndex = (log: any) => Number(log.logIndex ?? log.index);
const byLogIndex = (a: any, b: any) => Number(a.blockNumber) - Number(b.blockNumber) || logIndex(a) - logIndex(b);

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const isLaunchWindow = options.startTimestamp < EARLY_BUYS_END;
  const swapFees = await options.getLogs({ target: HOOK, eventAbi: FEE_EVENT, onlyArgs: false });
  // The fee event carries one total, so in the launch window the normal 3% is worked out from the ETH amount of the swap itself.
  const swapsByTx: Record<string, any[]> = {};
  if (isLaunchWindow) {
    const swaps = await options.getLogs({ target: POOL_MANAGER, eventAbi: SWAP_EVENT, onlyArgs: false });
    for (const swap of swaps.sort(byLogIndex)) {
      if (swap.args.id.toLowerCase() === POOL_ID) (swapsByTx[swap.transactionHash] ??= []).push(swap);
    }
  }

  for (const log of swapFees.sort(byLogIndex)) {
    // The hook is open: other tokens can launch pools through it.
    if (log.args.token.toLowerCase() !== PRIMORDIA.toLowerCase()) continue;
    const fee = BigInt(log.args.fee);
    const toHolders = BigInt(log.args.toHolders);
    let early = 0n;
    if (isLaunchWindow) {
      const swap = swapsByTx[log.transactionHash]?.shift();
      if (!swap) throw new Error(`Primordia: no swap found for the fee in ${log.transactionHash}`);
      const poolEth = BigInt(swap.args.amount0) < 0n ? -BigInt(swap.args.amount0) : BigInt(swap.args.amount0);
      // On buys for a fixed ETH amount the hook takes its fee before the swap, so the pool only sees the rest.
      const eth = logIndex(log) < logIndex(swap) ? poolEth + fee : poolEth;
      // Sells always paid the normal fee.
      if (log.args.buy) early = fee - (eth * NORMAL_FEE_BPS) / 10_000n;
    }
    const creatorShare = BigInt(log.args.toCreator) - early;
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
