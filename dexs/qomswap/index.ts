import { FetchGetLogsOptions, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getUniV2LogAdapter } from "../../helpers/uniswap";

// TVL: DefiLlama-Adapters registries/uniswapV2.js, entry 'qomswap-qomx'.
const FACTORY = "0x35e759b084d97919138Ac8CbC8182fE68dcf69c3";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
// Inclusive range. Leave headroom below QOM Chain's 10,000-block eth_getLogs limit
// because the DefiLlama SDK may add a small buffer around the requested blocks.
const CHUNK_BLOCKS = 5000;

function chunkedLogs(options: FetchOptions): FetchOptions["getLogs"] {
  const fetchRange = async (params: FetchGetLogsOptions, fromBlock: number, toBlock: number): Promise<any[]> => {
    try {
      const logs = await options.getLogs({ ...params, fromBlock, toBlock, maxBlockRange: CHUNK_BLOCKS });
      if (!Array.isArray(logs)) throw new Error("QomSwap: unexpected log response");
      return logs;
    } catch (error) {
      const message = String((error as any)?.message ?? JSON.stringify(error) ?? error);
      const canSplit = /blocks distance|block.?range|range.*(?:large|wide)|too many (?:results|logs|blocks)|response size|payload too large|timed? ?out|query returned more/i.test(message);
      if (fromBlock >= toBlock || !canSplit) throw error;
      const middle = Math.floor((fromBlock + toBlock) / 2);
      const left = await fetchRange(params, fromBlock, middle);
      const right = await fetchRange(params, middle + 1, toBlock);
      return merge(params, left, right);
    }
  };

  const merge = (params: FetchGetLogsOptions, left: any[], right: any[]): any[] => {
    if (params.targets && params.flatten === false) {
      return params.targets.map((_, i) => [...(left[i] || []), ...(right[i] || [])]);
    }
    return [...left, ...right];
  };

  return async (params: FetchGetLogsOptions) => {
    const fromBlock = Number(params.fromBlock ?? await options.getFromBlock());
    const toBlock = Number(params.toBlock ?? await options.getToBlock());
    if (fromBlock > toBlock) return params.targets && params.flatten === false ? params.targets.map(() => []) : [];

    const ranges: [number, number][] = [];
    for (let start = fromBlock; start <= toBlock; start += CHUNK_BLOCKS) {
      ranges.push([start, Math.min(start + CHUNK_BLOCKS - 1, toBlock)]);
    }
    const results: any[][] = new Array(ranges.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, ranges.length) }, async () => {
      while (next < ranges.length) {
        const i = next++;
        results[i] = await fetchRange(params, ranges[i][0], ranges[i][1]);
      }
    }));
    const empty = params.targets && params.flatten === false ? params.targets.map(() => []) : [];
    return results.reduce((all, current) => merge(params, all, current), empty as any[]);
  };
}

const swaps = getUniV2LogAdapter({
  factory: FACTORY,
  fees: 0.003,
  allowReadPairs: true,
  scanLogsByTopic: true,
  noStablePairs: true,
  userFeesRatio: 1,
  customLogic: async ({ dailyVolume, dailyFees, fetchOptions }: any) => {
    // Uniswap V2 fee switch: one sixth of swap fees (0.05% of volume) goes to the protocol
    // when enabled; otherwise all fees stay with liquidity providers.
    const feeTo = await fetchOptions.api.call({ target: FACTORY, abi: "address:feeTo" });
    const protocolShare = String(feeTo).toLowerCase() === ZERO_ADDRESS ? 0 : 1 / 6;
    const protocol = dailyFees.clone(protocolShare, METRIC.PROTOCOL_FEES);
    return {
      dailyVolume,
      dailyFees: dailyFees.clone(1, METRIC.SWAP_FEES),
      dailyUserFees: dailyFees.clone(1, METRIC.SWAP_FEES),
      dailyRevenue: protocol,
      dailyProtocolRevenue: dailyFees.clone(protocolShare, METRIC.PROTOCOL_FEES),
      dailyHoldersRevenue: dailyFees.clone(0, METRIC.PROTOCOL_FEES),
      dailySupplySideRevenue: dailyFees.clone(1 - protocolShare, METRIC.LP_FEES),
    };
  },
});

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.QOM_CHAIN]: {
      start: "2026-11-24",
      fetch: (options: FetchOptions) => swaps({ ...options, getLogs: chunkedLogs(options) }),
    },
  },
  methodology: {
    Volume: "Trading volume from Swap events emitted by pairs created by the QomSwap factory on QOM Chain.",
    Fees: "Traders pay a 0.30% fee on each swap.",
    UserFees: "Traders pay a 0.30% fee on each swap.",
    Revenue: "One sixth of swap fees (0.05% of trading volume) accrues to the protocol while the factory protocol fee is enabled.",
    ProtocolRevenue: "One sixth of swap fees accrues to the protocol while the factory protocol fee is enabled.",
    HoldersRevenue: "This adapter does not attribute swap fees directly to token holders.",
    SupplySideRevenue: "The remainder of swap fees accrues to liquidity providers: five sixths when the protocol fee is enabled, otherwise all swap fees.",
  },
  breakdownMethodology: {
    Fees: { [METRIC.SWAP_FEES]: "Trading fees paid by swappers." },
    UserFees: { [METRIC.SWAP_FEES]: "Trading fees paid by swappers." },
    Revenue: { [METRIC.PROTOCOL_FEES]: "Share of swap fees accrued by the protocol." },
    ProtocolRevenue: { [METRIC.PROTOCOL_FEES]: "Share of swap fees accrued by the protocol." },
    HoldersRevenue: { [METRIC.PROTOCOL_FEES]: "Swap fees distributed directly to token holders." },
    SupplySideRevenue: { [METRIC.LP_FEES]: "Share of swap fees accrued by liquidity providers." },
  },
};

export default adapter;
