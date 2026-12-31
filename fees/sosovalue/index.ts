// https://sosovalue.gitbook.io/sosovalue-indices/resources/faq

import { FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

const chainMapping: { [key: string]: { chain: CHAIN; gasCgTokenId: string | null } } = {
    'ETH': { chain: CHAIN.ETHEREUM, gasCgTokenId: 'ethereum' },
    'SOL': { chain: CHAIN.SOLANA, gasCgTokenId: 'solana' },
    'BSC_BNB': { chain: CHAIN.BSC, gasCgTokenId: 'binancecoin' },
    'BASE_ETH': { chain: CHAIN.BASE, gasCgTokenId: 'ethereum' },
    'DOGE': { chain: CHAIN.DOGECHAIN, gasCgTokenId: 'dogecoin' },
    'BTC': { chain: CHAIN.BITCOIN, gasCgTokenId: 'bitcoin' },
    'XRP': { chain: CHAIN.RIPPLE, gasCgTokenId: 'ripple' },
    'ADA': { chain: CHAIN.CARDANO, gasCgTokenId: 'cardano' },
    'HYPEREVM_HYPE': { chain: CHAIN.HYPERLIQUID, gasCgTokenId: 'hyperliquid' },
};

// AssetToken charges fee / 10**feeDecimals of the basket for each elapsed day. collectFeeTokenset() applies
// all elapsed days only when it is called, so event-based accounting puts a multi-day accrual on the collect
// day. Read the basket and daily fee rate directly so fees accrue over each requested window.
// Contract source: https://repo.sourcify.dev/8453/0x9fBF0775f1740078e93E488C1DfEa9a2065B5d5F
const ASSET_FACTORY = '0xb04eB6b64137d1673D46731C8f84718092c50B0D';
const getBasketAbi = 'function getBasket() view returns ((string chain, string symbol, string addr, uint8 decimals, uint256 amount)[])';
const feeAbi = 'function fee() view returns (uint256)';
const feeDecimalsAbi = 'function feeDecimals() view returns (uint256)';

const fetch = async (options: FetchOptions) => {
    const dailyFees = options.createBalances();

    const assetIds = await options.api.call({ target: ASSET_FACTORY, abi: 'function getAssetIDs() view returns (uint256[])' });
    const indexTokens = await options.api.multiCall({ target: ASSET_FACTORY, abi: 'function assetTokens(uint256) view returns (address)', calls: assetIds });
    const baskets = await options.api.multiCall({ abi: getBasketAbi, calls: indexTokens });
    const fees = await options.api.multiCall({ abi: feeAbi, calls: indexTokens });
    const feeDecimals = await options.api.multiCall({ abi: feeDecimalsAbi, calls: indexTokens });
    const windowSeconds = BigInt(options.endTimestamp - options.startTimestamp);

    baskets.forEach((basket: any[], i: number) => {
        const fee = BigInt(fees[i]);
        const feeDenominator = (10n ** BigInt(feeDecimals[i])) * 86400n;
        basket.forEach((tokenData: any) => {
            const [chainStr, _symbol, addr, tokenDecimals, total] = tokenData;
            const mappedChainData = chainMapping[chainStr];
            if (!mappedChainData) {
                throw new Error(`Chain ${chainStr} not found in mapping`);
            }

            // Scale the daily fee by the requested window so hourly pulls sum to one day.
            const amount = BigInt(total) * fee * windowSeconds / feeDenominator;
            if (amount <= 0n) return;

            if (addr && addr !== '') {
                const tokenIdentifier = `${mappedChainData.chain}:${addr}`;
                dailyFees.add(tokenIdentifier, amount.toString(), 'Indexes Services Fees', { skipChain: true });
            } else if (mappedChainData.gasCgTokenId) {
                const adjustedAmount = Number(amount) / (10 ** Number(tokenDecimals));
                dailyFees.addCGToken(mappedChainData.gasCgTokenId, adjustedAmount, 'Indexes Services Fees');
            } else {
                // If there's no address and no gas token ID, we cannot process the fee.
                throw new Error(`Cannot process fee for chain ${chainStr}`);
            }
        });
    });

    return {
        dailyFees,
        dailyRevenue: dailyFees.clone(),
        dailyProtocolRevenue: dailyFees.clone(),
        dailyHoldersRevenue: 0
    };
};

export default {
    version: 2,
    pullHourly: true,
    adapter: {
        [CHAIN.BASE]: {
            fetch,
            start: '2024-12-17',
        }
    },
    methodology: {
        Fees: 'The protocol charges a daily service fee of 0.01% based on the value of the underlying assets.',
        Revenue: 'All services fees paid by users.',
        ProtocolRevenue: 'All services fees are collected by SoSoValue protocol.',
        HoldersRevenue: 'No holder revenue, only emissions as staking rewards',
    },
    breakdownMethodology: {
        Fees: {
            'Indexes Services Fees': 'The protocol charges a daily service fee of 0.01% based on the value of the underlying assets',
        },
        Revenue: {
            'Indexes Services Fees': 'The protocol charges a daily service fee of 0.01% based on the value of the underlying assets',
        },
        ProtocolRevenue: {
            'Indexes Services Fees': 'The protocol charges a daily service fee of 0.01% based on the value of the underlying assets',
        },
    },
};
