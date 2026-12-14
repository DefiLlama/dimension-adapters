import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getPositionedLogArgs, PositionedLogArgs, toPositionedLogArgs } from "../../helpers/logs";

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
const FEE_RECIPIENT_UPDATED = 'event FeeRecipientUpdated(address indexed previousRecipient, address indexed newRecipient)';

const comesAfter = (a: PositionedLogArgs, b: PositionedLogArgs) => a.blockNumber > b.blockNumber || (a.blockNumber === b.blockNumber && a.logIndex > b.logIndex);

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
    const { rysk, mMarket, marginPool } = chainConfig[options.chain];
    const dailyNotionalVolume = options.createBalances();
    const dailyPremiumVolume = options.createBalances();

    const deposits = await options.getLogs({ target: marginPool, eventAbi: TRANSFER_TO_POOL });
    deposits.forEach((log: any) => dailyNotionalVolume.add(log.asset, log.amount, 'Collateral deposited'));

    // A trade moves the premium between MMarket balances and emits InternalTransferIncrease; withdrawals in other transactions are not premium
    const tradeLogs = await options.getLogs({ target: mMarket, eventAbi: INTERNAL_TRANSFER_INCREASE, onlyArgs: false });
    const tradeTxs = new Set(tradeLogs.map((log: any) => log.transactionHash.toLowerCase()));

    // the market maker pays the Rysk fee to feeRecipient on top of the premium
    // feeRecipient() is read at the window's end block; a payout before a FeeRecipientUpdated in the window went to its previousRecipient
    const lastFeeRecipient = (await options.api.call({ target: rysk, abi: 'address:feeRecipient' })).toLowerCase();
    const recipientUpdates = (await getPositionedLogArgs(options, { target: rysk, eventAbi: FEE_RECIPIENT_UPDATED }))
        .sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
    const feeRecipientAt = (payout: PositionedLogArgs) => {
        const nextUpdate = recipientUpdates.find((update) => comesAfter(update, payout));
        return nextUpdate ? nextUpdate.previousRecipient.toLowerCase() : lastFeeRecipient;
    };

    const withdrawals = await options.getLogs({ target: mMarket, eventAbi: TRANSFER_TO_USER, onlyArgs: false });
    withdrawals.forEach((log: any) => {
        if (!tradeTxs.has(log.transactionHash.toLowerCase())) return;
        const payout = toPositionedLogArgs(log);
        if (payout.recipient.toLowerCase() === feeRecipientAt(payout)) return;
        dailyPremiumVolume.add(payout.asset, payout.amount, 'Options premiums');
    });

    return { dailyNotionalVolume, dailyPremiumVolume };
}

const adapter: Adapter = {
    version: 2,
    pullHourly: true,
    fetch,
    adapter: chainConfig,
    methodology: {
        NotionalVolume: 'Collateral users deposit into the Rysk margin pool to sell covered calls and cash-secured puts.',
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
