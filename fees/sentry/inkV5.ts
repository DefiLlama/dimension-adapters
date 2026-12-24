import { FetchOptions } from '../../adapters/types';
import ADDRESSES from '../../helpers/coreAssets.json';

// https://www.sentry.trading/sentry-guide.md
// https://explorer.inkonchain.com/address/0x279B9c78E9D2D64bAe92F7eB0FF3519D958EFF6c
const ledger = '0x279B9c78E9D2D64bAe92F7eB0FF3519D958EFF6c';
const treasury = '0xffc93474d99f07e8d0f1c7c8c5b93baa2feddd07';
const sentryHook = '0xaDcfC6781133860F0B0aCA42dD120E5f2c44e5Cc';
const eth = ADDRESSES.null;
const splitBlock = 64357665; // Ink fund split activated on Dec 21
const buybackBlock = 64490738; // Dec 23, before public SENTRY trading

type Balances = ReturnType<FetchOptions['createBalances']>;
type Metrics = {
  dailyFees: Balances, dailySupplySideRevenue: Balances, dailyRevenue: Balances,
  dailyProtocolRevenue: Balances, dailyHoldersRevenue: Balances,
};

export async function addInkV5(getLogs: FetchOptions['getLogs'], toBlock: number, metrics: Metrics) {
  if (toBlock < 63876573) return; // V5 ledger deployment
  const { dailyFees, dailySupplySideRevenue, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue } = metrics;
  const credits = await getLogs({ target: ledger, onlyArgs: false,
    eventAbi: 'event Credited(address indexed token,address indexed asset,address indexed recipient,uint256 amount)' });
  const stocks = await getLogs({ target: ledger, eventAbi: 'event StockReserved(address indexed stock,uint256 amount)' });
  let gross = 0n, platform = 0n, fund = 0n, reserved = 0n;
  // Before PlatformFeeSplit, slot zero was paid directly to the Safe. _accrue
  // emits contiguous credits. A creator or optional slot can also name the Safe.
  const creditKeys = new Set<string>();
  for (const log of credits) {
    if (log.blockNumber < splitBlock && log.args.asset === eth)
      creditKeys.add(log.transactionHash + ':' + log.args.token + ':' + Number(log.logIndex ?? log.index));
  }
  for (const log of credits) {
    const { token, asset, recipient, amount } = log.args;
    if (asset !== eth) {
      dailyFees.add(asset, amount, 'V5 Launch Fees');
      dailySupplySideRevenue.add(asset, amount, 'V5 Recipient Fees');
      continue;
    }
    gross += BigInt(amount);
    if (log.blockNumber >= splitBlock) continue;
    const key = log.transactionHash + ':' + token + ':';
    const index = Number(log.logIndex ?? log.index);
    if (!creditKeys.has(key + (index - 1)) && recipient.toLowerCase() === treasury) platform += BigInt(amount);
  }
  // Stock slot zero replaces a Credited log. Conversions and payouts are settlements.
  for (const row of stocks) {
    dailyFees.add(row.stock, row.amount, 'V5 Launch Fees');
    dailySupplySideRevenue.add(row.stock, row.amount, 'V5 Recipient Fees');
  }
  if (toBlock >= splitBlock) {
    const splits = await getLogs({ target: ledger,
      eventAbi: 'event PlatformFeeSplit(address indexed token,address indexed treasury,address indexed fund,uint256 fundWei,uint256 treasuryWei)' });
    for (const row of splits) {
      fund += BigInt(row.fundWei);
      platform += BigInt(row.fundWei) + BigInt(row.treasuryWei);
    }
  }

  let hookFees = 0n, hookTreasury = 0n, staking = 0n, hookFund = 0n, spent = 0n, internal = 0n;
  if (toBlock >= buybackBlock) {
    const reserves = await getLogs({ target: ledger, eventAbi: 'event BuybackReserved(address indexed market,uint256 weiIn)' });
    for (const row of reserves) reserved += BigInt(row.weiIn);
    const fills = await getLogs({ target: ledger, onlyArgs: false,
      eventAbi: 'event BuybackFilled(address indexed market,address indexed recipient,uint256 weiIn,uint256 sentryOut)' });
    const payments = await getLogs({ target: sentryHook, onlyArgs: false,
      eventAbi: 'event HookFeePaid(bytes32 indexed poolId,bool indexed isBridge,uint256 totalEth,uint256 treasuryEth,uint256 stakingEth,uint256 inkEcosystemFundEth)' });
    // Each successful ledger buy is exact ETH input. The immutable hook charges
    // floor(input * 3 / 100). Match one payment per fill, including batched swaps.
    const matches = new Map<string, number>();
    for (const log of fills) {
      const input = BigInt(log.args.weiIn);
      spent += input;
      const fee = input * 3n / 100n;
      if (!fee) continue;
      const key = log.transactionHash + ':' + fee;
      matches.set(key, (matches.get(key) ?? 0) + 1);
    }
    for (const log of payments) {
      if (log.blockNumber < buybackBlock) continue; // exclude prelaunch indexing sale
      const a = log.args;
      hookTreasury += BigInt(a.treasuryEth);
      staking += BigInt(a.stakingEth);
      hookFund += BigInt(a.inkEcosystemFundEth);
      const key = log.transactionHash + ':' + a.totalEth;
      const count = matches.get(key) ?? 0;
      if (!a.isBridge && count) {
        internal += BigInt(a.totalEth);
        matches.set(key, count - 1);
      } else hookFees += BigInt(a.totalEth);
    }
    if ([...matches.values()].some(Boolean) || hookFees + internal !== hookTreasury + staking + hookFund)
      throw new Error('Unreconciled SENTRY hook fees or buybacks');
  }
  const retained = platform - fund - reserved;
  if (retained < 0n || gross < platform) throw new Error('Unreconciled Sentry V5 credits');
  dailyFees.add(eth, gross, 'V5 Launch Fees');
  dailyFees.add(eth, hookFees, 'SENTRY Swap Fees');
  dailySupplySideRevenue.add(eth, gross - platform, 'V5 Recipient Fees');
  dailySupplySideRevenue.add(eth, fund + hookFund, 'Ink Ecosystem Fund');
  // Funds committed to buys are revenue at accrual. Reclassify the internal
  // fee at fill time, so recycled ETH is never added to user fees a second time.
  dailyRevenue.add(eth, retained + reserved - internal, 'V5 Platform Fees');
  dailyRevenue.add(eth, hookTreasury, 'SENTRY Treasury Fees');
  dailyRevenue.add(eth, staking, 'SENTRY Staker Rewards');
  dailyProtocolRevenue.add(eth, retained, 'V5 Platform Fees');
  dailyProtocolRevenue.add(eth, hookTreasury, 'SENTRY Treasury Fees');
  dailyHoldersRevenue.add(eth, staking, 'SENTRY Staker Rewards');
  dailyHoldersRevenue.add(eth, spent - internal, 'SENTRY Buybacks');
}
