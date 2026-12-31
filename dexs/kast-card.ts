import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { queryAllium } from "../helpers/allium";
import { CHAIN } from "../helpers/chains";
import { addTokensReceived } from "../helpers/token";

// KAST's accounts at its card issuer Rain, matched on-chain to the KAST settlement totals on https://paymentscan.xyz/cards/kast
const chainConfig: Record<string, { account: string; stablecoins: string[]; start: string }> = {
  [CHAIN.SOLANA]: {
    account: "BF61sKmrHMVMGJadHApPyEeas4k7dS84QSt3odNEb8Mw",
    stablecoins: [ADDRESSES.solana.USDC, ADDRESSES.solana.USDT],
    start: "2025-10-01",
  },
  [CHAIN.ETHEREUM]: {
    account: "0x8ea5d97a7cd261565d00a07ede8919ab12027428",
    stablecoins: [ADDRESSES.ethereum.USDC, ADDRESSES.ethereum.USDT],
    start: "2025-03-17",
  },
  [CHAIN.POLYGON]: {
    account: "0x0926001dab5f1806a1e890ee05eb9efe21d44c67",
    stablecoins: [ADDRESSES.polygon.USDC_CIRCLE, ADDRESSES.polygon.USDT],
    start: "2025-09-01",
  },
  [CHAIN.BASE]: {
    account: "0x466d0314677e5d890cec6d5ab7f4bdaa1685e607",
    stablecoins: [ADDRESSES.base.USDC],
    start: "2025-09-30",
  },
  [CHAIN.ARBITRUM]: {
    account: "0xf26345105c41afb76e334fc9d4a7fd77541cb900",
    stablecoins: [ADDRESSES.arbitrum.USDC_CIRCLE, ADDRESSES.arbitrum.USDT],
    start: "2025-09-07",
  },
};

const fetchEvm = async (options: FetchOptions) => {
  const { account, stablecoins } = chainConfig[options.chain];
  const dailyVolume = await addTokensReceived({ options, fromAddressFilter: account, tokens: stablecoins, skipIndexer: true });
  return { dailyVolume };
};

const fetchSolana = async (options: FetchOptions) => {
  const { account, stablecoins } = chainConfig[options.chain];
  const settlements = await queryAllium(`
    SELECT mint, SUM(raw_amount) AS amount
    FROM solana.assets.transfers
    WHERE from_address = '${account}'
      AND mint IN (${stablecoins.map((mint) => `'${mint}'`).join(", ")})
      AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
    GROUP BY mint
  `);

  const dailyVolume = options.createBalances();
  settlements.forEach(({ mint, amount }: { mint: string; amount: string }) => dailyVolume.add(mint, amount));
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  dependencies: [Dependencies.ALLIUM],
  adapter: Object.fromEntries(
    Object.entries(chainConfig).map(([chain, { start }]) => [
      chain,
      { fetch: chain === CHAIN.SOLANA ? fetchSolana : fetchEvm, start },
    ]),
  ),
  methodology: {
    Volume:
      "KAST card spend, measured as the USDC and USDT that KAST's accounts pay out to settle with its card issuer, Rain. Settlements are batched about once a day, so spend is counted on the day it settles rather than the day of purchase.",
  },
};

export default adapter;
