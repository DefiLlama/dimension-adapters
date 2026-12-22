import * as sdk from "@defillama/sdk";
import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { nearView } from "../../helpers/near";
import { getTokenSupply as getSolanaTokenSupply } from "../../helpers/solana";

// KAIO Instrument Registry on Ethereum; audited NAV per share is stored under this key.
// https://docs.kaio.xyz/guide-to-using-kaio/smart-contracts/registries/instrument-registry
const NAV_REGISTRY = "0xF038aca83759589Ef59eFdF10ac63b323137C1D1";
const AUDITED_NAV_PER_SHARE = "0x74e3ef52e302554b3ee08d165247f757c92468d2e258e02549f2b438d2032605";
const NAV_ABI = "function getUint(bytes32 _id, bytes32 _key) view returns (uint256)";
const YEAR_IN_SECONDS = 365 * 24 * 60 * 60;
const NAV_DECIMALS = 6;

// Ethereum fund tokens and instrument IDs from DefiLlama/rwa-registry/registry/assets/kaio/*.json and
// DefiLlama/defillama-server/coins/src/adapters/rwa/kaio.ts. The annual management fee rates are
// published on RWA.xyz.
const FUNDS = {
    CASHx: {
        address: "0x42975aae7a124257e7fda7f5e8382f51449b784a",
        instrumentId: "0x3636313431343936306633613839373337393633303932640000000000000000",
        feeRate: 0.0015, // https://app.rwa.xyz/assets/CASHx
    },
    MACROx: {
        address: "0x98a833de3ead762adc5518ec280b648bba04b642",
        instrumentId: "0x3636313431343633306633613839373337393633303932630000000000000000",
        feeRate: 0.005, // https://app.rwa.xyz/assets/MACROx
    },
    SCOPEx: {
        address: "0x8e3035610d61e6cd5f783b9abb39006527f621c3",
        instrumentId: "0x3636633433643637363564313665353638356639333338340000000000000000",
        feeRate: 0.005, // https://app.rwa.xyz/assets/SCOPEx
    },
    VOLTx: {
        address: "0xd5feb0b03b1c06045c0e0bd28470345e880c4213",
        instrumentId: "0x3637313739666237366165623037313161373136386634300000000000000000",
        feeRate: 0.0105, // https://app.rwa.xyz/assets/VOLTx
    },
    "MCAS-TA": {
        address: "0x406e0817c800b8bd9430e244b5a086addef2304c",
        instrumentId: "0x3639623238653336316565373564303231343865323133340000000000000000",
        feeRate: 0.0055, // https://app.rwa.xyz/assets/MCAS-TA
    },
    "MCAS-TD": {
        address: "0xa5d272188311fe07cdcd3d87d9ad27d8c2d6c44c",
        instrumentId: "0x3639623138363261326330366266373233613434663031390000000000000000",
        feeRate: 0.0075, // https://app.rwa.xyz/assets/MCAS-TD
    },
} as const;

type FundSymbol = keyof typeof FUNDS;

interface ReceiptToken {
    address: string;
    fund: FundSymbol;
    decimals: number;
}

// Receipt tokens whose supply is attributed to the chain that holds them. Bridged tokens such as
// Sei, Sui, and Solana CASHx stay in the Ethereum residual, matching the previous API-backed split.
// Addresses are from DefiLlama/rwa-registry/registry/assets/kaio/*.json and the legacy IMX/Near
// receipts in DefiLlama-Adapters.
const RECEIPT_TOKENS: Partial<Record<string, ReceiptToken[]>> = {
    [CHAIN.AVAX]: [
        { address: "0xC1Cd4CCd9E74be61EDdd5C06f962657Bd5D57aF3", fund: "VOLTx", decimals: 18 },
    ],
    [CHAIN.BASE]: [
        { address: "0xcc777c52ee9Ee5A57965a8E56F06211Fad34Fb3B", fund: "MCAS-TA", decimals: 18 },
        { address: "0xcf2Ca1B21e6f5dA7A2744f89667dE4E450791C79", fund: "MCAS-TD", decimals: 18 },
    ],
    [CHAIN.SOLANA]: [
        { address: "CcFMf9DJ65joeTxLNJe6Wyd9CbkVtfjf6yiX2fXKFVre", fund: "MCAS-TA", decimals: 9 },
    ],
    [CHAIN.APTOS]: [
        { address: "0xabd58a12ca7f20dd397787bd87b674cc2f8cd7168718d5b7a71daa5d89836079", fund: "MACROx", decimals: 9 },
        { address: "0x7647a37bb1ee1f42953ca4a00f1cf347254d38a2aa31d2e37176bbb94c14cf75", fund: "SCOPEx", decimals: 9 },
    ],
    [CHAIN.NEAR]: [
        { address: "libre_instrument_1.near", fund: "CASHx", decimals: 18 },
    ],
    [CHAIN.IMMUTABLEX]: [
        { address: "0xcf2Ca1B21e6f5dA7A2744f89667dE4E450791C79", fund: "CASHx", decimals: 18 },
    ],
};

const chains = [
    CHAIN.ETHEREUM,
    CHAIN.POLYGON,
    CHAIN.AVAX,
    CHAIN.IMMUTABLEX,
    CHAIN.SUI,
    CHAIN.NEAR,
    CHAIN.APTOS,
    CHAIN.SOLANA,
    CHAIN.XDC,
    CHAIN.INJECTIVE,
    CHAIN.HEDERA,
    CHAIN.BASE,
];

interface PrefetchedData {
    navs: Record<FundSymbol, number>;
    fundSupplies: Record<FundSymbol, number>;
    receiptSupplies: Record<string, Partial<Record<FundSymbol, number>>>;
}

function toHuman(raw: string | number | bigint, decimals: number): number {
    const value = BigInt(raw);
    const scale = BigInt(10) ** BigInt(decimals);
    const whole = value / scale;
    const fraction = value % scale;
    return Number(whole) + Number(fraction) / 10 ** decimals;
}

async function getReceiptSupplies(chain: string, tokens: ReceiptToken[]): Promise<Partial<Record<FundSymbol, number>>> {
    const supplies: Partial<Record<FundSymbol, number>> = {};

    if (chain === CHAIN.SOLANA) {
        for (const token of tokens) {
            // The Solana helper returns the UI amount already divided by the mint's decimals.
            supplies[token.fund] = (supplies[token.fund] ?? 0) + await getSolanaTokenSupply(token.address);
        }
        return supplies;
    }

    if (chain === CHAIN.NEAR) {
        for (const token of tokens) {
            const raw = await nearView(token.address, "ft_total_supply", {});
            supplies[token.fund] = (supplies[token.fund] ?? 0) + toHuman(raw, token.decimals);
        }
        return supplies;
    }

    if (chain === CHAIN.APTOS) {
        for (const token of tokens) {
            const resource = await sdk.chains.aptos.getResource({
                chain: CHAIN.APTOS,
                account: token.address,
                type: "0x1::fungible_asset::ConcurrentSupply",
            });
            const raw = resource?.current?.value;
            if (raw === undefined) throw new Error(`Missing Aptos receipt supply for ${token.address}`);
            supplies[token.fund] = (supplies[token.fund] ?? 0) + toHuman(raw, token.decimals);
        }
        return supplies;
    }

    const result = await sdk.api.abi.multiCall({
        abi: "function totalSupply() view returns (uint256)",
        calls: tokens.map((token) => ({ target: token.address })),
        chain,
    });
    tokens.forEach((token, index) => {
        const entry = result.output[index];
        if (!entry?.success || entry.output === undefined || entry.output === null) {
            throw new Error(`Missing receipt supply for ${token.address} on ${chain}`);
        }
        supplies[token.fund] = (supplies[token.fund] ?? 0) + toHuman(entry.output, token.decimals);
    });
    return supplies;
}

async function prefetch(_options: FetchOptions): Promise<PrefetchedData> {
    const fundEntries = Object.entries(FUNDS) as [FundSymbol, (typeof FUNDS)[FundSymbol]][];

    const navResults = await sdk.api.abi.multiCall({
        abi: NAV_ABI,
        calls: fundEntries.map(([, fund]) => ({
            target: NAV_REGISTRY,
            params: [fund.instrumentId, AUDITED_NAV_PER_SHARE],
        })),
        chain: CHAIN.ETHEREUM,
    });
    const supplyResults = await sdk.api.abi.multiCall({
        abi: "function totalSupply() view returns (uint256)",
        calls: fundEntries.map(([, fund]) => ({ target: fund.address })),
        chain: CHAIN.ETHEREUM,
    });

    const navs = {} as Record<FundSymbol, number>;
    const fundSupplies = {} as Record<FundSymbol, number>;
    fundEntries.forEach(([symbol], index) => {
        const navEntry = navResults.output[index];
        if (!navEntry?.success || navEntry.output === undefined || navEntry.output === null) {
            throw new Error(`Missing KAIO NAV for ${symbol}`);
        }
        const nav = Number(navEntry.output) / 10 ** NAV_DECIMALS;
        if (!Number.isFinite(nav) || nav <= 0) throw new Error(`Invalid KAIO NAV for ${symbol}: ${navEntry.output}`);
        navs[symbol] = nav;

        const supplyEntry = supplyResults.output[index];
        if (!supplyEntry?.success || supplyEntry.output === undefined || supplyEntry.output === null) {
            throw new Error(`Missing KAIO supply for ${symbol}`);
        }
        fundSupplies[symbol] = toHuman(supplyEntry.output, 18);
    });

    const receiptSupplies: Record<string, Partial<Record<FundSymbol, number>>> = {};
    for (const [chain, tokens] of Object.entries(RECEIPT_TOKENS)) {
        if (!tokens?.length) continue;
        receiptSupplies[chain] = await getReceiptSupplies(chain, tokens);
    }

    return { navs, fundSupplies, receiptSupplies };
}

async function fetch(options: FetchOptions): Promise<FetchResult> {
    const { navs, fundSupplies, receiptSupplies } = options.preFetchedResults as PrefetchedData;
    const periodInYears = (options.toTimestamp - options.fromTimestamp) / YEAR_IN_SECONDS;
    const feeForSupply = (fund: FundSymbol, supply: number) =>
        supply * navs[fund] * FUNDS[fund].feeRate * periodInYears;

    let totalFee = 0;
    for (const [fund, supply] of Object.entries(fundSupplies) as [FundSymbol, number][]) {
        totalFee += feeForSupply(fund, supply);
    }

    const receiptFees: Record<string, number> = {};
    let totalReceiptFee = 0;
    for (const [chain, supplies] of Object.entries(receiptSupplies)) {
        let chainFee = 0;
        for (const [fund, supply] of Object.entries(supplies) as [FundSymbol, number][]) {
            chainFee += feeForSupply(fund, supply);
        }
        receiptFees[chain] = chainFee;
        totalReceiptFee += chainFee;
    }

    const chainFee = options.chain === CHAIN.ETHEREUM
        ? totalFee - totalReceiptFee
        : receiptFees[options.chain] ?? 0;
    if (chainFee < 0) throw new Error(`Negative KAIO fee for ${options.chain}: ${chainFee}`);

    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailyProtocolRevenue = options.createBalances();
    dailyFees.addUSDValue(chainFee, METRIC.MANAGEMENT_FEES);
    dailyRevenue.addUSDValue(chainFee, METRIC.MANAGEMENT_FEES);
    dailyProtocolRevenue.addUSDValue(chainFee, METRIC.MANAGEMENT_FEES);

    return {
        dailyFees,
        dailyRevenue,
        dailyProtocolRevenue,
    };
}

const adapter: SimpleAdapter = {
    prefetch,
    fetch,
    chains,
    methodology: {
        Fees: "Estimated daily management fees from each KAIO fund's on-chain supply and audited NAV, using the annual fund fee rates listed on RWA.xyz.",
        Revenue: "Management fees are counted as protocol revenue.",
        ProtocolRevenue: "All estimated management fee revenue is attributed to the protocol.",
    },
    breakdownMethodology: {
        Fees: {
            [METRIC.MANAGEMENT_FEES]: "Estimated daily management fees from each KAIO fund's on-chain supply and audited NAV, using the annual fund fee rates listed on RWA.xyz.",
        },
        Revenue: {
            [METRIC.MANAGEMENT_FEES]: "Management fees are counted as protocol revenue.",
        },
        ProtocolRevenue: {
            [METRIC.MANAGEMENT_FEES]: "All estimated management fee revenue is attributed to the protocol.",
        },
    },
    runAtCurrTime: true,
};

export default adapter;
