import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// veX (ve.exchange) VeMarket contracts. Each chain lists the current market first,
// followed by earlier deployments that still hold historical sales.
const MARKETS: Record<string, { start: string; markets: string[] }> = {
  [CHAIN.BASE]: {
    start: "2025-10-07",
    markets: [
      "0x5C0e83B4875868eFeB7EDdb299E8013Cd1EF030b",
      "0x82f5CB3226d1e7519a07807bD3087DCB20CEa8D1",
    ],
  },
  [CHAIN.BSC]: {
    start: "2025-11-12",
    markets: [
      "0xCeE76cBa776Ac18fd1822F55226BF578A5566bB1",
      "0x5F652d1784ce3d34078b7bf5CBFDB6AA3Aee22Bb",
    ],
  },
  [CHAIN.HYPERLIQUID]: {
    start: "2025-12-10",
    markets: [
      "0xEacfE55197F35B03B40DCD5af5919eEF7cf1c3Bd",
      "0x79dc34c7DB7f5CaF77570dc331bA43c62EE76e98",
    ],
  },
  [CHAIN.LINEA]: {
    start: "2025-12-29",
    markets: [
      "0xDde190007a8b221397B654D8aEde1A387A5A7AC8",
      "0x79dc34c7DB7f5CaF77570dc331bA43c62EE76e98",
    ],
  },
  [CHAIN.ETHEREUM]: {
    start: "2026-02-17",
    markets: ["0x9fABf891694454E17E687BAF4575aa1396811085"],
  },
  [CHAIN.ROBINHOOD]: {
    start: "2026-07-15",
    markets: ["0x7c88ae9c86B316819434F1C728C21A5c3ce959E0"],
  },
};

const NFT_SOLD_ABI = "event NftSold(uint256 listingID)";
const LISTING_ABI =
  "function getListingByIndex(uint256 _index) view returns (address nft, address seller, address buyer, uint256 tokenId, address fundingToken, uint256 price, uint256 fee, uint256 startDate, uint256 endDate, uint256 saleDate)";

// Fee rates are stored against 1e18 = 100%.
const BASIS_PRECISION = BigInt(1e18);

const FEES_LABEL = "Marketplace Fees";
const REVENUE_LABEL = "Marketplace Fees To Protocol";

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const { markets } = MARKETS[options.chain];

  for (const market of markets) {
    const sales = await options.getLogs({ target: market, eventAbi: NFT_SOLD_ABI });
    if (!sales.length) continue;

    // The sale event carries only the listing id, which is the listing's index in the market.
    // The price, the currency and the fee rate fixed when the listing was created are read
    // from the listing, which cannot change once sold.
    const listings = await options.api.multiCall({
      abi: LISTING_ABI,
      target: market,
      calls: sales.map((sale) => ({ params: [sale.listingID.toString()] })),
    });

    listings.forEach((listing) => {
      const fee = (BigInt(listing.price) * BigInt(listing.fee)) / BASIS_PRECISION;
      // fundingToken is the zero address when the sale was paid in the chain's native coin
      dailyFees.add(listing.fundingToken, fee, FEES_LABEL);
      dailyRevenue.add(listing.fundingToken, fee, REVENUE_LABEL);
    });
  }

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue };
}

const methodology = {
  Fees: "Marketplace fee taken from the sale price of each veNFT sold on veX. The rate is set per collection (0.5% to 2.5%) and fixed when the listing is created.",
  Revenue: "All of the marketplace fee is revenue.",
  ProtocolRevenue: "All of the marketplace fee goes to the protocol's fee recipient.",
};

const breakdownMethodology = {
  Fees: {
    [FEES_LABEL]: "Fee taken from the sale price of each veNFT sold, at the rate fixed on the listing.",
  },
  Revenue: {
    [REVENUE_LABEL]: "The whole marketplace fee, paid to the protocol's fee recipient.",
  },
  ProtocolRevenue: {
    [REVENUE_LABEL]: "The whole marketplace fee, paid to the protocol's fee recipient.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: MARKETS,
  methodology,
  breakdownMethodology,
};

export default adapter;
