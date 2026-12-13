import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Each market is its own bonding-curve token contract: users buy from it and sell to it.
// Two factories on each chain created the markets, one for native-coin collateral and one for ERC-20 collateral.
const NATIVE_MARKET_CREATED = 'event PUNZIDeployed(address indexed instance, string symbol, uint8 supplyCurve, uint8 supportCurve)'
const ERC20_MARKET_CREATED = 'event PUNZIErc20Deployed(address indexed instance, string symbol, address indexed collateralToken, uint8 supplyCurve, uint8 supportCurve)'

const NATIVE_BUY = 'event Buy(address indexed buyer, uint256 nativeIn, uint256 tokensMinted, uint256 pricePerToken, uint256 fee)'
const NATIVE_SELL = 'event Sell(address indexed seller, uint256 tokensBurned, uint256 nativeOut, uint256 pricePerToken, uint256 fee)'
const ERC20_BUY = 'event Buy(address indexed buyer, uint256 collateralIn, uint256 tokensMinted, uint256 pricePerToken, uint256 fee)'
const ERC20_SELL = 'event Sell(address indexed seller, uint256 tokensBurned, uint256 collateralOut, uint256 pricePerToken, uint256 fee)'

// A factory and the block it was deployed in.
type Factory = { factory: string; fromBlock: number }

// Factory addresses (the same on every chain): github.com/PUNZIWARS/punzi, VERIFICATION.md
const chainConfig: Record<string, { start: string; native: Factory; erc20: Factory }> = {
  [CHAIN.ETHEREUM]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 26483513 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 26483516 } },
  [CHAIN.OPTIMISM]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 159952684 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 159952696 } },
  [CHAIN.FLARE]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 75265368 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 75265430 } },
  [CHAIN.CRONOS]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 107733760 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 107733844 } },
  [CHAIN.BSC]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 135418197 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 135418281 } },
  [CHAIN.XDAI]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 49440723 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 49440729 } },
  [CHAIN.POLYGON]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 97887945 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 97888016 } },
  [CHAIN.MONAD]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 124943816 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 124943944 } },
  [CHAIN.SONIC]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 83052537 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 83052546 } },
  [CHAIN.HYPERLIQUID]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 52090691 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 52090752 } },
  // [CHAIN.SEI]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 245067659 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 245067708 } }, // getLogs is disabled for sei in this repository's runner
  [CHAIN.RONIN]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 64018034 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 64018047 } },
  [CHAIN.MANTLE]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 103686742 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 103686766 } },
  [CHAIN.KLAYTN]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 233299158 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 233299252 } },
  [CHAIN.BASE]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 61569535 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 61569643 } },
  [CHAIN.PLASMA]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 38550920 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 38550957 } },
  [CHAIN.ARBITRUM]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 527047684 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 527047778 } },
  [CHAIN.CELO]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 83603722 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 83603743 } },
  [CHAIN.AVAX]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 101236632 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 101236656 } },
  [CHAIN.LINEA]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 32696043 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 32696049 } },
  [CHAIN.BERACHAIN]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 29244815 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 29244826 } },
  [CHAIN.PLUME]: { start: '2026-11-24', native: { factory: '0x4799cdcb8d9635aebfeccd691ce2fc0553bada55', fromBlock: 107832837 }, erc20: { factory: '0x2acf1148e206fb9608529ea9afa540eb75bada55', fromBlock: 107832903 } },
}

// A factory's markets, from its creation events up to the end of the window; none before the factory was deployed.
async function listMarkets(options: FetchOptions, { factory, fromBlock }: Factory, eventAbi: string) {
  const toBlock = await options.getToBlock()
  if (toBlock < fromBlock) return []
  return options.getLogs({ target: factory, eventAbi, fromBlock, toBlock, cacheInCloud: true })
}

const fetch = async (options: FetchOptions) => {
  const { native, erc20 } = chainConfig[options.chain]
  const dailyVolume = options.createBalances()

  const nativeCreated = await listMarkets(options, native, NATIVE_MARKET_CREATED)
  const erc20Created = await listMarkets(options, erc20, ERC20_MARKET_CREATED)

  // Volume is each trade's collateral with fees included: a buy's amount already includes the 1% buy fee,
  // and a sale's amount is what the seller received after the 3% sell fee, so the sale's fee is added back.
  if (nativeCreated.length) {
    const markets = nativeCreated.map((log: any) => log.instance)
    const buys = await options.getLogs({ targets: markets, eventAbi: NATIVE_BUY })
    const sells = await options.getLogs({ targets: markets, eventAbi: NATIVE_SELL })
    buys.forEach((log: any) => dailyVolume.addGasToken(log.nativeIn))
    sells.forEach((log: any) => dailyVolume.addGasToken(BigInt(log.nativeOut) + BigInt(log.fee)))
  }

  if (erc20Created.length) {
    const markets = erc20Created.map((log: any) => log.instance)
    const buys = await options.getLogs({ targets: markets, eventAbi: ERC20_BUY, flatten: false })
    const sells = await options.getLogs({ targets: markets, eventAbi: ERC20_SELL, flatten: false })
    erc20Created.forEach((created: any, i: number) => {
      buys[i].forEach((log: any) => dailyVolume.add(created.collateralToken, log.collateralIn))
      sells[i].forEach((log: any) => dailyVolume.add(created.collateralToken, BigInt(log.collateralOut) + BigInt(log.fee)))
    })
  }

  return { dailyVolume }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Volume: 'Collateral value of every buy from and sale to a PUNZI WARS bonding-curve token contract, read from its Buy and Sell events, with the 1% buy fee and the 3% sell fee included. Trades on Sei are not included.',
  },
}

export default adapter
