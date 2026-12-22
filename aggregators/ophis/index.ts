import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { OPHIS_COVERAGE, fetchOphisChainDay, getOphisChainConfig } from "../../helpers/ophis";

const OPHIS_SETTLED_VOLUME = "Ophis settled swap volume";

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const row = await fetchOphisChainDay(options);
  if (row === null) return {};
  if (row?.volumeUsd === null)
    throw new Error(`ophis: incomplete volume attribution for ${options.chain} on ${options.dateString}`);
  const dailyVolume = options.createBalances();
  dailyVolume.addUSDValue(row?.volumeUsd ?? 0, OPHIS_SETTLED_VOLUME);
  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  adapter: getOphisChainConfig(),
  methodology: {
    Volume: "USD notional of successfully settled swaps routed through Ophis. Counts each attributed EVM settlement fill or finalized native Solana program fill once on its UTC settlement date. Excludes underlying routing hops and cross-chain transfers. " + OPHIS_COVERAGE,
  },
  breakdownMethodology: {
    Volume: {
      [OPHIS_SETTLED_VOLUME]: "EVM uses the Ophis settlement ledger. Solana pairs each finalized program fill with its public orderbook record, values USDC and USDT at $1 and otherwise uses historical token prices at settlement.",
    },
  },
};

export default adapter;
