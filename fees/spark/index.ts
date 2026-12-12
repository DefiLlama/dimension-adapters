import { CHAIN } from "../../helpers/chains";
import type { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { AaveLendingPoolConfig, getPoolFees } from "../../helpers/aave";
import { addTokensReceived } from "../../helpers/token";
import { METRIC } from "../../helpers/metrics";

const methodology = {
  Fees: 'Include borrow interest, flashloan fee, liquidation fee and penalty paid by borrowers. On Ethereum from 2025-04-06, the supplier interest the Spark Liquidity Layer earns on its DAI, USDS, USDT, USDC, PYUSD and RLUSD supply is left out: the Spark Liquidity Layer listing counts it as its own fees.',
  Revenue: 'Amount of fees go to Spark treasury.',
  SupplySideRevenue: 'Amount of fees distributed to suppliers, without the supplier interest of the Spark Liquidity Layer on Ethereum from 2025-04-06, which the Spark Liquidity Layer listing counts.',
  ProtocolRevenue: 'Amount of fees go to Spark treasury.',
  HoldersRevenue: 'SPK tokens bought back by Spark treasury using protocol surplus.',
}

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]: 'All interest paid by borrowers from all markets, minus the supplier interest earned by the Spark Liquidity Layer on Ethereum DAI, USDS, USDT, USDC, PYUSD and RLUSD from 2025-04-06 (counted in the Spark Liquidity Layer listing).',
    [METRIC.LIQUIDATION_FEES]: 'Fees from liquidation penalty and bonuses.',
    [METRIC.FLASHLOAN_FEES]: 'Flashloan fees paid by flashloan borrowers and executors.',
  },
  Revenue: {
    [METRIC.BORROW_INTEREST]: 'A portion of interest paid by borrowers from all markets.',
    [METRIC.LIQUIDATION_FEES]: 'A portion of fees from liquidation penalty and bonuses.',
    [METRIC.FLASHLOAN_FEES]: 'A portion of fees paid by flashloan borrowers and executors.',
  },
  SupplySideRevenue: {
    [METRIC.BORROW_INTEREST]: 'Amount of interest distributed to lenders from all markets, minus the interest earned by the Spark Liquidity Layer on Ethereum DAI, USDS, USDT, USDC, PYUSD and RLUSD from 2025-04-06 (counted in the Spark Liquidity Layer listing).',
    [METRIC.LIQUIDATION_FEES]: 'Fees from liquidation penalty and bonuses are distributed to lenders.',
    [METRIC.FLASHLOAN_FEES]: 'Flashloan fees paid by flashloan borrowers and executors are distributed to lenders.',
  },
  ProtocolRevenue: {
    [METRIC.BORROW_INTEREST]: 'Amount of interest distributed to lenders from all markets are collected by Spark treasury.',
    [METRIC.LIQUIDATION_FEES]: 'A portion of fees from liquidation penalty and bonuses are colected by Spark treasury.',
    [METRIC.FLASHLOAN_FEES]: 'A portion of fees paid by flashloan borrowers and executors are collected by Spark treasury.',
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: 'Spark treasury buys back SPK tokens using protocol surplus revenue.'
  }
}

interface PoolConfig {
    version: number;
    lendingPoolProxy: string;
    dataProvider: string;
    excludedSupplierAssets?: AaveLendingPoolConfig['excludedSupplierAssets'];
}

interface Config {
    pools: PoolConfig[]
    start: string
}

const SLL_ALM_PROXY = '0x1601843c5E9bC251A3272907010AFa41Fa18347E'

export const chainConfig: Record<string, Config> = {
    [CHAIN.ETHEREUM]: {
        pools: [
            {
            version: 3,
            lendingPoolProxy: '0xc13e21b648a5ee794902342038ff3adab66be987',
            dataProvider: '0xfc21d6d146e6086b8359705c8b28512a983db0cb',
            // The Spark Liquidity Layer ALM proxy supplies to these reserves. fees/spark-liquidity-layer books the
            // interest it earns on them (after the reserve factor) as 'Sparklend Yields' from its start, 2025-04-06.
            excludedSupplierAssets: Object.fromEntries([
                ['0x6b175474e89094c44da98b954eedeac495271d0f', '0x4dedf26112b3ec8ec46e7e31ea5e123490b05b8b'], // DAI, spDAI
                ['0xdc035d45d973e3ec169d2276ddab16f1e407384f', '0xc02ab1a5eaa8d1b114ef786d9bde108cd4364359'], // USDS, spUSDS
                ['0xdac17f958d2ee523a2206206994597c13d831ec7', '0xe7df13b8e3d6740fe17cbe928c7334243d86c92f'], // USDT, spUSDT
                ['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', '0x377c3bd93f2a2984e1e7be6a5c22c525ed4a4815'], // USDC, spUSDC
                ['0x6c3ea9036406852006290770bedfcaba0e23a0e8', '0x779224df1c756b4edd899854f32a53e8c2b2ce5d'], // PYUSD, spPYUSD
                ['0x8292bb45bf1ee4d140127049757c2e0ff06317ed', '0x59275fb72c8004f44ba44432e25082932fd677f1'], // RLUSD, spRLUSD
            ].map(([reserve, aToken]) => [reserve, { aToken, suppliers: [SLL_ALM_PROXY], start: 1743897600 }])), // 2025-04-06
            },
        ],
        start: '2023-03-08',
    },
    [CHAIN.XDAI]: {
        pools: [
            {
            version: 3,
            lendingPoolProxy: '0x2dae5307c5e3fd1cf5a72cb6f698f915860607e0',
            dataProvider: '0x2a002054a06546bb5a264d57a81347e23af91d18',
            },
        ],
        start: '2023-09-06',
    },
}

const buybackAddress = "0x797B010E0BABb493b8DEDD6F6ce5cc72778C2BF3"
const spk = "0xc20059e0317de91738d13af027dfc4a50781b066"

async function fetch(options: FetchOptions) {
    const dailyFees = options.createBalances();
    const dailyProtocolRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    const pools = chainConfig[options.chain].pools

    for (const pool of pools) {
        await getPoolFees(pool as any, options, { dailyFees, dailySupplySideRevenue, dailyProtocolRevenue });
    }

    const dailyHoldersRevenue = options.createBalances();
    if (options.chain === CHAIN.ETHEREUM) {
        const spkReceived = await addTokensReceived({ options, tokens: [spk], target: buybackAddress });
        dailyHoldersRevenue.addBalances(spkReceived, METRIC.TOKEN_BUY_BACK);
    }

    return {
        dailyFees,
        dailyRevenue: dailyProtocolRevenue,
        dailyProtocolRevenue,
        dailySupplySideRevenue,
        dailyHoldersRevenue,
    };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ETHEREUM]: { fetch, start: chainConfig[CHAIN.ETHEREUM].start },
    [CHAIN.XDAI]:     { fetch, start: chainConfig[CHAIN.XDAI].start }
  },
  methodology,
  breakdownMethodology,
}

export default adapter