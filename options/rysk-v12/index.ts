import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";

// Contracts from https://docs.rysk.finance/resources/important-contracts
const chainConfig: Record<string, { rysk: string; mMarket: string; marginPool: string; start: string }> = {
    [CHAIN.HYPERLIQUID]: {
        rysk: '0x8C8bcb6D2c0E31c5789253EcC8431cA6209B4E35',
        mMarket: '0x691a5fc3a81a144e36c6C4fBCa1fC82843c80d0d',
        marginPool: '0x24a44f1dc25540c62c1196FfC297dFC951C91aB4',
        start: '2025-05-30',
    },
    [CHAIN.ETHEREUM]: {
        rysk: '0x7A3dDEac7A0AE6dfA9391C764499A3564F3c2AAd',
        mMarket: '0xc01c9EF5de5862354adD9501a29e8765cFF01c32',
        marginPool: '0x684404F2AEBAD87a6803F13741B1d638Bfe2C671',
        start: '2026-06-25',
    },
};

const TRANSFER_TO_POOL = 'event TransferToPool(address indexed asset, address indexed user, uint256 amount)';
const TRANSFER_TO_USER = 'event TransferToUser(address indexed asset, address indexed account, address indexed recipient, uint256 amount)';
const INTERNAL_TRANSFER_INCREASE = 'event InternalTransferIncrease(address indexed asset, address indexed user, uint256 amount)';

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
    const { rysk, mMarket, marginPool } = chainConfig[options.chain];
    const dailyNotionalVolume = options.createBalances();
    const dailyPremiumVolume = options.createBalances();

    // only trades move balances inside MMarket; deposits and withdrawals in other transactions are option exercises
    const tradeLogs = await options.getLogs({ target: mMarket, eventAbi: INTERNAL_TRANSFER_INCREASE, onlyArgs: false });
    const tradeTxs = new Set(tradeLogs.map((log: any) => log.transactionHash.toLowerCase()));
    const isTrade = (log: any) => tradeTxs.has(log.transactionHash.toLowerCase());

    const deposits = await options.getLogs({ target: marginPool, eventAbi: TRANSFER_TO_POOL, onlyArgs: false });
    deposits.filter(isTrade).forEach((log: any) => dailyNotionalVolume.add(log.args.asset, log.args.amount, 'Collateral deposited'));

    // the Rysk fee the market maker pays on top of the premium; feeRecipient has never changed on either chain
    const feeRecipient = (await options.api.call({ target: rysk, abi: 'address:feeRecipient' })).toLowerCase();
    const withdrawals = await options.getLogs({ target: mMarket, eventAbi: TRANSFER_TO_USER, onlyArgs: false });
    withdrawals.filter(isTrade).forEach((log: any) => {
        if (log.args.recipient.toLowerCase() === feeRecipient) return;
        dailyPremiumVolume.add(log.args.asset, log.args.amount, 'Options premiums');
    });

    return { dailyNotionalVolume, dailyPremiumVolume };
}

const adapter: Adapter = {
    version: 2,
    pullHourly: true,
    fetch,
    adapter: chainConfig,
    methodology: {
        NotionalVolume: 'Collateral users deposit into the Rysk margin pool to sell covered calls and cash-secured puts. Excludes assets market makers deliver to exercise options at expiry.',
        PremiumVolume: 'Premiums market makers pay to users who sell options on Rysk V12. Excludes the Rysk fee that market makers pay on top of the premium.',
    },
    breakdownMethodology: {
        NotionalVolume: {
            'Collateral deposited': 'Collateral deposited into the Rysk margin pool for each new option position.',
        },
        PremiumVolume: {
            'Options premiums': 'Premium paid to the option seller, including the gas fee the seller pays out of it.',
        },
    },
};

export default adapter;
