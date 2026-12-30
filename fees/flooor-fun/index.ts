import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// single-bid auction contracts, one per NFT collection. Fee split: 0.5% protocol, 4.5% NFT holders
const floorContracts: Record<string, string[]> = {
  [CHAIN.BASE]: [
    '0xF6B2C2411a101Db46c8513dDAef10b11184c58fF', // legacy
    '0xD53292182A342953f446CD4D10Dc177776044306', // previous main
    '0xD3706917c71b1A81CeCc31311C6B41eac344DDb5', // loopers (previous)
    '0x0c2d41b6896a7dde2641a0fe04165df180c43242', // warplets (previous)
    '0x0DA60a9965e1059F2258d5e74c3839844FEF1Cf9', // gnars
    '0x89350393e99f1df89D09376a02a99BAE9aBc8d8F', // based nouns
    '0x0669583e7d5bE64967153dd276987415926b5e32', // based onchain dinos
    '0x7b4A2c265dECE5A48e9c9232de1bd4940dfb6A0F', // base day one
    '0xE0AB0cE2FF407f53b9384205258C037c22cB03A0', // ok computers
  ],
  [CHAIN.ETHEREUM]: [
    '0xefa16aadbaa124b0e5bceabef29d78a02f1ff528', // nouns
    '0x5499a7997E32F3B4Cef9F5ad11a4c460e3fb21F8', // loot
    '0xA1BB0dDAA2f16205F9BB2C549E02591a4Fac7997', // mayc
    '0xC251CcA1b501C0270cfFFe8C69333A88e9A3e15e', // bayc
    '0x6A1cFbD873113324416235EbbC88676d6fED413b', // afrens
    '0x3fDFcFb110D0641DF9d4f064174A43A2FEb5b3b1', // punks
    '0x450329CF0A376B9833711be46d3FE026e6C178Bf', // pudgy penguins
    '0x55747c2eF16736d8b1E640F4cA239972B7f35A93', // doodles
    '0x2e812659E531b0C45e457281D03e441BdD769bD4', // lil pudgys
    '0xF8c9029a08F77ddfdCA382A58dCF2dF302e9E510', // azuki
    '0x9ba6019Ecd3479925364786DB8bA6EDa11c1fba2', // milady
  ],
  [CHAIN.ROBINHOOD]: [
    '0x352E6e9EF7BA1BC4398C2c3784dFdF1930D0df32', // hashcats
    '0x04ec8eDB287D20f29B834b47a44713d814b0788a', // stonkbrokers
    '0xa14b6A3980C178D8f446F6a33Bad83a9aAa2D09D', // rh machines
    '0xc347759352F8f2e556CE6A0Ea8048Fb48cfFca45', // quotrons
    '0xe01A6aCa062aeC8E44CbB6A476769d30CF30e824', // lives
  ],
}

// bid-queue auction contracts (live since December 2026). Fee split: 1% protocol, 2% NFT holders,
// 2% other standing bidders (whatever is not paid out to bidders goes to the NFT holders pool)
const bidQueueContracts: Record<string, string[]> = {
  [CHAIN.BASE]: [
    '0x82E26ADBA6e89079E1451dd6a6596cA5ef5D4E59', // current main (vrnouns)
    '0xA89A3c43d5C192603a3575a1770FD1185430e563', // loopers
    '0x70bce4f4fC1595bfe0E3f918e839Ee28fB0d1947', // warplets
    '0x523578a2904896C30c73440cFbE6b2DA2E71DeE1', // pixie chess
  ],
}

const eventAbi = 'event SaleSettled(address indexed seller, address indexed buyer, uint256 indexed tokenId, uint256 amount)';
const bidRewardAbi = 'event BidRewardPaid(address indexed bidder, uint256 indexed tokenId, uint256 amount)';

//https://vrnouns.gitbook.io/flooor/documentation/documentation-en/getting-started/fee-calculations
const FEE_MULTIPLIER = 500;
const BPS = 10000;
const PROTOCOL_FEE_SHARE = 50;
const NFT_HOLDERS_FEE_SHARE = 450;
const BID_QUEUE_PROTOCOL_FEE_SHARE = 100;
const BID_QUEUE_SUPPLY_SIDE_FEE_SHARE = 400;

// sales where a wallet sells to its own bid are not counted
const getSales = async (options: FetchOptions, targets: string[]) => {
  const logs = await options.getLogs({ eventAbi, targets, onlyArgs: false });
  return logs.filter(({ args }) => args.seller !== args.buyer);
}

const saleKey = (log: any) => `${log.transactionHash}-${log.args.tokenId}`;

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const floorSales = await getSales(options, floorContracts[options.chain]);

  floorSales.forEach(({ args: l }) => {
    dailyVolume.addGasToken(l.amount);
    dailyFees.addGasToken(l.amount * BigInt(FEE_MULTIPLIER) / BigInt(BPS), "NFT Sale Fees");
    dailyProtocolRevenue.addGasToken(l.amount * BigInt(PROTOCOL_FEE_SHARE) / BigInt(BPS), "NFT Sale Fees to Protocol");
    dailySupplySideRevenue.addGasToken(l.amount * BigInt(NFT_HOLDERS_FEE_SHARE) / BigInt(BPS), "NFT Sale Fees to NFT Holders");
  })

  const targets = bidQueueContracts[options.chain];
  if (targets) {
    const sales = await getSales(options, targets);
    const countedSales = new Set(sales.map(saleKey));
    const bidRewards = (await options.getLogs({ eventAbi: bidRewardAbi, targets, onlyArgs: false }))
      .filter(l => countedSales.has(saleKey(l)));

    sales.forEach(({ args: l }) => {
      dailyVolume.addGasToken(l.amount);
      dailyFees.addGasToken(l.amount * BigInt(FEE_MULTIPLIER) / BigInt(BPS), "NFT Sale Fees");
      dailyProtocolRevenue.addGasToken(l.amount * BigInt(BID_QUEUE_PROTOCOL_FEE_SHARE) / BigInt(BPS), "NFT Sale Fees to Protocol");
      dailySupplySideRevenue.addGasToken(l.amount * BigInt(BID_QUEUE_SUPPLY_SIDE_FEE_SHARE) / BigInt(BPS), "NFT Sale Fees to NFT Holders");
    })

    // move the part paid to standing bidders out of the NFT holders share
    bidRewards.forEach(({ args: l }) => {
      dailySupplySideRevenue.addGasToken(-l.amount, "NFT Sale Fees to NFT Holders");
      dailySupplySideRevenue.addGasToken(l.amount, "NFT Sale Fees to Bidders");
    })
  }

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue: dailyProtocolRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  }

}

const methodology = {
  Volume: 'Counts the total volume of NFTs sold on the platform, excluding sales where the seller and the buyer are the same wallet.',
  Fees: 'Counts the total fees charged on NFT sales (5% of the winning bid), excluding sales where the seller and the buyer are the same wallet.',
  Revenue: '1% of the winning bid goes to the protocol on the bid-queue contracts (0.5% on the single-bid contracts).',
  ProtocolRevenue: '1% of the winning bid goes to the protocol on the bid-queue contracts (0.5% on the single-bid contracts).',
  SupplySideRevenue: '4% of the winning bid goes to NFT holders and other standing bidders on the bid-queue contracts (4.5% to NFT holders on the single-bid contracts).',
}

const breakdownMethodology = {
  Fees: {
    'NFT Sale Fees': 'Counts the total fees charged on NFT sales (5% of the winning bid), excluding sales where the seller and the buyer are the same wallet.',
  },
  Revenue: {
    'NFT Sale Fees to Protocol': '1% of the winning bid goes to the protocol on the bid-queue contracts (0.5% on the single-bid contracts).',
  },
  ProtocolRevenue: {
    'NFT Sale Fees to Protocol': '1% of the winning bid goes to the protocol on the bid-queue contracts (0.5% on the single-bid contracts).',
  },
  SupplySideRevenue: {
    'NFT Sale Fees to NFT Holders': '2% of the winning bid, plus any bidder share not paid out, goes to the NFT holders on the bid-queue contracts (4.5% on the single-bid contracts).',
    'NFT Sale Fees to Bidders': 'Up to 2% of the winning bid is shared among the other standing bidders.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.BASE]: { start: '2025-10-09' },
    [CHAIN.ETHEREUM]: { start: '2026-11-12' },
    [CHAIN.ROBINHOOD]: { start: '2026-09-01' },
  },
  methodology,
  breakdownMethodology,
}

export default adapter;
