import { CHAIN } from "../../helpers/chains";
import { getConfig } from "../../helpers/cache";
import { FetchOptions, SimpleAdapter, FetchResult } from "../../adapters/types";

const chainConfig: Record<string, { start: string, chainName: string }> = {
    [CHAIN.ZETA]: { start: '2024-03-08', chainName: 'zetachain' },
    [CHAIN.UNICHAIN]: { start: '2024-11-21', chainName: 'unichain' },
    [CHAIN.BASE]: { start: '2024-03-19', chainName: 'base' },
    //[CHAIN.SANKO]: { start: '2024-10-04', chainName: 'sanko' },
    [CHAIN.OPTIMISM]: { start: '2024-02-09', chainName: 'optimism' },
    [CHAIN.HYPERLIQUID]: { start: '2025-03-04', chainName: 'hyperevm' },
    [CHAIN.BLAST]: { start: '2024-02-27', chainName: 'blast' },
    [CHAIN.ABSTRACT]: { start: '2024-11-21', chainName: 'abstract' },
    [CHAIN.SONIC]: { start: '2024-12-03', chainName: 'sonic' },
    [CHAIN.ARBITRUM]: { start: '2024-02-09', chainName: 'arbitrum' },
    [CHAIN.ETHERLINK]: { start: '2024-06-17', chainName: 'etherlink' },
    [CHAIN.SONEIUM]: { start: '2025-04-01', chainName: 'soneium' },
    [CHAIN.BERACHAIN]: { start: '2025-01-22', chainName: 'berachain' },
    [CHAIN.KLAYTN]: { start: '2024-06-22', chainName: 'kaia' },
    [CHAIN.APECHAIN]: { start: '2024-10-03', chainName: 'apechain' },
    [CHAIN.MONAD]: { start: '2025-11-24', chainName: 'monad' },
    // [CHAIN.SEI]: { start: '2024-08-15', chainName: 'sei-evm' },
    [CHAIN.TAIKO]: { start: '2024-06-05', chainName: 'taiko' },
    [CHAIN.STORY]: { start: '2025-03-06', chainName: 'story' },
};

// Entropy V2 still emits the V1 request and withdrawal events. Read only one version of each.
// https://github.com/pyth-network/pyth-crosschain/blob/main/target_chains/ethereum/contracts/contracts/entropy/Entropy.sol#L358-L388
const REQUEST = 'tuple(address provider,uint64 sequenceNumber,uint32 numHashes,bytes32 commitment,uint64 blockNumber,address requester,bool useBlockhash,bool isRequestWithCallback)';
const CALLBACK = `event RequestedWithCallback(address indexed provider,address indexed requestor,uint64 indexed sequenceNumber,bytes32 userRandomNumber,${REQUEST} request)`;
const DIRECT = `event Requested(${REQUEST} request)`;
const WITHDRAWAL = 'event Withdrawal(address provider,address recipient,uint128 withdrawnAmount)';
const DAO_WITHDRAWAL = 'event FeeWithdrawn(address targetAddress,uint256 amount)';
// The V1 getter is available on both versions. Decode the common fields through currentCommitmentSequenceNumber.
const PROVIDER_INFO = 'function getProviderInfo(address) view returns (tuple(uint128 feeInWei,uint128 accruedFeesInWei,bytes32,uint64,bytes,bytes,uint64,uint64,bytes32,uint64))';

async function getAccruals(api: FetchOptions['api'], target: string, providers: string[]) {
    const info = await api.multiCall({ target, abi: PROVIDER_INFO, calls: providers });
    const dao = await api.call({ target, abi: 'uint128:getAccruedPythFees' });
    return { dao: BigInt(dao), providers: info.map(([, accruedFeesInWei]) => BigInt(accruedFeesInWei)) };
}

async function fetch(options: FetchOptions): Promise<FetchResult> {
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();

    const configs = await getConfig("pyth-entropy-configs", "https://fortuna.dourolabs.app/v1/chains/configs");
    const chainInfo = configs.find((chainDetails: any) => chainDetails.name === chainConfig[options.chain].chainName);
    
    if (!chainInfo) {
        return {
            dailyFees: 0,
            dailyRevenue: 0,
            dailySupplySideRevenue: 0,
        }
    }
    
    const target = chainInfo.contract_addr;
    const logs = (eventAbi: string) => options.getLogs({ target, eventAbi });
    const callbacks = await logs(CALLBACK);
    const direct = await logs(DIRECT);
    const providers = [...new Set<string>([
        ...callbacks.map(log => log.provider.toLowerCase()),
        ...direct.map(log => log.request.provider.toLowerCase()),
    ])];
    if (!providers.length) return { dailyFees, dailyRevenue, dailySupplySideRevenue };

    // requestHelper credits the exact provider charge (including custom callback gas)
    // and the rest of the payment to the DAO. Withdrawals reduce those balances.
    // https://github.com/pyth-network/pyth-crosschain/blob/main/target_chains/ethereum/contracts/contracts/entropy/Entropy.sol#L233-L239
    const before = await getAccruals(options.fromApi, target, providers);
    const after = await getAccruals(options.toApi, target, providers);
    const withdrawn = new Map<string, bigint>();
    for (const log of await logs(WITHDRAWAL)) {
        const provider = log.provider.toLowerCase();
        withdrawn.set(provider, (withdrawn.get(provider) ?? 0n) + BigInt(log.withdrawnAmount));
    }

    let providerFees = 0n;
    for (const [i, provider] of providers.entries()) {
        const earned = after.providers[i] - before.providers[i] + (withdrawn.get(provider) ?? 0n);
        if (earned < 0n) throw new Error(`Negative Entropy accrual for ${provider}`);
        providerFees += earned;
    }

    let daoFees = after.dao - before.dao;
    for (const log of await logs(DAO_WITHDRAWAL)) daoFees += BigInt(log.amount);
    if (daoFees < 0n) throw new Error('Negative Entropy DAO accrual');

    dailyFees.addGasToken(providerFees + daoFees, "Randomness Service Fees");
    dailyRevenue.addGasToken(daoFees, "Randomness Service Fees To Pyth DAO");
    dailySupplySideRevenue.addGasToken(providerFees, "Randomness Service Fees To Providers");

    return {
        dailyFees,
        dailyRevenue,
        dailySupplySideRevenue,
    }
}

const methodology = {
    Fees: 'Total fees paid per Entropy randomness request. Fee = Provider fee (dynamic, covers gas) + Protocol fee (set by Pyth DAO governance).',
    Revenue: 'Protocol fees collected by Pyth DAO treasury per randomness request.',
    SupplySideRevenue: 'Provider fees paid to randomness providers for fulfilling requests (includes gas cost reimbursement).',
};

const breakdownMethodology = {
    Fees: {
        'Randomness Service Fees': 'Total fees paid per Entropy randomness request. Fee = Provider fee (dynamic, covers gas) + Protocol fee (set by Pyth DAO governance).',
    },
    Revenue: {
        'Randomness Service Fees To Pyth DAO': 'Protocol fees collected by Pyth DAO treasury per randomness request.',
    },
    SupplySideRevenue: {
        'Randomness Service Fees To Providers': 'Provider fees paid to randomness providers for fulfilling requests (includes gas cost reimbursement).',
    },
};

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    fetch,
    adapter: chainConfig,
    methodology,
    breakdownMethodology,
}

export default adapter;
