import type { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { postURL } from "../utils/fetchURL";
import ADDRESSES from "../helpers/coreAssets.json";

// Superfluid streams ERC-20 SuperTokens continuously by computing recipients'
// balances at read-time rather than emitting per-tick transfers. Two agreement
// types are used: CFA (Constant Flow Agreement) for sender->receiver constant-rate
// flows, and GDA (General Distribution Agreement) for pool-based one-to-many
// distributions. Volume is the value delivered to recipients per chain.
//
// CFA flows do NOT fire on-chain Transfer events while running. Each CFA flow
// segment is captured as a `StreamPeriod` with `flowRate`, `startedAtTimestamp`,
// and (eventually) `stoppedAtTimestamp`. We sum the per-window apportioned
// time-integral `flowRate * (effectiveEnd - effectiveStart)` across every
// StreamPeriod that overlaps the [from, to) window. GDA instant distributions
// fire one-shot events with `actualAmount` which we sum directly. GDA
// continuous flow distributions are omitted (sub-1% of total volume per
// cumulative aggregates) and would require a separate pool-flow time-integral.
//
// The time-integral is trustworthy here in a way it was not for LlamaPay or
// Sablier: every Superfluid stream is backed by a buffer deposit (typically ~4
// hours of streamed amount). If the sender goes insolvent, the stream
// auto-liquidates and the deposit is settled to the receiver (or burned).
// Permissionless unfunded high-rate streams that poisoned LlamaPay's Σ-rate
// metric are not possible here; what is streamed is, in expectation,
// delivered. Pre-funded buffers also mean there is no withdraw-event we could
// sum instead -- recipient balances accrue via accounting, with no Transfer
// emitted until the recipient later moves the SuperToken.
//
// Each chain has its own self-hosted subgraph at
// `subgraph-endpoints.superfluid.dev`. No unified multi-chain indexer exists.

const PAGE_SIZE = 1000;

const CONFIG: Record<string, { endpoint: string; start: string; wnative: string }> = {
  [CHAIN.ETHEREUM]: {
    endpoint: "https://subgraph-endpoints.superfluid.dev/eth-mainnet/protocol-v1",
    start: "2022-12-15",
    wnative: ADDRESSES.ethereum.WETH,
  },
  [CHAIN.OPTIMISM]: {
    endpoint: "https://subgraph-endpoints.superfluid.dev/optimism-mainnet/protocol-v1",
    start: "2022-04-15",
    wnative: ADDRESSES.optimism.WETH_1,
  },
  [CHAIN.BSC]: {
    endpoint: "https://subgraph-endpoints.superfluid.dev/bsc-mainnet/protocol-v1",
    start: "2022-06-29",
    wnative: ADDRESSES.bsc.WBNB,
  },
  [CHAIN.XDAI]: {
    endpoint: "https://subgraph-endpoints.superfluid.dev/xdai-mainnet/protocol-v1",
    start: "2021-03-05",
    wnative: ADDRESSES.xdai.WXDAI,
  },
  [CHAIN.POLYGON]: {
    endpoint: "https://subgraph-endpoints.superfluid.dev/polygon-mainnet/protocol-v1",
    start: "2021-03-08",
    wnative: ADDRESSES.polygon.WMATIC_2,
  },
  [CHAIN.BASE]: {
    endpoint: "https://subgraph-endpoints.superfluid.dev/base-mainnet/protocol-v1",
    start: "2023-08-07",
    wnative: ADDRESSES.base.WETH,
  },
  [CHAIN.ARBITRUM]: {
    endpoint: "https://subgraph-endpoints.superfluid.dev/arbitrum-one/protocol-v1",
    start: "2022-03-16",
    wnative: ADDRESSES.arbitrum.WETH,
  },
  [CHAIN.CELO]: {
    endpoint: "https://subgraph-endpoints.superfluid.dev/celo-mainnet/protocol-v1",
    start: "2023-03-13",
    wnative: ADDRESSES.celo.CELO,
  },
  [CHAIN.AVAX]: {
    endpoint: "https://subgraph-endpoints.superfluid.dev/avalanche-c/protocol-v1",
    start: "2022-05-17",
    wnative: ADDRESSES.avax.WAVAX,
  },
  [CHAIN.SCROLL]: {
    endpoint: "https://subgraph-endpoints.superfluid.dev/scroll-mainnet/protocol-v1",
    start: "2024-01-31",
    wnative: ADDRESSES.scroll.WETH,
  },
};

const ZERO_ADDRESS = ADDRESSES.null;

const EXPLOIT_STREAM_PERIODS = new Set([
  // OPx drain via an unbacked 852.8M OPx stream, Optimism 2026-11-26, tx 0xf206c97dd03820f005dcf2604043510b148492fa4d2e372d1c600ec82e3c6d45
  "0x1635f11c7f400ae6f06f4330b5aa82bc00721096-0x770c8e22be05c642872e85a09395f9372fa30bdd-0x1828bff08bd244f7990eddcd9b19cc654b33cdb4-0.0-0.0",
  // same unbacked max-rate stream exploit across 8 SuperTokens, Optimism 2026-12-03 23:47 to 2026-12-04 05:36 UTC
  "0x9011cb9b4c2eb9e5ce3644921c4659c5ff9bd788-0x047c853aa2072bb4dbd0ce556b5cc892d506f3ad-0x4ac8bd1bdae47beef2d1c6aa62229509b962aa0d-0.0-0.0",
  "0xc860a4ea1308d4efbc029fc3ace9eec957aa037c-0x047c853aa2072bb4dbd0ce556b5cc892d506f3ad-0x8430f084b939208e2eded1584889c9a66b90562f-0.0-0.0",
  "0xfecb968543fc3799502eb93d2418b2c83e5d792e-0x047c853aa2072bb4dbd0ce556b5cc892d506f3ad-0x7d342726b69c28d942ad8bfe6ac81b972349d524-0.0-0.0",
  "0xd1bafd836f8d457c877da1894388b5ace1c920a3-0x047c853aa2072bb4dbd0ce556b5cc892d506f3ad-0x35adeb0638eb192755b6e52544650603fe65a006-0.0-0.0",
  "0x8c1e9c253f8ed6e0aafae6014af1eb4fac852e91-0x047c853aa2072bb4dbd0ce556b5cc892d506f3ad-0x9638ec1d29dfa9835fdb7fa74b5b77b14d6ac77e-0.0-0.0",
  "0xcfa0d39939bb343ea6c4d7fbf11edf036c3e8fce-0x382a6ea887279038963dae2ce1ace9c7b10208f0-0xaa6db004761858dcd77cbc4a7be98ac6a0635c8b-0.0-0.0",
  "0x47805f312f626cb2a70591cd7926a274ebf30fa4-0xc12f5621702aafd1d0cdfe31cbbf7d8d8f69a69e-0x9f41d0aa24e599fd8d0c180ee3c0f609dc41c622-0.0-0.0",
  "0xacbebfebd382501bd069a3c0c96b0c8b5b4b400d-0x7e8af6867bb2cb556e3c29289e3125d89c9d96ce-0x4cab5b9930210e2edc6a905b9c75d615872a1a7e-0.0-0.0",
  "0x6c334796e9cb49a1023d348a372eb2c240898d05-0xbb151e2c887d1de433f3ecd469800aec80fe58e8-0x4ac8bd1bdae47beef2d1c6aa62229509b962aa0d-0.0-0.0",
  "0xe576caa77b6d650fa8e2f0089429cab8ae7c221f-0x522b8238534dd3c34d2507ddf601b1ddc8ee3ff1-0x1828bff08bd244f7990eddcd9b19cc654b33cdb4-0.0-0.0",
  "0x6ef68d8bf0ca6f8442d108f953dd71ccd07dfc2d-0x488ed1d0ad3b5a9a9f5a045fc17089d2bf97b4a4-0x8430f084b939208e2eded1584889c9a66b90562f-0.0-0.0",
  "0xcd8397fab79d98c9bbce40a63bac6a102492289a-0x512eac92521d769ff2aedeebcae6727b39bd79f2-0x35adeb0638eb192755b6e52544650603fe65a006-0.0-0.0",
  // two open unbacked PROx streams on Base, 2026-12-15 18:21:47 UTC, block 70842659, tx 0xe3ecbd76c2987eac3e85b31edf8cbbd6042c963a7aebdbc59d861e172f97fe18
  "0x21fbdc8650220316c662e5d0f8b3a559bd8b7c32-0x3c7d14d2173debda2e989690e887a17f8f336569-0xec5ea2a4e5b92b2675fcce2d60de4349b9af1ff5-0.0-0.0",
  "0x21fbdc8650220316c662e5d0f8b3a559bd8b7c32-0x3dca9d07d55621638a43c6ede150386f78054adf-0xec5ea2a4e5b92b2675fcce2d60de4349b9af1ff5-0.0-0.0",
]);

interface Token {
  id: string;
  decimals: number;
  isNativeAssetSuperToken: boolean;
  underlyingAddress: string;
  underlyingToken: { decimals: number } | null;
}

interface StreamPeriod {
  id: string;
  flowRate: string;
  startedAtTimestamp: string;
  stoppedAtTimestamp: string | null;
  token: Token;
}

interface InstantDist {
  id: string;
  actualAmount: string;
  pool: { token: Token };
}

// StreamPeriods that overlap [from, to). `open=true` returns still-flowing
// periods (stoppedAtTimestamp is null); `open=false` returns closed periods
// whose stoppedAtTimestamp falls within or after window start.
const buildStreamPeriodQuery = (toTs: number, fromTs: number, open: boolean, cursor: string) => `{
  streamPeriods(
    first: ${PAGE_SIZE}
    where: {
      startedAtTimestamp_lt: "${toTs}"
      ${open ? "stoppedAtTimestamp: null" : `stoppedAtTimestamp_gte: "${fromTs}"`}
      id_gt: "${cursor}"
    }
    orderBy: id
  ) {
    id
    flowRate
    startedAtTimestamp
    stoppedAtTimestamp
    token {
      id
      decimals
      isNativeAssetSuperToken
      underlyingAddress
      underlyingToken { decimals }
    }
  }
}`;

const buildInstantDistQuery = (fromTs: number, toTs: number, cursor: string) => `{
  instantDistributionUpdatedEvents(
    first: ${PAGE_SIZE}
    where: {
      timestamp_gte: "${fromTs}"
      timestamp_lt: "${toTs}"
      actualAmount_gt: "0"
      id_gt: "${cursor}"
    }
    orderBy: id
  ) {
    id
    actualAmount
    pool {
      token {
        id
        decimals
        isNativeAssetSuperToken
        underlyingAddress
        underlyingToken { decimals }
      }
    }
  }
}`;

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const cfg = CONFIG[options.chain];
  const from = options.fromTimestamp;
  const to = options.toTimestamp;

  // Generic Subgraph cursor-paginator: walks one query type until a page
  // returns fewer than PAGE_SIZE rows. The query builder receives the last
  // seen `id` for the next page's `id_gt` filter.
  const paginate = async <T extends { id: string }>(
    buildQuery: (cursor: string) => string,
    extractRows: (data: any) => T[]
  ): Promise<T[]> => {
    const all: T[] = [];
    let cursor = "";
    while (true) {
      const res: { data: any } = await postURL(cfg.endpoint, { query: buildQuery(cursor) });
      const page = extractRows(res.data);
      if (!page.length) break;
      all.push(...page);
      if (page.length < PAGE_SIZE) break;
      cursor = page[page.length - 1].id;
    }
    return all;
  };

  const [allClosedPeriods, allOpenPeriods, instantDists] = await Promise.all([
    paginate<StreamPeriod>(
      (c) => buildStreamPeriodQuery(to, from, false, c),
      (d) => d.streamPeriods
    ),
    paginate<StreamPeriod>(
      (c) => buildStreamPeriodQuery(to, from, true, c),
      (d) => d.streamPeriods
    ),
    paginate<InstantDist>(
      (c) => buildInstantDistQuery(from, to, c),
      (d) => d.instantDistributionUpdatedEvents
    ),
  ]);
  const isLegit = (p: StreamPeriod) => !EXPLOIT_STREAM_PERIODS.has(p.id);
  const closedPeriods = allClosedPeriods.filter(isLegit);
  const openPeriods = allOpenPeriods.filter(isLegit);

  // SuperTokens are normalized to 18 decimals; underlying may differ
  // (USDC=6, WBTC=8). Convert SuperToken wei -> underlying wei before
  // calling balances.add (which prices against the underlying).
  const addStreamed = (token: Token, supertokenWei: bigint) => {
    if (supertokenWei <= 0n) return;
    const underlyingDecimals = token.underlyingToken?.decimals ?? 18;
    const shift = 18 - underlyingDecimals;
    const underlyingWei = shift > 0 ? supertokenWei / 10n ** BigInt(shift) : supertokenWei;
    if (underlyingWei === 0n) return;

    // Native-asset SuperTokens (ETHx, MATICx, AVAXx, ...) carry a zero-address
    // `underlyingAddress`. Substitute the chain's wrapped-native for pricing.
    const priceAddress = token.isNativeAssetSuperToken ? cfg.wnative : token.underlyingAddress;
    if (!priceAddress || priceAddress === ZERO_ADDRESS) return;

    dailyVolume.add(priceAddress, underlyingWei);
  };

  // CFA: apportion each StreamPeriod's flow to the window.
  for (const p of closedPeriods) {
    const effStart = Math.max(from, Number(p.startedAtTimestamp));
    const effEnd = Math.min(to, Number(p.stoppedAtTimestamp));
    if (effEnd <= effStart) continue;
    addStreamed(p.token, BigInt(p.flowRate) * BigInt(effEnd - effStart));
  }
  for (const p of openPeriods) {
    const effStart = Math.max(from, Number(p.startedAtTimestamp));
    const effEnd = to;
    if (effEnd <= effStart) continue;
    addStreamed(p.token, BigInt(p.flowRate) * BigInt(effEnd - effStart));
  }

  // GDA: instant distributions deliver `actualAmount` at one moment.
  for (const d of instantDists) {
    addStreamed(d.pool.token, BigInt(d.actualAmount));
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology: {
    Volume: "Value delivered to Superfluid stream recipients per chain. Data is sourced from Superfluid's public self-hosted subgraphs.",
  },
  adapter: CONFIG,
  fetch,
};

export default adapter;
