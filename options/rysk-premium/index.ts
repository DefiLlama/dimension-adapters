import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { Interface } from "ethers";
import { getTxReceiptsWithRetry } from "../../helpers/getTxReceipts";

// Rysk Premium VaultRegistry per chain — lists every LiquidityPool (vault).
const CONFIG: Record<string, { vaultRegistry: string; start: string }> = {
    [CHAIN.ETHEREUM]: {
        vaultRegistry: "0x12a86ae14992c5a5e8671d30cfd60289f9d0afbe",
        start: '2026-07-11',
    },
    [CHAIN.HYPERLIQUID]: {
        vaultRegistry: "0x425ffAB71CEFc7aB96CBFbb75282e731234C1885",
        start: '2026-02-05',
    },
};

const WRITE_OPTION =
    "event WriteOption(address indexed series, uint256 amount, uint256 premium, uint256 escrow, address indexed buyer)";
const BUYBACK_OPTION =
    "event BuybackOption(address indexed series, uint256 amount, uint256 premium, uint256 collateralReturned, address indexed seller)";
const ERC20 = new Interface(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const TRANSFER_TOPIC = ERC20.getEvent("Transfer")!.topicHash;

// Physical vaults take premium in either their primary or secondary asset, chosen per order and
// not emitted in the vault events, so read it from the ERC20 Transfer in the same transaction
// that moves exactly `premium` into the vault (writes) or out of it (buybacks).
// A matched transfer is marked used, so two trades in one tx never claim the same transfer.
function findPremiumToken(receipt: any, used: Set<number>, vault: string, tokens: string[], premium: bigint, incoming: boolean): string | undefined {
    for (const log of receipt.logs) {
        // 3 topics: ERC20 Transfer (ERC721 Transfer shares the topic but indexes tokenId as a 4th)
        if (used.has(log.index) || log.topics[0] !== TRANSFER_TOPIC || log.topics.length !== 3) continue;
        const token = log.address.toLowerCase();
        if (!tokens.includes(token)) continue;
        const { from, to, value } = ERC20.parseLog(log)!.args;
        if ((incoming ? to : from).toLowerCase() !== vault || value !== premium) continue;
        used.add(log.index);
        return token;
    }
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
    const dailyNotionalVolume = options.createBalances();
    const dailyPremiumVolume = options.createBalances();

    const { vaultRegistry } = CONFIG[options.chain];

    // Discover all vaults (LiquidityPools) from the registry.
    const pools: string[] = await options.api.call({
        target: vaultRegistry,
        abi: "address[]:getAllVaults",
    });

    // Premium + collateral are denominated in each pool's own collateralAsset
    // (WETH for the call vault, USDT/USDC for put vaults), in native decimals.
    // PhysicalLiquidityPool vaults have no collateralAsset: their escrow token is the series' collateralAsset
    // and their premium token is found in each trade's Transfer logs (see findPremiumToken).
    const collateralAssets: (string | null)[] = await options.api.multiCall({
        abi: "address:collateralAsset",
        calls: pools,
        permitFailure: true,
    });

    // Batch all pools into one getLogs per event type; flatten:false keeps
    // per-pool arrays aligned to `pools`, so we can attribute each log to its
    // pool's collateralAsset.
    const writeLogsByPool = await options.getLogs({ targets: pools, eventAbi: WRITE_OPTION, flatten: false, entireLog: true, parseLog: true });
    const buybackLogsByPool = await options.getLogs({ targets: pools, eventAbi: BUYBACK_OPTION, flatten: false, entireLog: true, parseLog: true });

    const physical: number[] = [];
    for (let i = 0; i < pools.length; i++) {
        const collateral = collateralAssets[i];
        if (!collateral) {
            if (writeLogsByPool[i].length || buybackLogsByPool[i].length) physical.push(i);
            continue;
        }

        // Writes: buyer pays premium into the pool; escrow = collateral locked ~ notional.
        writeLogsByPool[i].forEach(({ args }: any) => {
            dailyPremiumVolume.add(collateral, args.premium);
            dailyNotionalVolume.add(collateral, args.escrow);
        });

        // Buybacks: pool pays premium back to the seller — premium turnover.
        buybackLogsByPool[i].forEach(({ args }: any) => {
            dailyPremiumVolume.add(collateral, args.premium);
        });
    }

    if (physical.length) {
        const physicalPools = physical.map((i) => pools[i]);
        const primary: string[] = await options.api.multiCall({ abi: "address:primaryAsset", calls: physicalPools });
        const secondary: string[] = await options.api.multiCall({ abi: "address:secondaryAsset", calls: physicalPools });

        const writes = physical.flatMap((i) => writeLogsByPool[i]);
        const series = [...new Set(writes.map(({ args }: any) => args.series.toLowerCase()))];
        const seriesCollateral: string[] = await options.api.multiCall({ abi: "address:collateralAsset", calls: series });
        const escrowToken = Object.fromEntries(series.map((s, i) => [s, seriesCollateral[i]]));

        const txHashes = [...new Set(physical.flatMap((i) => [...writeLogsByPool[i], ...buybackLogsByPool[i]]).map((log: any) => log.transactionHash.toLowerCase()))];
        const receipts = await getTxReceiptsWithRetry(options.chain, txHashes);
        // A receipt still missing after retries is a provider gap, not a trade without premium: fail the run so the window is retried.
        const missing = txHashes.filter((_, i) => !receipts[i]);
        if (missing.length) throw new Error(`rysk-premium: ${missing.length} receipt(s) unavailable on ${options.chain}: ${missing.join(", ")}`);
        const receiptByHash = Object.fromEntries(txHashes.map((hash, i) => [hash, receipts[i]]));
        const usedTransfers = Object.fromEntries(txHashes.map((hash) => [hash, new Set<number>()]));

        physical.forEach((i, j) => {
            const vault = pools[i].toLowerCase();
            const tokens = [primary[j], secondary[j]].map((t) => t.toLowerCase());
            const addPremium = (log: any, incoming: boolean) => {
                const premium = BigInt(log.args.premium);
                if (premium === 0n) return;
                const hash = log.transactionHash.toLowerCase();
                const token = findPremiumToken(receiptByHash[hash], usedTransfers[hash], vault, tokens, premium, incoming);
                if (!token) return console.log(`rysk-premium: skipped trade in physical vault ${pools[i]}, no premium transfer in tx ${log.transactionHash}`);
                dailyPremiumVolume.add(token, premium);
            };
            writeLogsByPool[i].forEach((log: any) => {
                addPremium(log, true);
                dailyNotionalVolume.add(escrowToken[log.args.series.toLowerCase()], log.args.escrow);
            });
            buybackLogsByPool[i].forEach((log: any) => addPremium(log, false));
        });
    }

    return { dailyNotionalVolume, dailyPremiumVolume };
}

const adapter: Adapter = {
    version: 2,
    pullHourly: true,
    fetch,
    adapter: CONFIG,
};

export default adapter;
