import * as sdk from "@defillama/sdk";
import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { nearView } from "../../helpers/near";
import { getTokenSupply } from "../../helpers/solana";
import { graphqlCall } from "../../helpers/sui";

// https://docs.kaio.xyz/guide-to-using-kaio/smart-contracts/registries/instrument-registry
const INSTRUMENT_REGISTRY = "0xF038aca83759589Ef59eFdF10ac63b323137C1D1";
// keccak256("AUDITED_NAV_PER_SHARE")
const AUDITED_NAV_PER_SHARE = "0x74e3ef52e302554b3ee08d165247f757c92468d2e258e02549f2b438d2032605";
const YEAR_IN_SECONDS = 365 * 24 * 60 * 60;

// feeRate: annual management fee listed on https://app.rwa.xyz/assets/<symbol>
const FUNDS = {
    CASHx: {
        token: "0x42975aae7a124257e7fda7f5e8382f51449b784a",
        instrumentId: "0x3636313431343936306633613839373337393633303932640000000000000000",
        feeRate: 0.0015,
    },
    MACROx: {
        token: "0x98a833de3ead762adc5518ec280b648bba04b642",
        instrumentId: "0x3636313431343633306633613839373337393633303932630000000000000000",
        feeRate: 0.005,
    },
    SCOPEx: {
        token: "0x8e3035610d61e6cd5f783b9abb39006527f621c3",
        instrumentId: "0x3636633433643637363564313665353638356639333338340000000000000000",
        feeRate: 0.005,
    },
    VOLTx: {
        token: "0xd5feb0b03b1c06045c0e0bd28470345e880c4213",
        instrumentId: "0x3637313739666237366165623037313161373136386634300000000000000000",
        feeRate: 0.0105,
    },
    "MCAS-TA": {
        token: "0x406e0817c800b8bd9430e244b5a086addef2304c",
        instrumentId: "0x3639623238653336316565373564303231343865323133340000000000000000",
        feeRate: 0.0055,
    },
    "MCAS-TD": {
        token: "0xa5d272188311fe07cdcd3d87d9ad27d8c2d6c44c",
        instrumentId: "0x3639623138363261326330366266373233613434663031390000000000000000",
        feeRate: 0.0075,
    },
};

type Fund = keyof typeof FUNDS;

// Receipts are backed by fund tokens escrowed on Ethereum. Receipts not listed here (Sei) stay in the Ethereum total.
const RECEIPT_TOKENS: Record<string, { fund: Fund; token: string }[]> = {
    [CHAIN.AVAX]: [{ fund: "VOLTx", token: "0xC1Cd4CCd9E74be61EDdd5C06f962657Bd5D57aF3" }],
    [CHAIN.IMMUTABLEX]: [{ fund: "CASHx", token: "0xcf2Ca1B21e6f5dA7A2744f89667dE4E450791C79" }],
    [CHAIN.BASE]: [
        { fund: "MCAS-TA", token: "0xcc777c52ee9Ee5A57965a8E56F06211Fad34Fb3B" },
        { fund: "MCAS-TD", token: "0xcf2Ca1B21e6f5dA7A2744f89667dE4E450791C79" },
    ],
    [CHAIN.SUI]: [
        { fund: "MCAS-TA", token: "0xb89be6f0e47ac4017a2a48fc6c6471aafb0fa4e2dbd0074909e180308c75e0d9::libre_receipt_token::LIBRE_RECEIPT_TOKEN" },
        { fund: "MCAS-TD", token: "0x0a5e993594a28a6efd8afdee84b8cd5f1c8037edf59fe49274c2893a58ead807::libre_receipt_token::LIBRE_RECEIPT_TOKEN" },
    ],
    [CHAIN.SOLANA]: [{ fund: "MCAS-TA", token: "CcFMf9DJ65joeTxLNJe6Wyd9CbkVtfjf6yiX2fXKFVre" }],
    [CHAIN.APTOS]: [
        { fund: "MACROx", token: "0xabd58a12ca7f20dd397787bd87b674cc2f8cd7168718d5b7a71daa5d89836079" },
        { fund: "SCOPEx", token: "0x7647a37bb1ee1f42953ca4a00f1cf347254d38a2aa31d2e37176bbb94c14cf75" },
    ],
    [CHAIN.NEAR]: [{ fund: "CASHx", token: "libre_instrument_1.near" }],
};

async function getReceiptSupply(chain: string, token: string): Promise<number> {
    switch (chain) {
        case CHAIN.SOLANA:
            return getTokenSupply(token);
        case CHAIN.NEAR:
            return (await nearView(token, "ft_total_supply")) / 1e18;
        case CHAIN.APTOS: {
            const supply = await sdk.chains.aptos.getResource({ chain, account: token, type: "0x1::fungible_asset::ConcurrentSupply" });
            return supply.current.value / 1e9;
        }
        case CHAIN.SUI: {
            const { coinMetadata } = await graphqlCall(`query ($coinType: String!) { coinMetadata(coinType: $coinType) { supply } }`, { coinType: token });
            return coinMetadata.supply / 1e9;
        }
        default:
            return (await sdk.api2.abi.call({ abi: "erc20:totalSupply", chain, target: token })) / 1e18;
    }
}

async function prefetch(_options: FetchOptions): Promise<Record<string, number>> {
    const funds = Object.keys(FUNDS) as Fund[];
    const navs = await sdk.api2.abi.multiCall({
        abi: "function getUint(bytes32 id, bytes32 key) view returns (uint256)",
        chain: CHAIN.ETHEREUM,
        target: INSTRUMENT_REGISTRY,
        calls: funds.map((fund) => ({ params: [FUNDS[fund].instrumentId, AUDITED_NAV_PER_SHARE] })),
    });
    const supplies = await sdk.api2.abi.multiCall({
        abi: "erc20:totalSupply",
        chain: CHAIN.ETHEREUM,
        calls: funds.map((fund) => FUNDS[fund].token),
    });

    const annualFeePerShare = {} as Record<Fund, number>;
    const annualFees: Record<string, number> = { [CHAIN.ETHEREUM]: 0 };
    funds.forEach((fund, i) => {
        if (!Number(navs[i])) throw new Error(`Missing KAIO NAV for ${fund}`);
        annualFeePerShare[fund] = (navs[i] / 1e6) * FUNDS[fund].feeRate;
        annualFees[CHAIN.ETHEREUM] += (supplies[i] / 1e18) * annualFeePerShare[fund];
    });

    for (const [chain, receipts] of Object.entries(RECEIPT_TOKENS)) {
        annualFees[chain] = 0;
        for (const { fund, token } of receipts) {
            const fee = (await getReceiptSupply(chain, token)) * annualFeePerShare[fund];
            annualFees[chain] += fee;
            annualFees[CHAIN.ETHEREUM] -= fee;
        }
    }
    return annualFees;
}

async function fetch(options: FetchOptions): Promise<FetchResult> {
    const periodInYears = (options.toTimestamp - options.fromTimestamp) / YEAR_IN_SECONDS;
    const dailyFees = options.createBalances();
    dailyFees.addUSDValue(options.preFetchedResults[options.chain] * periodInYears, METRIC.MANAGEMENT_FEES);

    return {
        dailyFees,
        dailyRevenue: dailyFees,
        dailyProtocolRevenue: dailyFees,
    };
}

const adapter: SimpleAdapter = {
    prefetch,
    fetch,
    adapter: {
        [CHAIN.ETHEREUM]: {},
        ...Object.fromEntries(Object.keys(RECEIPT_TOKENS).map((chain) => [chain, {}])),
        [CHAIN.POLYGON]: { deadFrom: "2026-12-09" }, // last Polygon receipts were redeemed
    },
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
