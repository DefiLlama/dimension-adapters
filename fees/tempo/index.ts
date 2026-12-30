import { FetchOptions, ProtocolType, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryChainTransactions, TX_FEE_WEI } from "../../helpers/indexer";

async function fetch(options: FetchOptions) {
    const dailyFees = options.createBalances();

    // gas is priced in USD with 18 decimals
    const { fees } = await queryChainTransactions(options, `toString(sum(${TX_FEE_WEI})) AS fees`);

    dailyFees.addUSDValue(Number(fees) / 1e18)

    return { dailyFees, dailyRevenue: 0 };
}

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    fetch,
    chains: [CHAIN.TEMPO],
    start: '2026-01-16',
    protocolType: ProtocolType.CHAIN
}

export default adapter;