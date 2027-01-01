import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { formatAddress } from "../utils/utils";

const CCA_FACTORY_V1 = "0x0000ccaDF55C911a2FbC0BB9d2942Aa77c6FAa1D";
const CCA_FACTORY_V1_1 = "0xCCccCcCAE7503Cac057829BF2811De42E16e0bD5";
const CCA_FACTORY_V1_2 = "0x000000001F26a0044BaA66024e7b6599c61963F8";

const AUCTION_CREATED = "event AuctionCreated(address indexed auction, address indexed token, uint256 amount, bytes configData)";
const BID_SUBMITTED_V1 = "event BidSubmitted(uint256 indexed id, address indexed owner, uint256 price, uint128 amount)";
const BID_SUBMITTED_V1_1 = "event BidSubmitted(uint256 indexed id, address indexed owner, uint256 price, uint256 amount)";
const CURRENCY_SWEPT = "event CurrencySwept(address indexed fundsRecipient, uint256 currencyAmount)";
const CURRENCY = "function currency() view returns (address)";

type ChainConfig = {
  start: string;
  factories: {
    address: string;
    fromBlock: number;
  }[];
};

const CONFIGS: Record<string, ChainConfig> = {
  [CHAIN.ETHEREUM]: {
    start: "2025-11-12",
    factories: [
      { address: CCA_FACTORY_V1, fromBlock: 23780787 },
      { address: CCA_FACTORY_V1_1, fromBlock: 24321671 },
      { address: CCA_FACTORY_V1_2, fromBlock: 25503401 },
    ],
  },
  [CHAIN.UNICHAIN]: {
    start: "2025-11-13",
    factories: [
      { address: CCA_FACTORY_V1, fromBlock: 32316559 },
      { address: CCA_FACTORY_V1_1, fromBlock: 38733234 },
      { address: CCA_FACTORY_V1_2, fromBlock: 52952712 },
    ],
  },
  [CHAIN.BASE]: {
    start: "2025-11-20",
    factories: [
      { address: CCA_FACTORY_V1, fromBlock: 38441212 },
      { address: CCA_FACTORY_V1_1, fromBlock: 41336767 },
      { address: CCA_FACTORY_V1_2, fromBlock: 48455862 },
    ],
  },
  [CHAIN.ARBITRUM]: {
    start: "2025-12-18",
    factories: [
      { address: CCA_FACTORY_V1, fromBlock: 411868855 },
      { address: CCA_FACTORY_V1_1, fromBlock: 425561184 },
      { address: CCA_FACTORY_V1_2, fromBlock: 482439583 },
    ],
  },
};

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyVolume = options.createBalances();
  const dailyNotionalVolume = options.createBalances();
  const config = CONFIGS[options.chain];

  const createdLogsByFactory = await Promise.all(
    config.factories.map((factory) =>
      options.getLogs({
        target: factory.address,
        eventAbi: AUCTION_CREATED,
        fromBlock: factory.fromBlock,
        cacheInCloud: true,
      })
    )
  );

  const auctionSet = new Set<string>(
    createdLogsByFactory.flat().map((log: any) => formatAddress(log.auction))
  );

  if (!auctionSet.size) return { dailyVolume, dailyNotionalVolume };

  const [rawBidV1, rawBidV1_1, rawSweeps] = await Promise.all([
    // allowParseFailure: other contracts' same-topic logs with a different layout must not fail the scan
    options.getLogs({ noTarget: true, eventAbi: BID_SUBMITTED_V1, onlyArgs: false, allowParseFailure: true }),
    options.getLogs({ noTarget: true, eventAbi: BID_SUBMITTED_V1_1, onlyArgs: false, allowParseFailure: true }),
    options.getLogs({ noTarget: true, eventAbi: CURRENCY_SWEPT, onlyArgs: false, allowParseFailure: true }),
  ]);

  const bidLogs = [...rawBidV1, ...rawBidV1_1].filter((log: any) => auctionSet.has(formatAddress(log.address)));
  const sweepLogs = rawSweeps.filter((log: any) => auctionSet.has(formatAddress(log.address)));

  const activeAuctions = Array.from(new Set<string>([
    ...bidLogs.map((log: any) => formatAddress(log.address)),
    ...sweepLogs.map((log: any) => formatAddress(log.address)),
  ]));
  if (!activeAuctions.length) return { dailyVolume, dailyNotionalVolume };

  const currencies = await options.api.multiCall({
    abi: CURRENCY,
    calls: activeAuctions,
    permitFailure: true,
  });

  // an auction whose currency() call failed is skipped, the rest are still counted
  const auctionCurrencyByAddress: Record<string, string> = {};
  for (let i = 0; i < activeAuctions.length; i++) {
    if (currencies[i]) auctionCurrencyByAddress[activeAuctions[i]] = formatAddress(currencies[i]);
  }

  for (const log of bidLogs) {
    const currency = auctionCurrencyByAddress[formatAddress(log.address)];
    if (currency) dailyNotionalVolume.add(currency, log.args.amount);
  }
  for (const log of sweepLogs) {
    const currency = auctionCurrencyByAddress[formatAddress(log.address)];
    if (currency) dailyVolume.add(currency, log.args.currencyAmount);
  }

  return { dailyVolume, dailyNotionalVolume };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology: {
    Volume: "Realized Uniswap Launchpad auction proceeds only if the auction graduated. It means we count finalized, withdrawable auction proceeds, not bid budgets.",
    NotionalVolume: "Submitted CCA bid budgets in the auction currency, counted when bids are committed.",
  },
  adapter: CONFIGS,
  fetch,
};

export default adapter;
