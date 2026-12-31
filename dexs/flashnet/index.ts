import { CHAIN } from "../../helpers/chains";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { getSparkTokenTransactions } from "../../helpers/sparkTokens";

// Every Flashnet swap settles its USDB leg through this address: https://www.sparkscan.io/address/037579aee81891fc3a28cbe7b13e565031d46248b420fb39dcb308598f472b4513
const SETTLEMENT_ADDRESS = "037579aee81891fc3a28cbe7b13e565031d46248b420fb39dcb308598f472b4513";
// Moves USDB between the issuer and the settlement address, not swaps: https://www.sparkscan.io/address/0313b7ede6f4132d8146566a18582f52766c5a677172c8302918ccc3ba7e42bdb1
const REBALANCER_ADDRESS = "0313b7ede6f4132d8146566a18582f52766c5a677172c8302918ccc3ba7e42bdb1";
// https://www.sparkscan.io/token/btkn1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qztux87
const USDB = "3206c93b24a4d18ea19d0a9a213204af2c7e74a6d16c7535cc5d33eca4ad1eca";
const USDB_DECIMALS = 6;

const fetch = async ({ createBalances, startTimestamp, endTimestamp }: FetchOptions) => {
    const dailyVolume = createBalances();

    const settlements = await getSparkTokenTransactions({ owner: SETTLEMENT_ADDRESS, token: USDB, startTimestamp, endTimestamp });
    const rebalances = await getSparkTokenTransactions({ owner: REBALANCER_ADDRESS, token: USDB, startTimestamp, endTimestamp });
    const rebalanceHashes = new Set(rebalances.map(({ hash }) => hash));

    settlements
        .filter(({ hash }) => !rebalanceHashes.has(hash))
        .forEach(({ outputs: [payment] }) => dailyVolume.addUSDValue(Number(payment.amount) / 10 ** USDB_DECIMALS)); // later outputs are change

    return { dailyVolume };
}

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    fetch,
    chains: [CHAIN.SPARK],
    start: '2026-02-08',
    methodology: {
        Volume: "Swaps settled onchain on Spark through Flashnet's settlement address, valued by their USDB side at $1 per USDB. Transfers that only move USDB between the issuer and the settlement address are excluded. Pools without USDB, and activity that does not settle on Spark, are not included.",
    }
};

export default adapter;
