import { FetchOptions } from '../../adapters/types';
import ADDRESSES from '../../helpers/coreAssets.json';

// https://www.sentry.trading/sentry-guide.md
// https://explorer.inkonchain.com/address/0x279B9c78E9D2D64bAe92F7eB0FF3519D958EFF6c
const ledger = '0x279B9c78E9D2D64bAe92F7eB0FF3519D958EFF6c';
const treasury = '0xffc93474d99f07e8d0f1c7c8c5b93baa2feddd07';
const sentryHook = '0xaDcfC6781133860F0B0aCA42dD120E5f2c44e5Cc';
const sentry = '0x33fff28d963ecd1af7bfcffd271b688a137d46b8';
// https://explorer.inkonchain.com/address/0xAB5DA8996B4EE1CE4e7F6515F1d7C0aE26d9A5cc?tab=contract
const gmHook = '0xAB5DA8996B4EE1CE4e7F6515F1d7C0aE26d9A5cc';
const gm = '0x1D6A5f9e7F00f89B764262A776FCF27159A6a0CC';
const gmBlock = 64824814; // Dec 26 GM/SENTRY pool migration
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
  // Direct treasury slots are the first of contiguous credits in the same
  // currency. The creator or an optional slot can also name the Safe.
  const direct = (log: any) => log.args.asset === eth ? log.blockNumber < splitBlock
    : log.args.asset.toLowerCase() === sentry && log.args.token.toLowerCase() !== sentry;
  const creditKey = (log: any, offset = 0) =>
    [log.transactionHash, log.args.token, log.args.asset, Number(log.logIndex ?? log.index) + offset].join(':');
  const creditsByIndex = new Map<string, bigint>();
  for (const log of credits) {
    if (direct(log)) creditsByIndex.set(creditKey(log), BigInt(log.args.amount));
  }
  for (const log of credits) {
    const { asset, recipient, amount } = log.args;
    const first = direct(log) && recipient.toLowerCase() === treasury && !creditsByIndex.has(creditKey(log, -1));
    if (asset !== eth) {
      dailyFees.add(asset, amount, 'V5 Launch Fees');
      // SENTRY-base launches pay equal platform and creator shares without
      // the native split. A fee charged in a child token is never platform income.
      if (first && creditsByIndex.get(creditKey(log, 1)) === BigInt(amount)) {
        dailyRevenue.add(asset, amount, 'V5 Platform Fees');
        dailyProtocolRevenue.add(asset, amount, 'V5 Platform Fees');
      } else dailySupplySideRevenue.add(asset, amount, 'V5 Recipient Fees');
      continue;
    }
    gross += BigInt(amount);
    if (first) platform += BigInt(amount);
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
  // This is an earmarked share of protocol revenue. FundPaid settles the
  // allocation and must never be added to fees or revenue a second time.
  dailyRevenue.add(eth, fund + hookFund, 'Ink Ecosystem Fund Allocation');
  dailyProtocolRevenue.add(eth, fund + hookFund, 'Ink Ecosystem Fund Allocation');
  // Funds committed to buys are revenue at accrual. Reclassify the internal
  // fee at fill time, so recycled ETH is never added to user fees a second time.
  dailyRevenue.add(eth, retained + reserved - internal, 'V5 Platform Fees');
  dailyRevenue.add(eth, hookTreasury, 'SENTRY Treasury Fees');
  dailyRevenue.add(eth, staking, 'SENTRY Staker Rewards');
  dailyProtocolRevenue.add(eth, retained, 'V5 Platform Fees');
  dailyProtocolRevenue.add(eth, hookTreasury, 'SENTRY Treasury Fees');
  dailyHoldersRevenue.add(eth, staking, 'SENTRY Staker Rewards');
  dailyHoldersRevenue.add(eth, spent - internal, 'SENTRY Buybacks');

  if (toBlock >= gmBlock) {
    const accruals = await getLogs({ target: gmHook,
      eventAbi: 'event GmFeeAccrued(address indexed sender,bool indexed gmIn,uint256 gmFee)' });
    const fees = accruals.reduce((sum, row) => sum + BigInt(row.gmFee), 0n);
    // convertAndDistribute splits net proceeds 50/50. Attribute the claim in
    // GM at accrual. Later ETH conversion and distribution are settlements.
    const rewards = fees / 2n;
    dailyFees.add(gm, fees, 'GM/SENTRY Swap Fees');
    dailyRevenue.add(gm, fees - rewards, 'GM/SENTRY Treasury Fees');
    dailyProtocolRevenue.add(gm, fees - rewards, 'GM/SENTRY Treasury Fees');
    dailyRevenue.add(gm, rewards, 'SENTRY Staker Rewards');
    dailyHoldersRevenue.add(gm, rewards, 'SENTRY Staker Rewards');
  }
}
