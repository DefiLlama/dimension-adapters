import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// https://docs.yieldbasis.com/user/advanced-concepts-economics

const ABI = {
    marketCount: "uint256:market_count",
    markets: "function markets(uint256 arg0) view returns ((address asset_token, address cryptopool, address amm, address lt, address price_oracle, address virtual_pool, address staker))",
    stablecoin: 'address:STABLECOIN',
    // Cryptopool logs the fee as an amount of the bought coin
    poolExchange: 'event TokenExchange(address indexed buyer, uint256 sold_id, uint256 tokens_sold, uint256 bought_id, uint256 tokens_bought, uint256 fee, uint256 packed_price_scale)',
    ammExchange: 'event TokenExchange(address indexed buyer, uint256 sold_id, uint256 tokens_sold, uint256 bought_id, uint256 tokens_bought, uint256 fee, uint256 price_oracle)',
    pricePerShare: 'uint256:pricePerShare',
    totalSupply: 'uint256:totalSupply',
    balanceOf: 'function balanceOf(address) view returns(uint256)',
    decimals: 'uint8:decimals',
    fundEpoch: 'event FundEpoch(uint256 indexed epoch, address indexed token, uint256 amount)',
    transfer: 'event Transfer(address indexed sender, address indexed receiver, uint256 value)',
    pid: 'address:pid',
}

const CRYPTOPOOL_SWAP_FEES = 'Cryptopool Swap Fees';
const LEVERAGE_AMM_SWAP_FEES = 'Leverage AMM Swap Fees';
const LT_HOLDER_FEES = 'Swap Fees To LT Holders';
const VEYB_ADMIN_FEES = 'Admin Fees To veYB Holders';
const RESERVE_ADMIN_FEES = 'Admin Fees To Net Pressure Reserve';

const ADDRESSES = {
    factory: '0x370a449FeBb9411c95bf897021377fe0B7D100c0',
    feeDistributor: '0xD11b416573EbC59b6B2387DA0D2c0D1b3b1F7A90',
    feeSplitter: '0x4B7782FD52143058E4495686EDf8917021D1c346',
}

const pad32 = (address: string) => '0x' + address.slice(2).toLowerCase().padStart(64, '0');

async function fetch(options: FetchOptions): Promise<FetchResult> {
    const dailyFees = options.createBalances();
    const dailyHoldersRevenue = options.createBalances();
    const dailyProtocolRevenue = options.createBalances();

    const markets = await options.api.fetchList({ lengthAbi: ABI.marketCount, itemAbi: ABI.markets, target: ADDRESSES.factory });
    const ltContracts = markets.map((market: any) => market.lt);
    const amms = markets.map((market: any) => market.amm);
    const pools: string[] = [...new Set<string>(markets.map((market: any) => market.cryptopool.toLowerCase()))];

    // Factory requires coins(0) == STABLECOIN and sets asset_token = coins(1) on every cryptopool
    const stablecoin = await options.api.call({ target: ADDRESSES.factory, abi: ABI.stablecoin });
    // Several markets can share one cryptopool, so each market gets only its AMM's share of the pool fees
    const ammLpBalances = await options.api.multiCall({
        abi: ABI.balanceOf,
        calls: markets.map((market: any) => ({ target: market.cryptopool, params: [market.amm] })),
    });
    const lpSupplies = await options.api.multiCall({
        abi: ABI.totalSupply,
        calls: markets.map((market: any) => market.cryptopool),
    });

    const poolLogs = await options.getLogs({ targets: pools, eventAbi: ABI.poolExchange, flatten: false });
    const ammLogs = await options.getLogs({ targets: amms, eventAbi: ABI.ammExchange, flatten: false });

    markets.forEach((market: any, i: number) => {
        const share = Number(lpSupplies[i]) > 0 ? Number(ammLpBalances[i]) / Number(lpSupplies[i]) : 0;

        for (const log of poolLogs[pools.indexOf(market.cryptopool.toLowerCase())]) {
            dailyFees.add(Number(log.bought_id) === 0 ? stablecoin : market.asset_token, Number(log.fee) * share, CRYPTOPOOL_SWAP_FEES);
        }
        for (const log of ammLogs[i]) {
            const r = Number(log.fee) / 1e18;
            // Fee is r of the gross output. A fee taken in LP tokens is valued at the trade price: r of the stablecoin paid
            dailyFees.add(stablecoin, Number(log.bought_id) === 0 ? Number(log.tokens_bought) * r / (1 - r) : Number(log.tokens_sold) * r, LEVERAGE_AMM_SWAP_FEES);
        }
    });

    // FundEpoch carries LT tokens or, in the first epochs, the raw asset
    const fundEpochLogs = await options.getLogs({ target: ADDRESSES.feeDistributor, eventAbi: ABI.fundEpoch });
    // Since Jul 2026 the factory fee_receiver is a FeeSplitter that sends part of the LT admin fees to the net pressure reserve
    const splitterLogs = await options.getLogs({ targets: ltContracts, eventAbi: ABI.transfer, flatten: false, ...{ extraTopics: [pad32(ADDRESSES.feeSplitter)] } });
    if (fundEpochLogs.length || splitterLogs.flat().length) {
        const pricesPerShare = await options.api.multiCall({ calls: ltContracts, abi: ABI.pricePerShare });
        const assetDecimals = await options.api.multiCall({ calls: markets.map((market: any) => market.asset_token), abi: ABI.decimals });
        // LT has 18 decimals and pricePerShare is 1e18-based
        const toAsset = (i: number, amount: any) => Number(amount) * Number(pricesPerShare[i]) / 10 ** (36 - Number(assetDecimals[i]));
        const lts = ltContracts.map((lt: string) => lt.toLowerCase());
        const assets = markets.map((market: any) => market.asset_token.toLowerCase());
        for (const log of fundEpochLogs) {
            const token = log.token.toLowerCase();
            const i = lts.indexOf(token);
            if (i >= 0) dailyHoldersRevenue.addToken(markets[i].asset_token, toAsset(i, log.amount), VEYB_ADMIN_FEES);
            else if (assets.includes(token)) dailyHoldersRevenue.addToken(token, log.amount, VEYB_ADMIN_FEES);
            else throw new Error(`Unknown FundEpoch token ${log.token}`);
        }
        const reserve = splitterLogs.flat().length ? (await options.api.call({ target: ADDRESSES.feeSplitter, abi: ABI.pid })).toLowerCase() : '';
        splitterLogs.forEach((logs: any[], i: number) => {
            for (const log of logs) {
                if (log.receiver.toLowerCase() === reserve) dailyProtocolRevenue.addToken(markets[i].asset_token, toAsset(i, log.value), RESERVE_ADMIN_FEES);
            }
        });
    }

    const dailyRevenue = dailyHoldersRevenue.clone();
    dailyRevenue.addBalances(dailyProtocolRevenue);
    const dailySupplySideRevenue = dailyFees.clone(1, LT_HOLDER_FEES);
    dailySupplySideRevenue.subtract(dailyRevenue, LT_HOLDER_FEES);

    return {
        dailyFees,
        dailyRevenue,
        dailyHoldersRevenue,
        dailySupplySideRevenue,
        dailyProtocolRevenue,
    }
}

const methodology = {
    Fees: "Swap fees paid by traders on the Yield Basis Curve cryptopools (the Yield Basis AMMs' share of LP) and on the Yield Basis leverage AMMs. Cryptopool add and remove liquidity fees are not included.",
    Revenue: "Admin fees taken from LT earnings: funded to FeeDistributor for veYB holders, plus the share sent to the net pressure reserve since July 2026",
    HoldersRevenue: "Admin fees funded to FeeDistributor epochs for veYB holders",
    ProtocolRevenue: "Admin fees the FeeSplitter sends to the net pressure reserve instead of FeeDistributor, since July 2026",
    SupplySideRevenue: "Swap fees minus the admin fees. Negative when a FeeDistributor funding is larger than the swap fees of that period, because one funding covers fees from earlier weeks.",
};

const breakdownMethodology = {
    Fees: {
        [CRYPTOPOOL_SWAP_FEES]: "Swap fees on the Yield Basis Curve cryptopools, Yield Basis AMMs' share of LP",
        [LEVERAGE_AMM_SWAP_FEES]: "Swap fees on the Yield Basis leverage AMMs, paid by traders who rebalance them",
    },
    Revenue: {
        [VEYB_ADMIN_FEES]: "Admin fees distributed to veYB holders",
        [RESERVE_ADMIN_FEES]: "Admin fees sent to the net pressure reserve",
    },
    HoldersRevenue: {
        [VEYB_ADMIN_FEES]: "Admin fees funded to FeeDistributor for veYB holders"
    },
    ProtocolRevenue: {
        [RESERVE_ADMIN_FEES]: "Admin fees sent to the net pressure reserve",
    },
    SupplySideRevenue: {
        [LT_HOLDER_FEES]: "Swap fees left after the admin fees, for LT holders and pool rebalancing",
    },
};

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    fetch,
    chains: [CHAIN.ETHEREUM],
    start: '2025-09-24',
    methodology,
    breakdownMethodology,
    // dexs/curve also reports the cryptopool fees. The flag drops the whole adapter from
    // aggregates, so the leverage AMM fees are left out of them too.
    doublecounted: true,
    // SupplySideRevenue only, on FeeDistributor funding days
    allowNegativeValue: true,
}

export default adapter;
