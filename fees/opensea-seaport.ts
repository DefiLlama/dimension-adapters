import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

const contract_v1_1 = '0x00000000006c3852cbef3e08e8df289169ede581';
const contract_v1_2 = '0x00000000000006c7676171937C444f6BDe3D6282';
const contract_v1_4 = '0x00000000000001ad428e4906ae43d8f9852d0dd6';
const contract_v1_5 = '0x00000000000000adc04c56bf30ac9d3c0aaf14dc';
const contract_v1_6 = '0x0000000000000068F116a894984e2DB1123eB395';
const defaultSeaports = [contract_v1_4, contract_v1_5, contract_v1_6]
const defaltFeeCollectors = ['0x0000a26b00c1f0df003000390027140000faa719']

const isFungible = (i: any) => +i.itemType.toString() < 2 // NATIVE or ERC20

const OTHER_FEES = 'Royalties And Third-Party Fees'
const OTHER_FEES_TO_RECIPIENTS = 'Royalties And Third-Party Fees To Creators And Marketplaces'

const event_order_fulfilled = "event OrderFulfilled(bytes32 orderHash, address indexed offerer, address indexed zone, address recipient, (uint8 itemType, address token, uint256 identifier, uint256 amount)[] offer, (uint8 itemType, address token, uint256 identifier, uint256 amount, address recipient)[] consideration)"

const config: any = {
  [CHAIN.ETHEREUM]: {
    // Seaport 1.1 filled the Ethereum orders until 1.4 replaced it in March 2023, 1.2 filled a few in February 2023
    seaports: [contract_v1_1, contract_v1_2, ...defaultSeaports],
    // the OpenSea fee went to 0x5b32 until 2022-06-15, then to 0x8de9 until August 2022
    fees_collectors: [...defaltFeeCollectors, '0x31314e41E743A638FD485d537F4a2B5F57D662bb', '0x1208e7F7AED9d39Ed25ef582B8933e4a1D0DA6af', '0x8de9c5a032463c561423387a9648c5c7bcc5bc90', '0x5b3256965e7c3cf26e11fcaf296dfc8807c01073']
  },
  [CHAIN.ARBITRUM]: {},
  [CHAIN.AVAX]: {},
  [CHAIN.BASE]: {},
  [CHAIN.BLAST]: {},
  [CHAIN.KLAYTN]: {},
  [CHAIN.OPTIMISM]: {},
  [CHAIN.POLYGON]: {
    // Courtyard's wallets. It bought its cards back from users with Seaport offers, and the 6% fee came out of its own offer and went back to it
    same_owner_wallets: [
      '0xf0f4f0b48be34920afef4ed883cd3c947d7ffacc', // buyer until April 2025
      '0x66dbff2ce099d19b4e8c5dc8b254ec7aeaf5e642', // buyer from April 2025
      '0x732134d7f99b90c704d736b360db45425073380f', // fee recipient, e.g. 0x97b50c1ebd4cf7f13021bf8fc41923bc10ca2cfdb585cf342cea0926d1edd118
    ],
  },
  [CHAIN.ZORA]: {},
  [CHAIN.HYPERLIQUID]: {},
  [CHAIN.ROBINHOOD]: {},
  [CHAIN.ELYSIUM]: { start: '2026-11-05' },
}

const fetch = async ({ createBalances, getLogs, chain, }: FetchOptions) => {
  const dailyFees = createBalances()
  const dailyRevenue = createBalances()
  const dailySupplySideRevenue = createBalances()
  const { seaports = defaultSeaports, fees_collectors = defaltFeeCollectors, same_owner_wallets = [] } = config[chain]
  const feeCollectorSet = new Set(fees_collectors.map((i: any) => i.toLowerCase()));
  const sameOwnerSet = new Set(same_owner_wallets.map((i: any) => i.toLowerCase()));

  const logs = await getLogs({ targets: seaports, eventAbi: event_order_fulfilled, })

  logs.forEach(log => {
    const recipients = log.consideration.filter(isFungible) // exclude NFTs (ERC721 and ERC1155)
    if (!recipients.length) return;
    const biggestValue = recipients.reduce((a: any, b: any) => a.amount > b.amount ? a : b)

    // A listing pays the seller in the consideration, as its biggest fungible item. An accepted offer (ERC20 offered, NFT
    // asked) pays the seller out of the offer, outside the consideration, so its fungible consideration is fees only.
    const isOfferFill = log.offer.length > 0 && log.offer.every((i: any) => +i.itemType.toString() === 1) && log.consideration.some((i: any) => !isFungible(i))

    recipients.forEach((consideration: any) => {
      if (!isOfferFill && consideration.recipient === biggestValue.recipient) return; // this is sent to the NFT owner, doesn't include fees
      if (consideration.recipient.toLowerCase() === log.recipient.toLowerCase()) return; // the fulfiller's own proceeds, e.g. a private sale matched as an offer
      if (isOfferFill && sameOwnerSet.has(log.offerer.toLowerCase()) && sameOwnerSet.has(consideration.recipient.toLowerCase())) return; // a fee the buyer pays to itself
      if (feeCollectorSet.has(consideration.recipient.toLowerCase())) {
        dailyFees.add(consideration.token, consideration.amount, METRIC.TRADING_FEES)
        dailyRevenue.add(consideration.token, consideration.amount, 'Trading Fees To OpenSea')
      }
      else {
        dailyFees.add(consideration.token, consideration.amount, OTHER_FEES)
        dailySupplySideRevenue.add(consideration.token, consideration.amount, OTHER_FEES_TO_RECIPIENTS)
      }
    })
  })

  return {
    dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue
  }
}

const seaportConfig = { fetch, start: '2022-06-12', }

const methodology = {
  Fees: 'Marketplace fees, creator royalties and third-party fees paid in the native token or ERC20s on NFT trades filled through Seaport, on listings and on accepted offers. The fee on Courtyard card buybacks on Polygon is left out, because Courtyard pays it to itself.',
  Revenue: 'Marketplace fees paid to OpenSea fee collectors.',
  ProtocolRevenue: 'Marketplace fees paid to OpenSea fee collectors.',
  SupplySideRevenue: 'Fees paid to other recipients on the order: creator royalties, and fees of other marketplaces that use Seaport. The fee Courtyard pays to itself on its card buybacks on Polygon is left out.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: 'Marketplace fees paid to OpenSea fee collectors.',
    [OTHER_FEES]: 'Fees paid to other recipients on the order: creator royalties, and fees of other marketplaces that use Seaport.',
  },
  Revenue: {
    'Trading Fees To OpenSea': 'Marketplace fees paid to OpenSea fee collectors.',
  },
  ProtocolRevenue: {
    'Trading Fees To OpenSea': 'Marketplace fees paid to OpenSea fee collectors.',
  },
  SupplySideRevenue: {
    [OTHER_FEES_TO_RECIPIENTS]: 'Creator royalties paid to creators, and fees of other marketplaces that use Seaport paid to those marketplaces.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology,
  breakdownMethodology,
  adapter: Object.keys(config).reduce((acc: any, chain) => {
    acc[chain] = { ...seaportConfig, start: config[chain].start ?? seaportConfig.start }
    return acc
  }, {}),
};

export default adapter;
