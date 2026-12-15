import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from "../adapters/types"
import { CHAIN } from "../helpers/chains"
import * as sdk from '@defillama/sdk'
import * as solana from '../helpers/solana'
import axios from "axios"
import { getCoinSupply } from "../helpers/aptos"
import { getObject } from '../helpers/sui'
import { rpcCall } from '../helpers/ripple'

/**
 * 
 * Ondo manages and issues two stable assets: USDY and OUSG, both work in the same mechanism
 * 
 * The price of OUSG, USDY increase from accrued yields, we count these yields are fees
 * 
 * No management fees on Ondo for now:
 * https://docs.ondo.finance/qualified-access-products/ousg/fees-and-taxes#what-fees-does-ousg-charge
 * https://docs.ondo.finance/general-access-products/usdy/faq/economics-and-fees#what-fees-does-usdy-charge
 */

const methodology = {
  Fees: "The daily yield earned by USDY and OUSG holders, calculated as each token's price increase over the day times the amount of tokens in circulation.",
  Revenue: "Zero. Ondo passes all of this yield to token holders and currently charges no fee (USDY has no fee, OUSG's 0.15% fee is waived until 2027).",
  ProtocolRevenue: 'Zero, for the same reason as Revenue.',
  SupplySideRevenue: 'All of the yield, since 100% goes to USDY and OUSG holders.',
}

const OndoContracts: any = {
  [CHAIN.ETHEREUM]: {
    OUSG: '0x1B19C19393e2d034D8Ff31ff34c81252FcBbee92',
    OUSGOracle: '0x0502c5ae08E7CD64fe1AEDA7D6e229413eCC6abe',
    USDY: '0x96F6eF951840721AdBF46Ac996b59E0235CB985C',
    USDYc: '0xe86845788d6e3E5C2393ADe1a051AE617D974C09',
    USDYOracle: '0xA0219AA5B31e65Bc920B5b6DFb8EdF0988121De0',
  },
  [CHAIN.SOLANA]: {
    OUSG: 'i7u4r16TcsJTgq1kAG8opmVZyVnAKBwLKu6ZPMwzxNc',
    USDY: 'A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6',
  },
  [CHAIN.POLYGON]: {
    OUSG: '0xbA11C5effA33c4D6F8f593CFA394241CfE925811',
  },
  [CHAIN.MANTLE]: {
    USDY: '0x5bE26527e817998A7206475496fDE1E68957c5A6',
  },
  [CHAIN.BSC]: {
    USDY: '0x608593d17A2decBbc4399e4185bE4922F97eD32E',
  },
  [CHAIN.APTOS]: {
    USDY: ADDRESSES.aptos.USDY,
  },
  [CHAIN.ARBITRUM]: {
    USDY: '0x35e050d3C0eC2d29D269a8EcEa763a183bDF9A9D',
  },
  [CHAIN.SUI]: {
    // USDY_TREASURY_CAP_OBJECT_ID
    USDY: '0x9dca9f57a78fa7f132f95a0cf5c4d1b796836145ead7337da6b94012db62267a',
  },
  [CHAIN.NOBLE]: {
    USDY: 'ausdy',
  },
  [CHAIN.SEI]: {
    USDY: '0x54cD901491AeF397084453F4372B93c33260e2A6',
  },
  [CHAIN.STELLAR]: {
    USDY_CODE: 'USDY',
    USDY_ISSUER: 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6',
  },
  [CHAIN.RIPPLE]: {
    OUSG_ISSUER: 'rHuiXXjHLpMP8ZE9sSQU5aADQVWDwv6h5p',
    OUSG_CURRENCY: '4F55534700000000000000000000000000000000',
  },
  [CHAIN.TEMPO]: {
    // TIP-20 token, bridged from Ethereum by burn and mint (https://docs.ondo.finance/addresses)
    USDY: '0x20c000000000000000000000D479B9f6eC0ceFf9',
    decimals: 6,
  },
}

const OndoAbis = {
  totalSupply: 'uint256:totalSupply',
  getPriceData: 'function getPriceData() view returns (uint256 price, uint256 timestamp)',
}

// use the same rates fetched on Ethereum for all chains
async function getPrices(timestamp: number): Promise<{
  OUSG: number;
  USDY: number;
}> {
  const blockNumber = await sdk.blocks.getBlockNumber(CHAIN.ETHEREUM, timestamp)

  const [ousgPriceData, usdyPriceData] = await sdk.api2.abi.multiCall({
    chain: CHAIN.ETHEREUM,
    abi: OndoAbis.getPriceData,
    calls: [
      OndoContracts[CHAIN.ETHEREUM].OUSGOracle,
      OndoContracts[CHAIN.ETHEREUM].USDYOracle,
    ],
    block: blockNumber,
  })

  return {
    OUSG: Number(ousgPriceData.price) / 1e18,
    USDY: Number(usdyPriceData.price) / 1e18,
  }
}

async function getSupply(useChainApi: sdk.ChainApi): Promise<{
  OUSG: number;
  USDY: number;
}> {
  if (useChainApi.chain === CHAIN.SOLANA) {
    const [supplyOUSG, supplyUSDY] = await Promise.all([
      solana.getTokenSupply(OndoContracts[CHAIN.SOLANA].OUSG),
      solana.getTokenSupply(OndoContracts[CHAIN.SOLANA].USDY),
    ])

    return {
      OUSG: Number(supplyOUSG),
      USDY: Number(supplyUSDY),
    }
  } else if (useChainApi.chain === CHAIN.APTOS) {
    const { supply, decimals } = await getCoinSupply(OndoContracts[CHAIN.APTOS].USDY)
    return {
      OUSG: 0,
      USDY: supply / Math.pow(10, decimals),
    }
  } else if (useChainApi.chain === CHAIN.SUI) {
    const treasuryCapInfo = await getObject(OndoContracts[CHAIN.SUI].USDY)
    return {
      OUSG: 0,
      USDY: Number(treasuryCapInfo.fields.total_supply.fields.value) / 1e6,
    }
  } else if (useChainApi.chain === CHAIN.NOBLE) {
    // haven't make sure that this is standard for all coins on noble yet
    // will make it in nobel helper once we reuse this call somewhere
    const res = await axios.get(`https://rest.cosmos.directory/noble/cosmos/bank/v1beta1/supply/by_denom?denom=${OndoContracts[CHAIN.NOBLE].USDY}`);
    return {
      OUSG: 0,
      USDY: Number(parseInt(res.data.amount.amount)) / 1e18,
    }
  } else if (useChainApi.chain === CHAIN.STELLAR) {
    // Total supply = sum of every balance bucket (accounts, contracts/SAC,
    // claimable balances, liquidity pools).
    const { USDY_CODE, USDY_ISSUER } = OndoContracts[CHAIN.STELLAR]
    const res = await axios.get(`https://horizon.stellar.org/assets?asset_code=${USDY_CODE}&asset_issuer=${USDY_ISSUER}`)
    const record = res.data._embedded.records[0]
    const usdy =  Number(record.balances.authorized)
      + Number(record.balances.authorized_to_maintain_liabilities)
      + Number(record.contracts_amount)
      + Number(record.claimable_balances_amount)
      + Number(record.liquidity_pools_amount)
    return {
      OUSG: 0,
      USDY: usdy,
    }
  } else if (useChainApi.chain === CHAIN.RIPPLE) {
    // obligations on the issuing account = total issued supply
    const { OUSG_ISSUER, OUSG_CURRENCY } = OndoContracts[CHAIN.RIPPLE]
    const res = await rpcCall('gateway_balances', [{
      account: OUSG_ISSUER,
      ledger_index: 'validated',
      strict: true,
    }])
    const obligations = res.result.obligations
    return {
      OUSG: Number(obligations[OUSG_CURRENCY]),
      USDY: 0,
    }
  } else {
    const [supplyOUSG, supplyUSDY, supplyUSDYc] = await useChainApi.multiCall({
      abi: OndoAbis.totalSupply,
      calls: [
        OndoContracts[useChainApi.chain].OUSG,
        OndoContracts[useChainApi.chain].USDY,
        OndoContracts[useChainApi.chain].USDYc,
      ],
      permitFailure: true,
    })
    if (OndoContracts[useChainApi.chain].USDY && supplyUSDY == null) throw new Error(`USDY totalSupply read failed on ${useChainApi.chain}`)
    const scale = 10 ** (OndoContracts[useChainApi.chain].decimals ?? 18)

    return {
      OUSG: Number(supplyOUSG ? supplyOUSG : 0) / scale,
      USDY: (Number(supplyUSDY ? supplyUSDY : 0) + Number(supplyUSDYc ? supplyUSDYc : 0)) / scale,
    }
  }
}

const fetch: any = async (options: FetchOptions) => {
  // USD value
  const dailyFees = options.createBalances()

  const oldPrices = await getPrices(options.fromTimestamp)
  const newPrices = await getPrices(options.toTimestamp)

  const supply = await getSupply(options.api)

  dailyFees.addUSDValue(supply.OUSG * (newPrices.OUSG - oldPrices.OUSG))
  dailyFees.addUSDValue(supply.USDY * (newPrices.USDY - oldPrices.USDY))

  return {
    dailyFees,
    dailySupplySideRevenue: dailyFees,
    dailyRevenue: 0,
    dailyProtocolRevenue: 0,
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  methodology,
  runAtCurrTime: true,
  pullHourly: false, // the Solana, Sui, Noble, Stellar and XRPL legs read current supply (runAtCurrTime), so a past hour cannot be read again
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch,
      start: '2023-04-26',
    },
    [CHAIN.SOLANA]: {
      fetch: fetch,
    },
    [CHAIN.POLYGON]: {
      fetch,
      start: '2023-06-03',
    },
    [CHAIN.MANTLE]: {
      fetch,
      start: '2023-10-25',
    },
    [CHAIN.BSC]: {
      fetch,
      start: '2026-08-04', // https://ondo.finance/blog/usdy-is-live-on-bnb-chain
    },
    // [CHAIN.APTOS]: {
    //   fetch: fetch,
    // },
    [CHAIN.ARBITRUM]: {
      fetch: fetch,
      start: '2024-08-08',
    },
    [CHAIN.SUI]: {
      fetch: fetch,
    },
    [CHAIN.NOBLE]: {
      fetch: fetch,
    },
    [CHAIN.SEI]: {
      fetch: fetch,
    },
    [CHAIN.STELLAR]: {
      fetch: fetch,
    },
    [CHAIN.RIPPLE]: {
      fetch: fetch,
    },
    [CHAIN.TEMPO]: {
      fetch,
      start: '2026-08-20', // first USDY mint on Tempo, block 35716052
    },
  },
}

export default adapter
