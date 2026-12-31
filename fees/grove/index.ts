import { FetchGetLogsOptions, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { Balances, ChainApi } from "@defillama/sdk";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { addTokensReceived } from "../../helpers/token";
import { DAY } from "../../utils/date";
import fetchURL from "../../utils/fetchURL";
import { encodeBytes32String } from "ethers";

const YEAR = 365 * DAY;
const RLUSD = "0x8292Bb45bf1Ee4d140127049757C2E0fF06317eD";
const JTRSY = { token: "0x8c213ee79581ff4984583c6a801e5263418c4b86", vault: "0xfe6920eb6c421f1179ca8c8d4170530cdbdfd77a" };
const BUIDL_I = "0x6a9DA2D710BB9B700acde7Cb81F10F1fF8C89041";
const AAVE_HORIZON_POOL = "0xAe05Cd22df81871bc7cC2a04BeCfb516bFe332C8";
const AAVE_CORE_POOL = "0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2";

const GALAXY_YIELD = 'Assets Yields - Galaxy';
const AAVE_REWARDS = 'Assets Yields - Aave Rewards';
const YIELD_TO_GROVE = 'Assets Yields To Grove';
const TREASURY_YIELD_TO_SKY = 'Treasury Bill Yields To Sky';
const INTEREST_TO_SKY = 'Borrow Interest To Sky';
const SETTLEMENT_TO_SKY = 'Monthly Settlement To Sky';

type Erc4626Vault = { vault: string; name: string; vaultDecimals: number; assetDecimals: number };

type ChainConfig = {
    start: string;
    address: string;
    centrifugeVaults?: { token: string; vault: string; name: string; tokenDecimals: number; assetDecimals: number; badDataDays?: string[]; yieldToSky?: boolean }[];
    aaveVaults?: { aToken: string; underlying: string; pool: string; label: string }[];
    aaveRewards?: { distributor: string; tokens: string[]; paidAs: string };
    securitizeVaults?: { token: string; priceFeed: string; feedType: string; name: string; tokenDecimals: number; yieldToSky?: boolean }[];
    morphoVaults?: Erc4626Vault[];
    mapleVaults?: Erc4626Vault[];
    galaxy?: { couponPayer: string; warehouseStart: string };
    uniswapV3?: { start: string; nfpm: string; owners: string[] };
    usdgRewards?: { token: string; payoutGroupId: number; distributor: string; transfersStart: string; maxReward: number };
};

const chainConfig: Record<string, ChainConfig> = {
    [CHAIN.ETHEREUM]: {
        start: '2025-04-01',
        address: "0x491EDFB0B8b608044e227225C715981a30F3A44E",
        centrifugeVaults: [
            {
                ...JTRSY,
                name: "JTRSY",
                tokenDecimals: 6,
                assetDecimals: 6,
                yieldToSky: true,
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
        // aTokens in Grove's address registry: https://github.com/grove-labs/grove-address-registry/blob/master/src/Ethereum.sol
        aaveVaults: [
            { aToken: "0xE3190143Eb552456F88464662f0c0C4aC67A77eB", underlying: RLUSD, pool: AAVE_HORIZON_POOL, label: 'Assets Yields - Aave Horizon' },
            { aToken: "0x68215B6533c47ff9f7125aC95adf00fE4a62f79e", underlying: ADDRESSES.ethereum.USDC, pool: AAVE_HORIZON_POOL, label: 'Assets Yields - Aave Horizon' },
            { aToken: "0xFa82580c16A31D0c1bC632A36F82e83EfEF3Eec0", underlying: RLUSD, pool: AAVE_CORE_POOL, label: 'Assets Yields - Aave Core' },
        ],
        // Merkl pays the RLUSD incentives in aTokens or their 1:1 wrappers, e.g. 0x8a81d6dda6b7aca33469aa5f4f6bb008ffb79ca7924ab609e88c2a767825704a
        aaveRewards: {
            distributor: "0x3Ef3D8bA38EBe18DB133cEc108f4D14CE00Dd9Ae",
            tokens: [
                "0xE3190143Eb552456F88464662f0c0C4aC67A77eB",
                "0x72eeed8043dcce2fe7cdac950d928f80f472ab80",
                "0x503d751b13a71d8e69db021df110bfa7ae1da889",
            ],
            paidAs: RLUSD,
        },
        securitizeVaults: [
            {
                token: BUIDL_I,
                priceFeed: "0xd6156F8177aA1a6E0c5278CE437A9BDB32F203ef",
                feedType: "dailyYieldPercentage",
                name: "BUIDL-I",
                tokenDecimals: 6,
                yieldToSky: true,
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
        mapleVaults: [
            {
                vault: "0x80ac24aA929eaF5013f6436cdA2a7ba190f5Cc0b",
                name: "syrupUSDC",
                vaultDecimals: 6,
                assetDecimals: 6,
            },
        ],
        galaxy: {
            // pays the monthly GACLO1 coupon in USDC, e.g. 0x427d05fd20ba4af36cae2bab44d3c0ad6203dd07295740c18fb891a6dc268f91
            couponPayer: "0xac3d86f9840a8be07de5f67d6427983b7009df1b",
            // first full day after the first warehouse loan: 0x8181996e100fba29940b9b9f4d14d213b50a107a78ccde05c3fd0be2d87f0f9d
            warehouseStart: '2026-07-22',
        },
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
            // pays the rewards as plain transfers, e.g. 0x63f4dd5c0614a730121a746b3e69028d6df5c2f1fe3f4e802af7ee9c0e67e29c
            distributor: "0x264bd8291fae1d75db2c5f573b07faa6715997b5",
            transfersStart: '2026-12-17',
            // the distributor also sends principal (5M USDG in 0x8ddcc4fa47d4e151fda4237a75c4695c9ebee51b169055a0704b08e9a4729ebb); rewards are ~1.5k a day
            maxReward: 100_000e6,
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

async function addCentrifugeYields(options: FetchOptions, dailyFees: Balances, treasuryYields: Balances) {
    const { address: groveWallet, centrifugeVaults = [] } = chainConfig[options.chain];
    const vaultAddresses = centrifugeVaults.map(v => v.vault);
    const tokenDecimals = centrifugeVaults.map(v => v.tokenDecimals);
    const assetDecimals = centrifugeVaults.map(v => v.assetDecimals);
    const tokenAddresses = centrifugeVaults.map(v => v.token);
    const badDataDays = centrifugeVaults.map(v => v.badDataDays);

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
        if (centrifugeVaults[i].yieldToSky) treasuryYields.addUSDValue(yieldForPeriod, TREASURY_YIELD_TO_SKY);
    }
}

async function addAaveYields(options: FetchOptions, dailyFees: Balances) {
    const { address: groveWallet, aaveVaults = [] } = chainConfig[options.chain];

    const scaledBalances = await options.api.multiCall({
        abi: "function scaledBalanceOf(address account) view returns (uint256)",
        calls: aaveVaults.map(v => ({ target: v.aToken, params: groveWallet })),
        permitFailure: true,
    })
    const [indexesBefore, indexesAfter] = await Promise.all([options.fromApi, options.toApi].map(api => api.multiCall({
        abi: "function getReserveNormalizedIncome(address asset) view returns (uint256)",
        calls: aaveVaults.map(v => ({ target: v.pool, params: v.underlying })),
        permitFailure: true,
    })))

    aaveVaults.forEach(({ underlying, label }, i) => {
        if (!scaledBalances[i] || !indexesBefore[i] || !indexesAfter[i]) return;
        const interest = BigInt(scaledBalances[i]) * (BigInt(indexesAfter[i]) - BigInt(indexesBefore[i])) / 10n ** 27n;
        dailyFees.add(underlying, interest, label);
    })
}

async function addAaveRewards(options: FetchOptions, dailyFees: Balances) {
    const { address, aaveRewards } = chainConfig[options.chain];
    if (!aaveRewards) return;
    const rewards = await addTokensReceived({
        options,
        tokens: aaveRewards.tokens,
        target: address,
        fromAddressFilter: aaveRewards.distributor,
        tokenTransform: () => aaveRewards.paidAs,
    });
    dailyFees.addBalances(rewards, AAVE_REWARDS);
}

// The warehouse loans are off-chain: Grove's API gives principal and accrued interest at the start of each day
async function getWarehouseInterest(options: FetchOptions) {
    const { data } = await fetchURL('https://api.grove.finance/v1/holdings/asset/history?assetSymbol=GLXYWH&days=3650');
    const rows = data.filter((row: any) => row.date.slice(0, 10) <= options.dateString);
    const lastDay = Date.parse(rows[rows.length - 1]?.date) / 1000;
    if (!(options.startOfDay - lastDay <= 2 * DAY)) throw new Error(`No Galaxy warehouse data for ${options.dateString}`);

    // accrued interest drops when Galaxy pays it out, so the daily rate is the last day it grew
    const accrued = rows.map((row: any) => row.valueUsd - Number(row.amount) / 1e6);
    const dailyInterest = accrued.map((value: number, i: number) => i ? value - accrued[i - 1] : 0).filter((growth: number) => growth > 0).pop() ?? 0;
    return dailyInterest * (options.endTimestamp - options.startTimestamp) / DAY;
}

async function addGalaxyYields(options: FetchOptions, dailyFees: Balances) {
    const { address, galaxy } = chainConfig[options.chain];
    if (!galaxy) return;
    const coupons = await addTokensReceived({
        options,
        token: ADDRESSES.ethereum.USDC,
        target: address,
        fromAddressFilter: galaxy.couponPayer,
    });
    dailyFees.addBalances(coupons, GALAXY_YIELD);
    if (options.dateString >= galaxy.warehouseStart) dailyFees.addUSDValue(await getWarehouseInterest(options), GALAXY_YIELD);
}

async function addSecuritizeYields(options: FetchOptions, dailyFees: Balances, treasuryYields: Balances) {
    const { address: groveWallet, securitizeVaults = [] } = chainConfig[options.chain];
    const securitizeTokens = securitizeVaults.map(v => v.token);
    const priceFeeds = securitizeVaults.map(v => v.priceFeed);
    const feedTypes = securitizeVaults.map(v => v.feedType);
    const tokenDecimals = securitizeVaults.map(v => v.tokenDecimals);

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
        if (securitizeVaults[i].yieldToSky) treasuryYields.addUSDValue(yieldForPeriod, TREASURY_YIELD_TO_SKY);
    }
}

async function addErc4626Yields(options: FetchOptions, dailyFees: Balances, vaults: Erc4626Vault[], label: string) {
    const { address: groveWallet } = chainConfig[options.chain];
    const vaultAddresses = vaults.map(v => v.vault);
    const vaultDecimals = vaults.map(v => v.vaultDecimals);
    const assetDecimals = vaults.map(v => v.assetDecimals);

    const tokenBalances = await options.api.multiCall({
        abi: "function balanceOf(address account) view returns (uint256)",
        calls: vaultAddresses.map(token => ({ target: token, params: groveWallet })),
        permitFailure: true,
    })

    const convertToAssetsBefore = await options.fromApi.multiCall({
        abi: "function convertToAssets(uint256) view returns (uint256)",
        calls: vaultAddresses.map((token, index) => ({ target: token, params: String(10 ** vaultDecimals[index]) })),
        permitFailure: true,
    })

    const convertToAssetsAfter = await options.toApi.multiCall({
        abi: "function convertToAssets(uint256) view returns (uint256)",
        calls: vaultAddresses.map((token, index) => ({ target: token, params: String(10 ** vaultDecimals[index]) })),
        permitFailure: true,
    })

    for (let i = 0; i < vaultAddresses.length; i++) {
        if (!tokenBalances[i] || !convertToAssetsBefore[i] || !convertToAssetsAfter[i]) {
            continue;
        }
        const tokenBalance = tokenBalances[i] / (10 ** vaultDecimals[i]);
        const convertToAssetsBeforeValue = convertToAssetsBefore[i] / (10 ** assetDecimals[i]);
        const convertToAssetsAfterValue = convertToAssetsAfter[i] / (10 ** assetDecimals[i]);
        const yieldForPeriod = (convertToAssetsAfterValue - convertToAssetsBeforeValue) * tokenBalance;

        dailyFees.addUSDValue(yieldForPeriod, label);
    }

}

// Before transfersStart, USDG credits rewards at 00:00 UTC: accrued = change in unclaimed + claimed, read half an hour
// either side of midnight in the first hourly run of the day (it starts at 23:59:59 or 00:00:00).
async function addUsdgRewards(options: FetchOptions, dailyFees: Balances) {
    const { address, usdgRewards } = chainConfig[options.chain];
    if (!usdgRewards) return;
    if (options.dateString >= usdgRewards.transfersStart) {
        const rewards = await addTokensReceived({
            options,
            token: usdgRewards.token,
            target: address,
            fromAddressFilter: usdgRewards.distributor,
            logFilter: ({ value }) => Number(value) < usdgRewards.maxReward,
        });
        dailyFees.addBalances(rewards, 'Assets Yields - USDG Rewards');
        return;
    }
    if (Math.abs(options.fromTimestamp - options.startOfDay) > 60) return;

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
    decreaseLiquidity: "event DecreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
    swap: "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
};

const Q128 = 2n ** 128n;
const U256 = 2n ** 256n;
const wrapU256 = (x: bigint) => ((x % U256) + U256) % U256;
const toTopic = (value: string) => '0x' + BigInt(value).toString(16).padStart(64, '0');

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

// Uniswap V3 LP fees earned by Grove's Ethereum ALM and PAU proxies: (uncollected at end - uncollected at start) + Collect - DecreaseLiquidity.
// Grove holds ~all of the pool's liquidity, so swaps sent to its own proxies pay their LP fee back to Grove: that fee is taken out.
async function addUniswapV3Yields(options: FetchOptions, dailyFees: Balances) {
    const { uniswapV3 } = chainConfig[options.chain];
    if (!uniswapV3 || options.dateString < uniswapV3.start) return;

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

    const idTopics = ids.map(toTopic);
    const ownerTopics = uniswapV3.owners.map(toTopic);
    const activePools = [...new Set(ids.filter(id => (posBefore[id]?.liquidity ?? 0n) > 0n || (posAfter[id]?.liquidity ?? 0n) > 0n).map(id => poolOf[id]))];

    const [owedBefore, owedAfter, collects, decreases, selfSwaps] = await Promise.all([
        owedAt(options.fromApi, posBefore, poolOf),
        owedAt(options.toApi, posAfter, poolOf),
        options.getLogs({ target: uniswapV3.nfpm, eventAbi: UNI_V3_ABI.collect, extraTopics: [idTopics] } as FetchGetLogsOptions),
        options.getLogs({ target: uniswapV3.nfpm, eventAbi: UNI_V3_ABI.decreaseLiquidity, extraTopics: [idTopics] } as FetchGetLogsOptions),
        activePools.length
            ? options.getLogs({ targets: activePools, eventAbi: UNI_V3_ABI.swap, extraTopics: [null, ownerTopics], entireLog: true, parseLog: true } as FetchGetLogsOptions)
            : [],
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
        const pool = poolOf[String(l.tokenId)];
        if (pool) addPool(pool, -BigInt(l.amount0), -BigInt(l.amount1));
    }

    if (selfSwaps.length) {
        const swapPools = [...new Set(selfSwaps.map((l: any) => String(l.address).toLowerCase()))];
        const slot0s = await options.toApi.multiCall({ abi: UNI_V3_ABI.slot0, calls: swapPools });
        const feeProtocolByPool: Record<string, number> = {};
        swapPools.forEach((pool, i) => { feeProtocolByPool[pool] = Number(slot0s[i].feeProtocol); });

        for (const swap of selfSwaps) {
            const pool = String(swap.address).toLowerCase();
            const amount0 = BigInt(swap.args.amount0);
            const k = amount0 > 0n ? 0 : 1;
            const amountIn = k === 0 ? amount0 : BigInt(swap.args.amount1);
            const feeProtocol = k === 0 ? feeProtocolByPool[pool] % 16 : feeProtocolByPool[pool] >> 4;
            const swapFee = (amountIn * poolMeta[pool].fee) / 1_000_000n;
            const lpFee = feeProtocol ? swapFee - swapFee / BigInt(feeProtocol) : swapFee;
            earnedByPool[pool][k] -= lpFee;
        }
    }

    for (const [pool, [amt0, amt1]] of Object.entries(earnedByPool)) {
        const { token0, token1 } = poolMeta[pool];
        if (amt0 !== 0n) dailyFees.add(token0, amt0, 'Assets Yields - Uniswap V3');
        if (amt1 !== 0n) dailyFees.add(token1, amt1, 'Assets Yields - Uniswap V3');
    }
}

// What Grove owed Sky for the months before its terms matched the formula in getInterestToSky:
// dueToSkyUsd of https://api.grove.finance/v1/financials/settlements
const SETTLED_DUE_TO_SKY: Record<string, number> = {
    '2025-07': 161067.8,
    '2025-08': 4915441.28,
    '2025-09': 6497046.74,
    '2025-10': 4220286.18,
    '2025-11': 6996154,
    '2025-12': 7315668,
    '2026-01': 6258785.07,
    '2026-02': 7004013.8,
    '2026-03': 5833104.68,
    '2026-04': 10480198.76,
    '2026-05': 8711316.21,
    '2026-06': 7922611.77,
    '2026-07': 8003550.34,
};
// Sky charges Grove its savings rate + 0.2% since 2026-07-23: currentBaseRate of https://api.grove.finance/v1/financials/overview
const SKY_SPREAD = 0.002;
const MCD_VAT = "0x35D1b3F3D7966A1DFe207aa4514C12a259A0492B";

// Grove pays Sky's base rate on its debt, except the part held in treasury bills: Sky takes their whole yield instead
async function getInterestToSky(options: FetchOptions) {
    const { address } = chainConfig[CHAIN.ETHEREUM];
    const [ilk, savingsRate, jtrsyShares, jtrsyPrice, buidl] = await Promise.all([
        options.toApi.call({ target: MCD_VAT, abi: "function ilks(bytes32) view returns (uint256 Art, uint256 rate, uint256 spot, uint256 line, uint256 dust)", params: encodeBytes32String('ALLOCATOR-BLOOM-A') }),
        options.toApi.call({ target: ADDRESSES.ethereum.sUSDS, abi: "uint256:ssr" }),
        options.toApi.call({ target: JTRSY.token, abi: "erc20:balanceOf", params: address }),
        options.toApi.call({ target: JTRSY.vault, abi: "uint256:pricePerShare" }),
        options.toApi.call({ target: BUIDL_I, abi: "erc20:balanceOf", params: address }),
    ]);
    const debt = Number(ilk.Art) * Number(ilk.rate) / 1e45;
    const treasuryBills = Number(jtrsyShares) * Number(jtrsyPrice) / 1e12 + Number(buidl) / 1e6;
    const baseRate = (Number(savingsRate) / 1e27) ** YEAR - 1 + SKY_SPREAD;
    return (debt - treasuryBills) * Math.log1p(baseRate) * (options.endTimestamp - options.startTimestamp) / YEAR;
}

// All of Grove's debt to Sky is on Ethereum, so its cost is booked there
async function addSkyCosts(options: FetchOptions, dailySupplySideRevenue: Balances, treasuryYields: Balances) {
    if (options.chain !== CHAIN.ETHEREUM) return;
    const month = options.dateString.slice(0, 7);
    const settled = SETTLED_DUE_TO_SKY[month];
    if (settled) {
        const daysInMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
        dailySupplySideRevenue.addUSDValue(settled * (options.endTimestamp - options.startTimestamp) / (daysInMonth * DAY), SETTLEMENT_TO_SKY);
        return;
    }
    dailySupplySideRevenue.addBalances(treasuryYields);
    dailySupplySideRevenue.addUSDValue(await getInterestToSky(options), INTEREST_TO_SKY);
}

async function fetch(options: FetchOptions) {
    const { morphoVaults, mapleVaults } = chainConfig[options.chain];
    const dailyFees = options.createBalances();
    const treasuryYields = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();
    const dailyRevenue = options.createBalances();

    if (chainConfig[options.chain].centrifugeVaults) {
        await addCentrifugeYields(options, dailyFees, treasuryYields);
    }

    if (chainConfig[options.chain].aaveVaults) {
        await addAaveYields(options, dailyFees);
    }

    if (chainConfig[options.chain].aaveRewards) {
        await addAaveRewards(options, dailyFees);
    }

    if (chainConfig[options.chain].securitizeVaults) {
        await addSecuritizeYields(options, dailyFees, treasuryYields);
    }

    if (morphoVaults) {
        await addErc4626Yields(options, dailyFees, morphoVaults, 'Assets Yields - Morpho');
    }

    if (mapleVaults) {
        await addErc4626Yields(options, dailyFees, mapleVaults, 'Assets Yields - Maple');
    }

    if (chainConfig[options.chain].galaxy) {
        await addGalaxyYields(options, dailyFees);
    }

    if (chainConfig[options.chain].uniswapV3) {
        await addUniswapV3Yields(options, dailyFees);
    }

    if (chainConfig[options.chain].usdgRewards) {
        await addUsdgRewards(options, dailyFees);
    }

    await addSkyCosts(options, dailySupplySideRevenue, treasuryYields);
    dailyRevenue.addBalances(dailyFees, YIELD_TO_GROVE);
    dailyRevenue.subtract(dailySupplySideRevenue, YIELD_TO_GROVE);

    return {
        dailyFees,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue,
        dailySupplySideRevenue,
    }
}

const methodology = {
    Fees: "Yields earned on the assets Grove allocates to: tokenized funds, lending markets and vaults (including incentive rewards), loans to Galaxy, third-party swap fees on Uniswap V3 positions, and rewards on USDG held on Robinhood Chain.",
    Revenue: "Yields minus what Grove owes Sky for the USDS it borrows. Excludes operating expenses, the distribution rewards Sky pays Grove, and one-off partner payments.",
    ProtocolRevenue: "Yields minus what Grove owes Sky for the USDS it borrows, all kept by Grove.",
    SupplySideRevenue: "What Grove owes Sky for the USDS it borrows: interest at Sky's base rate, and the full yield of treasury bill funds (BUIDL-I and JTRSY). Up to July 2026 it is the published monthly settlement, spread evenly over the month.",
}

const breakdownMethodology = {
    Fees: {
        'Assets Yields - Centrifuge': 'Yields earned by allocating assets into centrifuge vaults',
        'Assets Yields - Aave Horizon': 'Yields earned by allocating assets into aave horizon vaults',
        'Assets Yields - Aave Core': 'Yields earned by allocating RLUSD into the main Aave V3 market',
        [AAVE_REWARDS]: 'RLUSD incentive rewards for the Aave deposits, counted on the day they are claimed',
        'Assets Yields - Securitize': 'Yields earned by allocating assets into securitize vaults',
        'Assets Yields - Morpho': 'Yields earned by allocating assets into morpho vaults',
        'Assets Yields - Maple': 'Yields earned by allocating assets into syrupUSDC',
        [GALAXY_YIELD]: 'Interest accrued on the warehouse loans to Galaxy, and monthly coupons of the Galaxy Arch CLO counted on the day they are paid',
        'Assets Yields - Uniswap V3': "Third-party swap fees accrued by Uniswap V3 LP positions held by Grove's Ethereum ALM and PAU proxies, net of Uniswap's protocol fee and excluding fees paid by swaps routed to Grove's own proxies",
        'Assets Yields - USDG Rewards': "Rewards accrued on USDG held directly by Grove's ALM proxy on Robinhood Chain",
    },
    Revenue: {
        [YIELD_TO_GROVE]: 'All yields minus what Grove owes Sky',
    },
    ProtocolRevenue: {
        [YIELD_TO_GROVE]: 'All yields minus what Grove owes Sky, kept by Grove',
    },
    SupplySideRevenue: {
        [INTEREST_TO_SKY]: "Sky's base rate (savings rate + 0.2%) on Grove's debt, excluding the part held in treasury bill funds",
        [TREASURY_YIELD_TO_SKY]: 'Yield of BUIDL-I and JTRSY, which goes to Sky in full',
        [SETTLEMENT_TO_SKY]: 'Everything Grove owed Sky for each month up to July 2026, from its published settlements',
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
