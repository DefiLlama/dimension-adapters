import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { Balances, ChainApi } from "@defillama/sdk";
import { ethers } from "ethers";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";

const chainConfig = {
    [CHAIN.ETHEREUM]: {
        start: '2025-04-01',
        address: "0x491EDFB0B8b608044e227225C715981a30F3A44E",
        centrifugeVaults: [
            {
                token: "0x8c213ee79581ff4984583c6a801e5263418c4b86",
                vault: "0xfe6920eb6c421f1179ca8c8d4170530cdbdfd77a",
                name: "JSTRY",
                tokenDecimals: 6,
                assetDecimals: 6
            },
            {
                token: "0x5a0f93d040de44e78f251b03c43be9cf317dcf64",
                vault: "0x4880799ee5200fc58da299e965df644fbf46780b",
                name: "JAAA",
                tokenDecimals: 6,
                assetDecimals: 6,
                badDataDays: ["2025-07-28"]
            },
        ],
        aaveHorizonVaults: [
            {
                aToken: "0xE3190143Eb552456F88464662f0c0C4aC67A77eB",
                underlying: "0x8292Bb45bf1Ee4d140127049757C2E0fF06317eD",
                name: "Aave Horizon RLUSD",
                badDataDays: ["2025-11-04"]
            }
        ],
        securitizeVaults: [
            {
                token: "0x6a9DA2D710BB9B700acde7Cb81F10F1fF8C89041",
                priceFeed: "0xd6156F8177aA1a6E0c5278CE437A9BDB32F203ef",
                feedType: "dailyYieldPercentage",
                name: "BUIDL-I",
                tokenDecimals: 6,
            },
            {
                token: "0x51C2d74017390CbBd30550179A16A1c28F7210fc",
                priceFeed: "0xEdC6287D3D41b322AF600317628D7E226DD3add4",
                feedType: "price",
                name: "STAC",
                tokenDecimals: 6,
            }
        ],
        morphoVaults: [
            {
                vault: "0xBEEfF0d672ab7F5018dFB614c93981045D4aA98a",
                name: "bbqAUSD",
                vaultDecimals: 18,
                assetDecimals: 6,
            },
            // Grove x Steakhouse USDC vaults in Grove's address registry:
            // https://github.com/grove-labs/grove-address-registry/blob/622981e83411fa675672073476cbf45d6777c2b5/src/Ethereum.sol#L192-L193
            {
                // first ALM proxy deposit 2026-01-02 (fully withdrawn 2026-03-17): 0xb07450850e7eb441488fb51bc0879462d5f5ca3bfb45ca73f7e821e5cae3b22b
                vault: "0xBEEf2B5FD3D94469b7782aeBe6364E6e6FB1B709",
                name: "grove-bbqUSDC",
                vaultDecimals: 18,
                assetDecimals: 6,
            },
            {
                // first ALM proxy deposit 2026-02-02: 0x9ef4800ca7c47a990b131177ece1613f1939d404f007330a14ed8bfbcd8364d8
                vault: "0xBeefF08dF54897e7544aB01d0e86f013DA354111",
                name: "grove-bbqUSDC",
                vaultDecimals: 18,
                assetDecimals: 6,
            },
        ],
        // Uniswap V3 LP positions in Grove's address registry:
        // https://github.com/grove-labs/grove-address-registry/blob/master/src/Ethereum.sol#L96-L122
        uniswapV3: {
            // first NFPM position (tokenId 1192575) minted to ALM_PROXY on 2026-02-04: 0xee66dafd5221f119789a1c0454c8defd618e314082e18b3bfe1b395073b7c255
            start: '2026-02-04',
            nfpm: "0xC36442b4a4522E871399CD717aBDD847Ab11FE88",
            owners: [
                "0x491EDFB0B8b608044e227225C715981a30F3A44E", // ALM_PROXY
                "0x0DcD9298e163dFD3c0B5b00F0d9093C36e40A153", // PAU_PROXY
            ],
        },
    },
    [CHAIN.AVAX]: {
        start: '2025-07-24',
        address: "0x7107DD8F56642327945294a18A4280C78e153644",
        centrifugeVaults: [
            {
                token: "0x58f93d6b1ef2f44ec379cb975657c132cbed3b6b",
                vault: "0x1121f4e21ed8b9bc1bb9a2952cdd8639ac897784",
                name: "JAAA",
                tokenDecimals: 6,
                assetDecimals: 6
            }
        ]
    },
    [CHAIN.PLUME]: {
        start: '2025-08-22',
        address: "0x1DB91ad50446a671e2231f77e00948E68876F812",
        centrifugeVaults: [
            {
                token: "0x9477724bb54ad5417de8baff29e59df3fb4da74f",
                vault: "0x354a9222571259457b2e98b2285b62e6a9bf4ed3",
                name: "ACRDX",
                tokenDecimals: 18,
                assetDecimals: 6
            }
        ]
    },
    [CHAIN.BASE]: {
        start: '2025-10-29',
        address: "0x9B746dBC5269e1DF6e4193Bcb441C0FbBF1CeCEe",
        morphoVaults: [
            {
                vault: "0xbeef0e0834849aCC03f0089F01f4F1Eeb06873C9",
                name: "steakUSDC",
                vaultDecimals: 18,
                assetDecimals: 6,
            },
            // Grove x Steakhouse USDC vaults in Grove's address registry:
            // https://github.com/grove-labs/grove-address-registry/blob/622981e83411fa675672073476cbf45d6777c2b5/src/Base.sol#L58-L59
            {
                // first ALM proxy deposit 2026-01-19 (fully withdrawn 2026-10-14): 0x2c1593ed789ee008a92515444a1f3c76cfd21dea20901da0bd05ddb762ccc1b6
                vault: "0xBeEf2d50B428675a1921bC6bBF4bfb9D8cF1461A",
                name: "grove-bbqUSDC",
                vaultDecimals: 18,
                assetDecimals: 6,
            },
            {
                // first ALM proxy deposit 2026-09-28: 0xb7ecfefb5a9fda1939ec663ea8717e51738bb220671cdd87ffe8dd24cf438c91
                vault: "0xbeef0786756810478b88982DE00F3CD7fdB8e7c7",
                name: "grove-steakUSDC",
                vaultDecimals: 18,
                assetDecimals: 6,
            },
        ]
    },
    // ALM proxy, Grove x Steakhouse USDG vault and USDG in Grove's address registry:
    // https://github.com/grove-labs/grove-address-registry/blob/622981e83411fa675672073476cbf45d6777c2b5/src/Robinhood.sol#L10-L36
    [CHAIN.ROBINHOOD]: {
        // first full day after the proxy registered for USDG rewards on 2026-08-07 19:15 UTC (payout group 20, block 30454946)
        start: '2026-08-08',
        address: "0x29626c2d8Ca49A51E4dECEEc5499e52983c42BD5",
        usdgRewards: {
            token: ADDRESSES.robinhood.USDG,
            payoutGroupId: 20, // the proxy is the only account in the group
        },
        morphoVaults: [
            {
                // first ALM proxy deposit 2026-08-11: 0x86d3eb691b350e869a6bf97fbd87d3d89668ea34320c7a306bd713e65d37696e
                vault: "0xBEEff039907422219Fb367e525954DDC092854d9",
                name: "grove-steakUSDG",
                vaultDecimals: 18,
                assetDecimals: 6,
            },
        ]
    }
}

async function addCentrifugeYields(options: FetchOptions, dailyFees: Balances) {
    const vaultAddresses = chainConfig[options.chain].centrifugeVaults.map(v => v.vault);
    const tokenDecimals = chainConfig[options.chain].centrifugeVaults.map(v => v.tokenDecimals);
    const assetDecimals = chainConfig[options.chain].centrifugeVaults.map(v => v.assetDecimals);
    const tokenAddresses = chainConfig[options.chain].centrifugeVaults.map(v => v.token);
    const groveWallet = chainConfig[options.chain].address;
    const badDataDays = chainConfig[options.chain].centrifugeVaults.map(v => v.badDataDays);

    const pricePerShareBefore = await options.fromApi.multiCall({
        abi: "uint256:pricePerShare",
        calls: vaultAddresses,
        permitFailure: true,
    })
    const pricePerShareAfter = await options.toApi.multiCall({
        abi: "uint256:pricePerShare",
        calls: vaultAddresses,
        permitFailure: true,
    })

    const tokenBalances = await options.api.multiCall({
        abi: "function balanceOf(address account) view returns (uint256)",
        calls: tokenAddresses.map(token => ({ target: token, params: groveWallet })),
        permitFailure: true,
    })

    for (let i = 0; i < vaultAddresses.length; i++) {
        if (!pricePerShareBefore[i] || !pricePerShareAfter[i] || !tokenDecimals[i] || !assetDecimals[i] || badDataDays[i]?.includes(options.dateString)) {
            continue;
        }
        const priceBefore = pricePerShareBefore[i] / (10 ** assetDecimals[i]);
        const priceAfter = pricePerShareAfter[i] / (10 ** assetDecimals[i]);
        const tokenBalance = tokenBalances[i] / (10 ** tokenDecimals[i]);
        const yieldForPeriod = (priceAfter - priceBefore) * tokenBalance;

        dailyFees.addUSDValue(yieldForPeriod, 'Assets Yields - Centrifuge');
    }
}

async function addAaveHorizonYields(options: FetchOptions, dailyFees: Balances) {
    const aaveTokens = chainConfig[options.chain].aaveHorizonVaults.map(v => v.aToken);
    const groveWallet = chainConfig[options.chain].address;
    const badDataDays = chainConfig[options.chain].aaveHorizonVaults.map(v => v.badDataDays);

    const scaledBalances = await options.api.multiCall({
        abi: "function scaledBalanceOf(address account) view returns (uint256)",
        calls: aaveTokens.map(token => ({ target: token, params: groveWallet })),
        permitFailure: true,
    })

    const previousIndexBefore = await options.fromApi.multiCall({
        abi: "function getPreviousIndex(address) view returns (uint256)",
        calls: aaveTokens.map(token => ({ target: token, params: groveWallet })),
        permitFailure: true,
    })

    const previousIndexAfter = await options.toApi.multiCall({
        abi: "function getPreviousIndex(address) view returns (uint256)",
        calls: aaveTokens.map(token => ({ target: token, params: groveWallet })),
        permitFailure: true,
    })

    for (let i = 0; i < aaveTokens.length; i++) {
        if (!scaledBalances[i] || !previousIndexBefore[i] || !previousIndexAfter[i] || badDataDays[i]?.includes(options.dateString)) {
            continue;
        }
        const scaledBalance = scaledBalances[i] / (10 ** 18);
        const previousIndex = previousIndexBefore[i] / (10 ** 27);
        const currentIndex = previousIndexAfter[i] / (10 ** 27);
        const yieldForPeriod = (currentIndex - previousIndex) * scaledBalance;

        dailyFees.addUSDValue(yieldForPeriod, 'Assets Yields - Aave Horizon');
    }
}

async function addSecuritizeYields(options: FetchOptions, dailyFees: Balances) {
    const groveWallet = chainConfig[options.chain].address;
    const securitizeTokens = chainConfig[options.chain].securitizeVaults.map(v => v.token);
    const priceFeeds = chainConfig[options.chain].securitizeVaults.map(v => v.priceFeed);
    const feedTypes = chainConfig[options.chain].securitizeVaults.map(v => v.feedType);
    const tokenDecimals = chainConfig[options.chain].securitizeVaults.map(v => v.tokenDecimals);

    const tokenBalances = await options.api.multiCall({
        abi: "function balanceOf(address account) view returns (uint256)",
        calls: securitizeTokens.map(token => ({ target: token, params: groveWallet })),
        permitFailure: true,
    })

    const latestAnswerBefore = await options.fromApi.multiCall({
        abi: "function latestAnswer() view returns (int256)",
        calls: priceFeeds,
        permitFailure: true,
    })

    const latestAnswerAfter = await options.toApi.multiCall({
        abi: "function latestAnswer() view returns (int256)",
        calls: priceFeeds,
        permitFailure: true,
    })

    for (let i = 0; i < securitizeTokens.length; i++) {
        if (!tokenBalances[i] || !latestAnswerBefore[i] || !latestAnswerAfter[i]) {
            continue;
        }
        const balance = tokenBalances[i] / (10 ** tokenDecimals[i]);
        const oracleDataAfter = latestAnswerAfter[i] / (10 ** 8);
        const oracleDataBefore = latestAnswerBefore[i] / (10 ** 8);
        let yieldForPeriod = 0;

        if (feedTypes[i] === "dailyYieldPercentage") {
            const ONE_DAY_IN_SECONDS = 86400;
            // the feed returns the accrual of one day, so the reading is the daily rate
            const yieldPercentageForPeriod = oracleDataAfter * (options.endTimestamp - options.startTimestamp) / ONE_DAY_IN_SECONDS;
            yieldForPeriod = balance * yieldPercentageForPeriod;
        }
        else if (feedTypes[i] === "price") {
            yieldForPeriod = balance * (oracleDataAfter - oracleDataBefore);
        }

        dailyFees.addUSDValue(yieldForPeriod, 'Assets Yields - Securitize');
    }
}

async function addMorphoYields(options: FetchOptions, dailyFees: Balances) {
    const morphoVaults = chainConfig[options.chain].morphoVaults.map(v => v.vault);
    const groveWallet = chainConfig[options.chain].address;
    const vaultDecimals = chainConfig[options.chain].morphoVaults.map(v => v.vaultDecimals);
    const assetDecimals = chainConfig[options.chain].morphoVaults.map(v => v.assetDecimals);

    const tokenBalances = await options.api.multiCall({
        abi: "function balanceOf(address account) view returns (uint256)",
        calls: morphoVaults.map(token => ({ target: token, params: groveWallet })),
        permitFailure: true,
    })

    const convertToAssetsBefore = await options.fromApi.multiCall({
        abi: "function convertToAssets(uint256) view returns (uint256)",
        calls: morphoVaults.map((token, index) => ({ target: token, params: String(10 ** vaultDecimals[index]) })),
        permitFailure: true,
    })

    const convertToAssetsAfter = await options.toApi.multiCall({
        abi: "function convertToAssets(uint256) view returns (uint256)",
        calls: morphoVaults.map((token, index) => ({ target: token, params: String(10 ** vaultDecimals[index]) })),
        permitFailure: true,
    })

    for (let i = 0; i < morphoVaults.length; i++) {
        if (!tokenBalances[i] || !convertToAssetsBefore[i] || !convertToAssetsAfter[i]) {
            continue;
        }
        const tokenBalance = tokenBalances[i] / (10 ** vaultDecimals[i]);
        const convertToAssetsBeforeValue = convertToAssetsBefore[i] / (10 ** assetDecimals[i]);
        const convertToAssetsAfterValue = convertToAssetsAfter[i] / (10 ** assetDecimals[i]);
        const yieldForPeriod = (convertToAssetsAfterValue - convertToAssetsBeforeValue) * tokenBalance;

        dailyFees.addUSDValue(yieldForPeriod, 'Assets Yields - Morpho');
    }

}

// USDG credits rewards once a day, at 00:00 UTC, on the balance held at that moment. Read half an hour either side of
// midnight, in the first hourly run of the day, so the credit lands on its own day wherever the midnight block resolves.
// Hourly runs end at HH:59:59 or HH+1:00:00, so the first one starts at 23:59:59 or 00:00:00: the window is anchored on
// startOfDay, which is the same midnight for both, and every later run returns here without a request.
// Rewards accrued = change in what is still unclaimed + what was claimed in between.
async function addUsdgRewards(options: FetchOptions, dailyFees: Balances) {
    if (Math.abs(options.fromTimestamp - options.startOfDay) > 60) return;

    const { address, usdgRewards } = chainConfig[CHAIN.ROBINHOOD];
    const [blockBefore, blockAfter] = await Promise.all([-1800, 1800].map(s => options.getBlock(options.startOfDay + s, options.chain, {})));
    if (!blockBefore || !blockAfter) throw new Error(`No block around ${options.dateString} 00:00 UTC on ${options.chain}`);
    const [availableBefore, availableAfter] = await Promise.all([blockBefore, blockAfter].map(block => new ChainApi({ chain: options.chain, block }).call({
        target: usdgRewards.token,
        abi: "function availableRewardsOf(address account) view returns (uint256)",
        params: address,
    })));
    const claims = await options.getLogs({
        target: usdgRewards.token,
        eventAbi: "event ClaimAllExecuted(uint32 indexed payoutGroupId, address indexed executor, address indexed destination, uint256 amount)",
        fromBlock: blockBefore + 1,
        toBlock: blockAfter,
    });

    let accrued = BigInt(availableAfter) - BigInt(availableBefore);
    for (const claim of claims) {
        if (Number(claim.payoutGroupId) === usdgRewards.payoutGroupId) accrued += BigInt(claim.amount);
    }
    if (accrued < 0n) throw new Error(`Unclaimed USDG rewards fell by ${-accrued} with no claim`);

    dailyFees.add(usdgRewards.token, accrued, 'Assets Yields - USDG Rewards');
}

const UNI_V3_ABI = {
    balanceOf: "function balanceOf(address owner) view returns (uint256)",
    tokenOfOwnerByIndex: "function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)",
    positions: "function positions(uint256 tokenId) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)",
    factory: "function factory() view returns (address)",
    getPool: "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)",
    slot0: "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
    feeGrowthGlobal0X128: "function feeGrowthGlobal0X128() view returns (uint256)",
    feeGrowthGlobal1X128: "function feeGrowthGlobal1X128() view returns (uint256)",
    ticks: "function ticks(int24 tick) view returns (uint128 liquidityGross, int128 liquidityNet, uint256 feeGrowthOutside0X128, uint256 feeGrowthOutside1X128, int56 tickCumulativeOutside, uint160 secondsPerLiquidityOutsideX128, uint32 secondsOutside, bool initialized)",
    collect: "event Collect(uint256 indexed tokenId, address recipient, uint256 amount0, uint256 amount1)",
    increaseLiquidity: "event IncreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
    decreaseLiquidity: "event DecreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
    swap: "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
};

const UNI_V3_TOPICS = {
    collect: ethers.id("Collect(uint256,address,uint256,uint256)"),
    increaseLiquidity: ethers.id("IncreaseLiquidity(uint256,uint128,uint256,uint256)"),
    decreaseLiquidity: ethers.id("DecreaseLiquidity(uint256,uint128,uint256,uint256)"),
    swap: ethers.id("Swap(address,address,int256,int256,uint160,uint128,int24)"),
};

const Q128 = 2n ** 128n;
const U256 = 2n ** 256n;
const wrapU256 = (x: bigint) => ((x % U256) + U256) % U256;

type UniV3Position = {
    token0: string;
    token1: string;
    fee: bigint;
    tickLower: number;
    tickUpper: number;
    liquidity: bigint;
    last: [bigint, bigint];
    owed: [bigint, bigint];
};

async function getOwnedTokenIds(api: ChainApi, nfpm: string, owners: string[]): Promise<string[]> {
    const counts = await api.multiCall({ abi: UNI_V3_ABI.balanceOf, target: nfpm, calls: owners });
    const calls: { params: [string, number] }[] = [];
    owners.forEach((owner, i) => {
        for (let idx = 0; idx < Number(counts[i]); idx++) calls.push({ params: [owner, idx] });
    });
    if (!calls.length) return [];
    return (await api.multiCall({ abi: UNI_V3_ABI.tokenOfOwnerByIndex, target: nfpm, calls })).map(String);
}

async function readUniV3Positions(api: ChainApi, nfpm: string, ids: string[]): Promise<Record<string, UniV3Position>> {
    if (!ids.length) return {};
    const raw = await api.multiCall({ abi: UNI_V3_ABI.positions, target: nfpm, calls: ids });
    const out: Record<string, UniV3Position> = {};
    ids.forEach((id, i) => {
        const p = raw[i];
        out[id] = {
            token0: p.token0,
            token1: p.token1,
            fee: BigInt(p.fee),
            tickLower: Number(p.tickLower),
            tickUpper: Number(p.tickUpper),
            liquidity: BigInt(p.liquidity),
            last: [BigInt(p.feeGrowthInside0LastX128), BigInt(p.feeGrowthInside1LastX128)],
            owed: [BigInt(p.tokensOwed0), BigInt(p.tokensOwed1)],
        };
    });
    return out;
}

async function owedAt(api: ChainApi, positions: Record<string, UniV3Position>, poolOf: Record<string, string>) {
    const result: Record<string, [bigint, bigint]> = {};
    const activeIds: string[] = [];
    for (const [id, p] of Object.entries(positions)) {
        if (p.liquidity === 0n) result[id] = [p.owed[0], p.owed[1]];
        else activeIds.push(id);
    }
    if (!activeIds.length) return result;

    const uniquePools = [...new Set(activeIds.map(id => poolOf[id]))];
    const [slot0s, global0, global1, lowers, uppers] = await Promise.all([
        api.multiCall({ abi: UNI_V3_ABI.slot0, calls: uniquePools }),
        api.multiCall({ abi: UNI_V3_ABI.feeGrowthGlobal0X128, calls: uniquePools }),
        api.multiCall({ abi: UNI_V3_ABI.feeGrowthGlobal1X128, calls: uniquePools }),
        api.multiCall({ abi: UNI_V3_ABI.ticks, calls: activeIds.map(id => ({ target: poolOf[id], params: [positions[id].tickLower] })) }),
        api.multiCall({ abi: UNI_V3_ABI.ticks, calls: activeIds.map(id => ({ target: poolOf[id], params: [positions[id].tickUpper] })) }),
    ]);
    const state: Record<string, { tick: number; global: [bigint, bigint] }> = {};
    uniquePools.forEach((pool, k) => {
        state[pool] = { tick: Number(slot0s[k].tick), global: [BigInt(global0[k]), BigInt(global1[k])] };
    });

    activeIds.forEach((id, j) => {
        const p = positions[id];
        const { tick, global } = state[poolOf[id]];
        const outsideLower = [BigInt(lowers[j].feeGrowthOutside0X128), BigInt(lowers[j].feeGrowthOutside1X128)];
        const outsideUpper = [BigInt(uppers[j].feeGrowthOutside0X128), BigInt(uppers[j].feeGrowthOutside1X128)];
        result[id] = [0, 1].map(k => {
            const below = tick >= p.tickLower ? outsideLower[k] : wrapU256(global[k] - outsideLower[k]);
            const above = tick < p.tickUpper ? outsideUpper[k] : wrapU256(global[k] - outsideUpper[k]);
            const inside = wrapU256(global[k] - below - above);
            return p.owed[k] + (p.liquidity * wrapU256(inside - p.last[k])) / Q128;
        }) as [bigint, bigint];
    });
    return result;
}

// Uniswap V3 LP fees accrued by Grove's Ethereum ALM and PAU proxies:
// (collectable at end - collectable at start) + Collect - DecreaseLiquidity,
// minus Grove's LP share of swap fees paid by swaps routed to Grove's own proxies (self-paid fees are not yield).
async function addUniswapV3Yields(options: FetchOptions, dailyFees: Balances) {
    const { uniswapV3 } = chainConfig[CHAIN.ETHEREUM];
    if (options.dateString < uniswapV3.start) return;

    const [idsBefore, idsAfter] = await Promise.all([
        getOwnedTokenIds(options.fromApi, uniswapV3.nfpm, uniswapV3.owners),
        getOwnedTokenIds(options.toApi, uniswapV3.nfpm, uniswapV3.owners),
    ]);
    const ids = [...new Set([...idsBefore, ...idsAfter])];
    if (!ids.length) return;

    const [posBefore, posAfter, factory] = await Promise.all([
        readUniV3Positions(options.fromApi, uniswapV3.nfpm, idsBefore),
        readUniV3Positions(options.toApi, uniswapV3.nfpm, idsAfter),
        options.toApi.call({ abi: UNI_V3_ABI.factory, target: uniswapV3.nfpm }),
    ]);
    const pools = await options.toApi.multiCall({
        abi: UNI_V3_ABI.getPool,
        target: factory,
        calls: ids.map(id => {
            const p = posAfter[id] ?? posBefore[id];
            return { params: [p.token0, p.token1, String(p.fee)] };
        }),
    });
    const poolOf: Record<string, string> = {};
    const poolMeta: Record<string, { token0: string; token1: string; fee: bigint }> = {};
    ids.forEach((id, i) => {
        const pool = String(pools[i]).toLowerCase();
        const p = posAfter[id] ?? posBefore[id];
        poolOf[id] = pool;
        poolMeta[pool] = { token0: p.token0, token1: p.token1, fee: p.fee };
    });

    const idTopics = ids.map(id => ethers.zeroPadValue(ethers.toBeHex(BigInt(id)), 32));
    const activePools = [...new Set(ids.filter(id => (posBefore[id]?.liquidity ?? 0n) > 0n || (posAfter[id]?.liquidity ?? 0n) > 0n).map(id => poolOf[id]))];
    const ownerSet = new Set(uniswapV3.owners.map(owner => owner.toLowerCase()));
    const ownerTopics = uniswapV3.owners.map(owner => ethers.zeroPadValue(owner, 32));

    const [owedBefore, owedAfter, collects, decreases, selfSwaps] = await Promise.all([
        owedAt(options.fromApi, posBefore, poolOf),
        owedAt(options.toApi, posAfter, poolOf),
        options.getLogs({ target: uniswapV3.nfpm, eventAbi: UNI_V3_ABI.collect, topics: [UNI_V3_TOPICS.collect, idTopics] as any }),
        options.getLogs({ target: uniswapV3.nfpm, eventAbi: UNI_V3_ABI.decreaseLiquidity, topics: [UNI_V3_TOPICS.decreaseLiquidity, idTopics] as any, entireLog: true, parseLog: true }),
        activePools.length
            ? options.getLogs({ targets: activePools, eventAbi: UNI_V3_ABI.swap, topics: [UNI_V3_TOPICS.swap, null as any, ownerTopics] as any, entireLog: true, parseLog: true })
            : Promise.resolve([]),
    ]);

    const earnedByPool: Record<string, [bigint, bigint]> = {};
    const addPool = (pool: string, d0: bigint, d1: bigint) => {
        if (!earnedByPool[pool]) earnedByPool[pool] = [0n, 0n];
        earnedByPool[pool][0] += d0;
        earnedByPool[pool][1] += d1;
    };
    for (const id of ids) {
        const b = owedBefore[id] ?? [0n, 0n];
        const a = owedAfter[id] ?? [0n, 0n];
        addPool(poolOf[id], a[0] - b[0], a[1] - b[1]);
    }
    for (const l of collects) {
        const pool = poolOf[String(l.tokenId)];
        if (pool) addPool(pool, BigInt(l.amount0), BigInt(l.amount1));
    }
    for (const l of decreases) {
        const pool = poolOf[String(l.args.tokenId)];
        if (pool) addPool(pool, -BigInt(l.args.amount0), -BigInt(l.args.amount1));
    }

    const groveSwaps = selfSwaps.filter((l: any) => ownerSet.has(String(l.args.recipient).toLowerCase()));
    if (groveSwaps.length) {
        const swapPools = [...new Set(groveSwaps.map((l: any) => String(l.address).toLowerCase()))];
        const [increases, swapSlot0s] = await Promise.all([
            options.getLogs({ target: uniswapV3.nfpm, eventAbi: UNI_V3_ABI.increaseLiquidity, topics: [UNI_V3_TOPICS.increaseLiquidity, idTopics] as any, entireLog: true, parseLog: true }),
            options.toApi.multiCall({ abi: UNI_V3_ABI.slot0, calls: swapPools }),
        ]);
        const feeProtocolByPool: Record<string, number> = {};
        swapPools.forEach((pool, i) => { feeProtocolByPool[pool] = Number(swapSlot0s[i].feeProtocol); });

        const posKey = (l: any) => [Number(l.blockNumber), Number(l.logIndex ?? l.index ?? 0)] as const;
        const cmp = (a: readonly [number, number], b: readonly [number, number]) => a[0] - b[0] || a[1] - b[1];
        const liqChanges = [
            ...increases.map((l: any) => ({ key: posKey(l), id: String(l.args.tokenId), delta: BigInt(l.args.liquidity) })),
            ...decreases.map((l: any) => ({ key: posKey(l), id: String(l.args.tokenId), delta: -BigInt(l.args.liquidity) })),
        ].sort((a, b) => cmp(a.key, b.key));
        const sortedSwaps = [...groveSwaps].sort((a: any, b: any) => cmp(posKey(a), posKey(b)));

        const curLiq: Record<string, bigint> = {};
        for (const id of ids) curLiq[id] = posBefore[id]?.liquidity ?? 0n;
        let liqIdx = 0;

        for (const swap of sortedSwaps) {
            const swapKey = posKey(swap);
            while (liqIdx < liqChanges.length && cmp(liqChanges[liqIdx].key, swapKey) < 0) {
                curLiq[liqChanges[liqIdx].id] = (curLiq[liqChanges[liqIdx].id] ?? 0n) + liqChanges[liqIdx].delta;
                liqIdx++;
            }
            const pool = String(swap.address).toLowerCase();
            const tick = Number(swap.args.tick);
            const swapLiq = BigInt(swap.args.liquidity);
            if (swapLiq === 0n) continue;
            let inRangeLiq = 0n;
            for (const id of ids) {
                if (poolOf[id] !== pool) continue;
                const p = posAfter[id] ?? posBefore[id];
                if (p.tickLower <= tick && tick < p.tickUpper) inRangeLiq += curLiq[id];
            }
            if (inRangeLiq <= 0n) continue;
            const a0 = BigInt(swap.args.amount0);
            const a1 = BigInt(swap.args.amount1);
            const k = a0 > 0n ? 0 : 1;
            const amountIn = k === 0 ? a0 : a1;
            if (amountIn <= 0n) continue;
            const fpByte = feeProtocolByPool[pool];
            const fp = k === 0 ? (fpByte & 0x0f) : (fpByte >> 4);
            const totalFee = (amountIn * poolMeta[pool].fee) / 1_000_000n;
            const lpFee = fp > 0 ? totalFee - totalFee / BigInt(fp) : totalFee;
            const share = inRangeLiq < swapLiq ? inRangeLiq : swapLiq;
            earnedByPool[pool][k] -= (lpFee * share) / swapLiq;
        }
    }

    for (const [pool, [amt0, amt1]] of Object.entries(earnedByPool)) {
        const { token0, token1 } = poolMeta[pool];
        if (amt0 !== 0n) dailyFees.add(token0, amt0, 'Assets Yields - Uniswap V3');
        if (amt1 !== 0n) dailyFees.add(token1, amt1, 'Assets Yields - Uniswap V3');
    }
}

async function fetch(options: FetchOptions) {

    const dailyFees = options.createBalances();

    if (chainConfig[options.chain].centrifugeVaults) {
        await addCentrifugeYields(options, dailyFees);
    }

    if (chainConfig[options.chain].aaveHorizonVaults) {
        await addAaveHorizonYields(options, dailyFees);
    }

    if (chainConfig[options.chain].securitizeVaults) {
        await addSecuritizeYields(options, dailyFees);
    }

    if (chainConfig[options.chain].morphoVaults) {
        await addMorphoYields(options, dailyFees);
    }

    if (options.chain === CHAIN.ETHEREUM) {
        await addUniswapV3Yields(options, dailyFees);
    }

    if (options.chain === CHAIN.ROBINHOOD) {
        await addUsdgRewards(options, dailyFees);
    }


    return {
        dailyFees,
        dailyRevenue: 0,
        dailySupplySideRevenue: dailyFees,
    }
}

const methodology = {
    Fees: "Includes all the yields earned by allocating assets into various defi protocols (including third-party swap fees accrued on Uniswap V3 LP positions held by Grove's Ethereum ALM and PAU proxies), and the rewards accrued on USDG held directly by Grove's ALM proxy on Robinhood Chain",
    Revenue: "No revenue",
    SupplySideRevenue: "All the yields go to investors"
}

const breakdownMethodology = {
    Fees: {
        'Assets Yields - Centrifuge': 'Yields earned by allocating assets into centrifuge vaults',
        'Assets Yields - Aave Horizon': 'Yields earned by allocating assets into aave horizon vaults',
        'Assets Yields - Securitize': 'Yields earned by allocating assets into securitize vaults',
        'Assets Yields - Morpho': 'Yields earned by allocating assets into morpho vaults',
        'Assets Yields - Uniswap V3': "Third-party swap fees accrued by Uniswap V3 LP positions held by Grove's Ethereum ALM and PAU proxies, net of Uniswap's protocol fee and excluding fees paid by swaps routed to Grove's own proxies",
        'Assets Yields - USDG Rewards': "Rewards accrued on USDG held directly by Grove's ALM proxy on Robinhood Chain",
    },
    SupplySideRevenue: {
        'Assets Yields - Centrifuge': 'Yields earned by allocating assets into centrifuge vaults',
        'Assets Yields - Aave Horizon': 'Yields earned by allocating assets into aave horizon vaults',
        'Assets Yields - Securitize': 'Yields earned by allocating assets into securitize vaults',
        'Assets Yields - Morpho': 'Yields earned by allocating assets into morpho vaults',
        'Assets Yields - Uniswap V3': "Third-party swap fees accrued by Uniswap V3 LP positions held by Grove's Ethereum ALM and PAU proxies, net of Uniswap's protocol fee and excluding fees paid by swaps routed to Grove's own proxies",
        'Assets Yields - USDG Rewards': "Rewards accrued on USDG held directly by Grove's ALM proxy on Robinhood Chain",
    }
}

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    fetch,
    adapter: chainConfig,
    methodology,
    breakdownMethodology,
    allowNegativeValue: true,
    doublecounted: true,
}

export default adapter;