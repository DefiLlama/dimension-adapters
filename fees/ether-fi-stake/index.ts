import * as sdk from "@defillama/sdk";
import { Adapter, Dependencies, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { ethers } from "ethers";
import ADDRESSES from '../../helpers/coreAssets.json';
import { queryDuneSql } from '../../helpers/dune';
import { getTransactionsWithRetry } from '../../helpers/getTxReceipts';
import { METRIC } from "../../helpers/metrics";

const EETH = ADDRESSES.ethereum.EETH;
const EIGEN = ADDRESSES.ethereum.EIGEN;
const LIQUIDITY_POOL = "0x308861A430be4cce5502d0A12724771Fc6DaF216";
const STETH = ADDRESSES.ethereum.STETH;
const SSV = "0x9D65fF81a3c488d585bBfb0Bfe3c7707c7917f54";
const OBOL = "0x0B010000b7624eb9B3DfBC279673C76E9D29D5F7";
const REDEMPTION_MANAGER = "0xDadEf1fFBFeaAB4f68A9fD181395F68b4e4E7Ae0";
// Upgrade 0xc9c80e5bc8a3f2eedfca80030eba7a5531bcb23774ca9da3e29a591032570314 (2026-07-14): before it, the third
// data word of Redeemed is the eETH net to the receiver, after it the stakers' part of the fee.
const REDEEMED_UPGRADE_BLOCK = 25533308;
// All 4,171 rebases between blocks 19425000 and 26616000 sit in a transaction whose direct target is
// EtherFiAdmin.executeTasks on this address, one rebase per transaction.
const ETHERFI_ADMIN = "0x0ef8fa4760db8f5cd4d993f3e3416f30f942d705";

// Word indexes inside the OracleReport tuple head, which starts consensusVersion, refSlotFrom,
// refSlotTo, refBlockFrom, refBlockTo, accruedRewards, protocolFees.
const ORACLE_REPORT_ACCRUED_REWARDS_WORD = 5;
const ORACLE_REPORT_PROTOCOL_FEES_WORD = 6;
// EtherFiAdmin.executeTasks selectors over this adapter's history: five signatures have been used,
// with different arguments around the OracleReport tuple, but accruedRewards is the sixth
// head word in every version, at a tuple offset that is not constant (checked against all 4,171
// reports between blocks 19425000 and 26616000). 0xd5fc3960 is the pre-upgrade layout, whose tuple
// has no protocolFees field; it is the layout of every report before block 20916919 and of none
// after it. An unknown selector is a sixth layout that could have moved the field, so it throws.
const ORACLE_REPORT_HAS_PROTOCOL_FEES: Record<string, boolean> = {
  "0xd5fc3960": false,
  "0x25a79951": true,
  "0xa5de84a4": true,
  "0x39a20e42": true,
  "0x2e03931e": true,
};

// Legacy EtherFiNodesManager. Its stakingRewardsSplit() returned (treasury 100000, nodeOperator 0,
// tnft 815625, bnft 84375) out of 1e6 at every block from 19425000 up to 20916918, then (0, 0, 1e6,
// 0) from block 20916919 (2024-10-07 23:17:47 UTC), the upgrade that also added protocolFees to the
// oracle report. A pre-upgrade report's accruedRewards is the staker leg of that split, the T-NFT
// plus B-NFT shares (900000 of 1e6), which is the same 90% staker share EFIP-4 describes, so gross
// rewards are grossed back up by it and the treasury's 100000 of 1e6 sat outside accruedRewards.
// EFIP-4 splits the other 10% as 5% to node operators and 5% to treasury. The manager's zero
// nodeOperator field only means the operators were not paid out of that leg directly, not that they
// were paid nothing, so the 10% is split in half: the operators' 5% is a validator commission, which
// fees/AGENTS.md books as supply side, and only the treasury's 5% is revenue.
// A later upgrade dropped the function (it reverts from block 23089686), so it is only read for
// reports before the split change, where the staker share is below 1e6 and the gross-up is needed.
// https://etherscan.io/address/0x8B71140AD2e5d1E7018d2a7f8a288BD3CD38916F#readProxyContract
// https://github.com/etherfi-protocol/smart-contracts/blob/d43f42ff2a76b672be70f379240d9e8b8bde66bf/proposals/EFIP-4.md
const LEGACY_NODES_MANAGER = "0x8b71140ad2e5d1e7018d2a7f8a288bd3cd38916f";
const STAKING_REWARDS_SPLIT_ABI = "function stakingRewardsSplit() view returns (uint64 treasury, uint64 nodeOperator, uint64 tnft, uint64 bnft)";
const SPLIT_UPGRADE_BLOCK = 20916919;
const SPLIT_SCALE = 1000000n;
const POST_UPGRADE_SPLIT = { treasury: 0n, tnft: SPLIT_SCALE, bnft: 0n };

// The treasury's pre-upgrade 10% was not paid as it accrued: EFIP-4 asks for a catch-up payment for
// the rewards accumulated before the upgrade, and one 2752.554050 eETH ProtocolFeePaid mint on
// 2024-10-08 (block 20921808) made it, at 99.06% of its own report. It is close to a tenth of the
// gross behind the 24790.932982 eETH of accruedRewards reported from 2024-03-13 to the split change
// (24790.932982 / 9 = 2754.548109, so 1.994059 eETH above the payment) but not an exact match to it.
// The reports themselves book the treasury's share as it accrued, so this catch-up payment is
// skipped rather than counted a second time.
const PRE_UPGRADE_FEE_CATCHUP_TX = "0x6325f7044e039e22c9725687ea081549dde8901e1f35f83895b9f95cd1208c04";

const MetricLabels = {
  WITHDRAW_FEES: 'Vault Withdraw Fees',
  INSTANT_WITHDRAW_FEES: 'Instant Withdrawal Fees',
  INSTANT_WITHDRAW_FEES_TO_STAKERS: 'Instant Withdrawal Fees To Stakers',
  stETH_STAKING_REWARDS: 'Restaker stETH Staking Rewards',
  EIGEN_STAKING_REWARDS: 'EigenLayer Staking Rewards',
  SSV_STAKING_REWARDS: 'SSV Staking Rewards',
  OBOL_STAKING_REWARDS: 'Obol Staking Rewards',
  ETH_STAKING_REWARDS: 'Core ETH Staking Rewards',
  ETH_STAKING_REWARDS_TO_TREASURY: 'Core ETH Staking Rewards To Treasury',
  ETH_STAKING_REWARDS_TO_HOLDERS: 'Core ETH Staking Rewards To eETH Holders',
  ETH_STAKING_REWARDS_TO_OPERATORS: 'Core ETH Staking Rewards To Node Operators',
  TOKEN_BUY_BACK: METRIC.TOKEN_BUY_BACK,
}

const getStethFees = async (options: FetchOptions, totalSteth: number) => {
  const stethRebaseLogs = await options.getLogs({
    target: STETH,
    eventAbi: "event TokenRebased(uint256 indexed reportTimestamp,uint256 timeElapsed,uint256 preTotalShares,uint256 preTotalEther,uint256 postTotalShares,uint256 postTotalEther,uint256 sharesMintedAsFees)",
  });
  if (stethRebaseLogs.length === 0) return 0;
  const lastRebaseLog = stethRebaseLogs[stethRebaseLogs.length - 1];
  const exchangeRateBefore = Number(lastRebaseLog.preTotalEther) / Number(lastRebaseLog.preTotalShares);
  const exchangeRateAfter = Number(lastRebaseLog.postTotalEther) / Number(lastRebaseLog.postTotalShares);
  const stethShares = totalSteth / exchangeRateBefore
  const changeInSteth = (stethShares * exchangeRateAfter) - (stethShares * exchangeRateBefore);
  return changeInSteth;
};

const getTotalSteth = async (options: FetchOptions) => {
  //steth or steth derivative holding
  const WSTETH = ADDRESSES.ethereum.WSTETH
  const STETH = ADDRESSES.ethereum.STETH
  const DEVAMP = "0x9FFDF407cDe9a93c47611799DA23924Af3EF764F"
  const GWEI = 1000000000
  const wstethExchangeRate = (await options.api.call({
    target: WSTETH,
    abi: "function getStETHByWstETH(uint256 _wstETHAmount) external view returns (uint256)",
    params: [1000000000],
  }));

  const STETH_HOLDERS = [DEVAMP]
  var totalSteth = BigInt(0);
  for (const holder of STETH_HOLDERS) {
    const stethHolding = await options.api.call({
      target: STETH,
      abi: "function balanceOf(address account) external view returns (uint256)",
      params: [holder],
    });
    let wstethHolding = await options.api.call({
      target: WSTETH,
      abi: "function balanceOf(address account) external view returns (uint256)",
      params: [holder],
    });

    totalSteth = BigInt(totalSteth) + BigInt(stethHolding) + BigInt(wstethHolding) * BigInt(wstethExchangeRate) / BigInt(GWEI);
  }

  return Number(totalSteth);
};

const getSsvRevenue = async (options: FetchOptions) => {
  const logs = await options.getLogs({
    target: SSV,
    eventAbi: "event Transfer(address indexed from, address indexed to, uint256 value)",
    topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", null, ethers.zeroPadValue("0xd1208cC82765aA4dc696117D26f37388B6Dcb6D5", 32)],
  })
  // Transfers from the dedicated fee recipient are 100% protocol;
  // everything else has an 80% protocol cut (4/5 in integer math).
  return logs.reduce((acc: bigint, log: any) => {
    const value = BigInt(log.value);
    const fromFeeRecipient = log.from.toLowerCase() === "0x8fb66F38cF86A3d5e8768f8F1754A24A6c661Fb8".toLowerCase();
    return acc + (fromFeeRecipient ? value : (value * 4n) / 5n);
  }, 0n);
}

const getObolRevenue = async (options: FetchOptions) => {
  const logs = await options.getLogs({
    target: OBOL,
    eventAbi: "event Transfer(address indexed from, address indexed to, uint256 value)",
    topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", null, ethers.zeroPadValue("0x0c83EAe1FE72c390A02E426572854931EefF93BA", 32)],
  })
  return logs.reduce((acc: bigint, log: any) => acc + BigInt(log.value), 0n);
}

const getWithdrawalFees = async (options: FetchOptions) => {
  const logs = await options.getLogs({
    target: EETH,
    eventAbi: "event Transfer(address indexed from, address indexed to, uint256 value)",
    topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", ethers.zeroPadValue("0x7d5706f6ef3F89B3951E23e557CDFBC3239D4E2c", 32), ethers.zeroPadValue("0x2f5301a3D59388c509C65f8698f521377D41Fd0F", 32)],
  })
  return logs.reduce((acc: bigint, log: any) => acc + BigInt(log.value), 0n);
}

const getInstantWithdrawalFees = async (options: FetchOptions) => {
  let toTreasury = 0n;
  let toStakers = 0n;
  for (const eventAbi of [
    "event Redeemed(address indexed receiver, uint256 redemptionAmount, uint256 feeAmountToTreasury, uint256 feeAmountToStakers)",
    "event Redeemed(address indexed receiver, uint256 redemptionAmount, uint256 feeAmountToTreasury, uint256 feeAmountToStakers, address token)",
  ]) {
    const logs = await options.getLogs({ target: REDEMPTION_MANAGER, eventAbi, entireLog: true, parseLog: true });
    for (const { args, blockNumber } of logs) {
      const treasuryPart = BigInt(args.feeAmountToTreasury);
      const thirdWord = BigInt(args.feeAmountToStakers);
      toTreasury += treasuryPart;
      toStakers += Number(blockNumber) < REDEEMED_UPGRADE_BLOCK ? BigInt(args.redemptionAmount) - treasuryPart - thirdWord : thirdWord;
    }
  }
  return { toTreasury, toStakers };
}

const reportTxHash = (log: any) => {
  const txHash = log.transactionHash ?? log.transaction_hash;
  if (!txHash) throw new Error("ether-fi-stake: liquidity pool log is missing its transaction hash");
  return String(txHash).toLowerCase();
}

const reportBlock = (log: any) => {
  const block = log.blockNumber ?? log.block_number;
  if (block === undefined || block === null) throw new Error("ether-fi-stake: liquidity pool log is missing its block number");
  return Number(block);
}

const decodeOracleReport = (input: string, hasProtocolFees: boolean) => {
  const args = input.slice(10);
  const word = (index: number) => {
    const hex = args.slice(index * 64, (index + 1) * 64);
    if (hex.length < 64) throw new Error(`ether-fi-stake: oracle report calldata ends before word ${index}`);
    return BigInt(`0x${hex}`);
  };
  // the first argument word is the byte offset of the OracleReport tuple within the arguments
  const tupleHead = Number(word(0)) / 32;
  if (!Number.isInteger(tupleHead)) throw new Error("ether-fi-stake: oracle report tuple offset is not a word boundary");
  return {
    accruedRewards: BigInt.asIntN(128, word(tupleHead + ORACLE_REPORT_ACCRUED_REWARDS_WORD)),
    protocolFees: hasProtocolFees ? word(tupleHead + ORACLE_REPORT_PROTOCOL_FEES_WORD) : null,
  };
}

// The split that applied to a report, read from the contract for the reports that predate the change.
// It read (100000, 0, 815625, 84375) at every one of the 775 pre-upgrade report blocks, so one read at
// the window's first pre-upgrade report block covers the window's other pre-upgrade reports.
const getStakingRewardsSplits = async (options: FetchOptions, blocks: number[]) => {
  const splits = new Map<number, typeof POST_UPGRADE_SPLIT>();
  const legacyBlocks = blocks.filter((block) => block < SPLIT_UPGRADE_BLOCK);
  let legacySplit: typeof POST_UPGRADE_SPLIT | undefined;
  if (legacyBlocks.length) {
    const api = new sdk.ChainApi({ chain: options.chain, block: Math.min(...legacyBlocks) });
    const split = await api.call({ target: LEGACY_NODES_MANAGER, abi: STAKING_REWARDS_SPLIT_ABI });
    legacySplit = { treasury: BigInt(split.treasury), tnft: BigInt(split.tnft), bnft: BigInt(split.bnft) };
  }
  for (const block of blocks) splits.set(block, block < SPLIT_UPGRADE_BLOCK ? legacySplit! : POST_UPGRADE_SPLIT);
  return splits;
}

// Every leg of a period's core ETH staking rewards comes from the oracle report that drives the
// rebase. LiquidityPool.rebase(int128 accruedRewards, uint128 protocolFees) credits accruedRewards to
// totalValueOutOfLp, which lifts the eETH rate for holders, then mints protocolFees of eETH to
// feeRecipient. EtherFiAdmin._validateProtocolFees names the sum of the two "total rewards", so from
// the 2024-10-07 upgrade on, gross rewards = accruedRewards + protocolFees.
// Before that upgrade the report had no fee field and accruedRewards was only the staker share of
// the gross under EtherFiNodesManager.stakingRewardsSplit(), so it is grossed back up by that split.
// Only the fee leg is logged (ProtocolFeePaid), so accruedRewards is read from the report calldata.
// LiquidityPool https://etherscan.io/address/0x308861A430be4cce5502d0A12724771Fc6DaF216#code
// EtherFiAdmin https://etherscan.io/address/0x0ef8fa4760db8f5cd4d993f3e3416f30f942d705#code
const getEthStakingRewards = async (options: FetchOptions) => {
  // Count each report tx once across both logs: reports before block 20918933 logged no fee. EtherFiAdmin
  // 0x92c27ba5 (blocks 20916930 to 22131381) skipped the rebase on zero accrued rewards but could still
  // pay a fee; the 20% fee cap from block 22131382 rules that out. No ProtocolFeePaid log between
  // blocks 19425000 and 26617057 lacks a Rebase in the same transaction.
  const rebaseLogs = await options.getLogs({
    target: LIQUIDITY_POOL,
    eventAbi: "event Rebase(uint256 totalEthLocked, uint256 totalEEthShares)",
    onlyArgs: false,
  });
  const feeLogs = await options.getLogs({
    target: LIQUIDITY_POOL,
    eventAbi: "event ProtocolFeePaid(uint128 protocolFees)",
    onlyArgs: false,
  });

  const blockByTx = new Map<string, number>();
  const feeByTx = new Map<string, bigint>();
  for (const log of feeLogs) {
    const txHash = reportTxHash(log);
    feeByTx.set(txHash, (feeByTx.get(txHash) ?? 0n) + BigInt(log.args.protocolFees));
    blockByTx.set(txHash, reportBlock(log));
  }

  // one rebase per report, so two in a transaction would make its calldata ambiguous
  const rebaseTxs = new Set<string>();
  for (const log of rebaseLogs) {
    const txHash = reportTxHash(log);
    if (rebaseTxs.has(txHash)) throw new Error(`ether-fi-stake: ${txHash} holds more than one rebase, its oracle report cannot be read from the calldata`);
    rebaseTxs.add(txHash);
    blockByTx.set(txHash, reportBlock(log));
  }

  const txHashes = [...blockByTx.keys()];
  const reportTxs = await getTransactionsWithRetry(options.chain, txHashes);
  const splits = await getStakingRewardsSplits(options, [...new Set(blockByTx.values())]);

  let treasuryRewards = 0n;
  let operatorRewards = 0n;
  let stakerRewards = 0n;
  reportTxs.forEach((tx: any, index: number) => {
    const txHash = txHashes[index];
    if (!tx) throw new Error(`ether-fi-stake: could not load oracle report tx ${txHash}`);
    if (tx.to?.toLowerCase() !== ETHERFI_ADMIN) throw new Error(`ether-fi-stake: rebase in ${txHash} did not come from EtherFiAdmin`);
    const selector = tx.data.slice(0, 10).toLowerCase();
    const hasProtocolFees = ORACLE_REPORT_HAS_PROTOCOL_FEES[selector];
    if (hasProtocolFees === undefined) throw new Error(`ether-fi-stake: oracle report ${txHash} calls unknown EtherFiAdmin selector ${selector}, the OracleReport layout may have changed`);

    const { accruedRewards, protocolFees } = decodeOracleReport(tx.data, hasProtocolFees);
    const fee = feeByTx.get(txHash) ?? 0n;
    // the layouts that carry the fee pin the decode: the word after accruedRewards must be the
    // amount the same transaction logged, so a moved field cannot pass as a plausible number
    if (protocolFees !== null) {
      if (protocolFees !== fee) throw new Error(`ether-fi-stake: oracle report ${txHash} decodes a ${protocolFees} wei protocol fee but logged ${fee} wei, the OracleReport layout moved`);
    } else if (fee > 0n) {
      throw new Error(`ether-fi-stake: oracle report ${txHash} paid a protocol fee on a layout that has no protocolFees field`);
    }

    const split = splits.get(blockByTx.get(txHash)!)!;
    // accruedRewards is the staker leg of the split, the T-NFT plus the B-NFT share. A report that
    // accrued nothing has no gross to split, so the share is only needed when it accrued something.
    const stakerShare = split.tnft + split.bnft;
    if (accruedRewards !== 0n && stakerShare === 0n) throw new Error(`ether-fi-stake: EtherFiNodesManager gives stakers no share of staking rewards at block ${blockByTx.get(txHash)}`);
    const gross = stakerShare === 0n ? 0n : accruedRewards * SPLIT_SCALE / stakerShare;

    stakerRewards += accruedRewards;
    // the treasury leg of the legacy split, 10% of gross, is the 5% to node operators plus the 5%
    // to treasury that EFIP-4 allocates, so half of it is a validator commission and supply side
    // https://github.com/etherfi-protocol/smart-contracts/blob/d43f42ff2a76b672be70f379240d9e8b8bde66bf/proposals/EFIP-4.md
    const legacyProtocolCut = gross * split.treasury / SPLIT_SCALE;
    const legacyOperatorCut = legacyProtocolCut / 2n;
    operatorRewards += legacyOperatorCut;
    treasuryRewards += legacyProtocolCut - legacyOperatorCut;
    if (txHash !== PRE_UPGRADE_FEE_CATCHUP_TX) treasuryRewards += fee;
  });

  return { treasuryRewards, operatorRewards, stakerRewards };
}

const getMiscStakingRevenue = async (options: FetchOptions) => {
  const logs = await options.getLogs({
    target: ADDRESSES.ethereum.EETH, //eETH as WETH
    eventAbi: "event Transfer(address indexed from, address indexed to, uint256 value)",
    topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", null, ethers.zeroPadValue("0x0c83EAe1FE72c390A02E426572854931EefF93BA", 32)],
  });
  const logs2 = await options.getLogs({
    target: EIGEN,
    eventAbi: "event Transfer(address indexed from, address indexed to, uint256 value)",
    topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", null, ethers.zeroPadValue("0x0c83EAe1FE72c390A02E426572854931EefF93BA", 32)],
  });

  // mints are the protocol fee already counted from ProtocolFeePaid; transfers from the redemption manager are counted from Redeemed;
  // 0xfd07 is the treasury UpdatedTreasury named between blocks 20916930 and 21016651, so the 271.82 eETH it forwarded here on
  // 2024-10-31 (block 21087103, tx 0x23395b4fba40e70dc97b8e1015043b72d32334492609f485c17316f27b26f714) is fee mints moving between the protocol's
  // own wallets, already counted on the reports that paid them
  const countedElsewhere = [ethers.ZeroAddress, REDEMPTION_MANAGER.toLowerCase(), "0xfd0718999a120633f783f59821f3b643ab276677"];
  const wethRevenue = logs.reduce((acc: bigint, log: any) => countedElsewhere.includes(log.from.toLowerCase()) ? acc : acc + BigInt(log.value), 0n);
  const eigenRevenue = logs2.reduce((acc: bigint, log: any) => acc + BigInt(log.value), 0n);
  return { wethRevenue, eigenRevenue };
}

const getAdditionalRevenueStreams = async (options: FetchOptions) => {
  // Holders revenue = ETHFI bought by Safe 0x2f5301a3 (the withdrawal-fee recipient above), plus ten monthly off-chain purchases
  // (2024-07 to 2025-04) hardcoded below with no buyer address or tx hash. As of 2026-11-12 the Safe's last ETHFI buy is a CoW fill
  // on 2026-04-01 (0xb236e4a5dd02755313e3bf02dcd1c2b30afe6954d203177648821902e46bbe19), so holders revenue is 0 from 2026-04-02.
  // Do not add the buyers of the programmatic buyback (Snapshot etherfi-dao.eth
  // 0xed61adff5103b4e50be49b28fca8ecbbea9d685141d2d5a34d1d24232ac91891, passed 2026-09-03):
  // Safe 0x43F4ca92F7F378bCdcF1508b866b5B6c47D6408C and EthfiBuyback 0xa7b1d3a045fe9566513f3ecc858469640c88be29.
  // Their ETHFI is bridged to the CashbackDistributor 0x38F2fBb259F042DE3A601E0f7135f768DE08F5A2 on Optimism (the latest fills
  // were still awaiting the bridge on 2026-11-12) and paid out as card, trade and borrow cashback, which fees/etherfi-cash-cards
  // already counts as Fees and SupplySideRevenue at payout. Counting the purchases here too would show the same dollars as both
  // a cashback cost and holder income under the ether.fi parent.
  const query = `
     select
         sum(amount_usd) as revenue_usd
     from (
         select
             amount_usd
         from
         dex_aggregator.trades
         where blockchain = 'ethereum'
         and taker = 0x2f5301a3D59388c509C65f8698f521377D41Fd0F
         -- only trades that buy ETHFI: the wallet also swapped USDC and WETH into USDT, e.g.
         -- 0xad07edc030fda4111845f4903663403bc7452bd51b26d47420cb232ccec5661e, and those are not buybacks
         and token_bought_address = ${ADDRESSES.ethereum.ETHFI}
         and TIME_RANGE

         union all

         select
             amount_usd
         from (
             values
                 ('offchain', cast('2024-07-31' as timestamp), 'ETHFI', 64824.120603, 'USDC', 129000, 129000, 0x, 0x),
                 ('offchain', cast('2024-08-31' as timestamp), 'ETHFI', 83333.3333333, 'USDC', 110000, 110000, 0x, 0x),
                 ('offchain', cast('2024-09-30' as timestamp), 'ETHFI', 48295.4545455, 'USDC', 85000, 85000, 0x, 0x),
                 ('offchain', cast('2024-10-31' as timestamp), 'ETHFI', 81944.4444444, 'USDC', 118000, 118000, 0x, 0x),
                 ('offchain', cast('2024-11-30' as timestamp), 'ETHFI', 68093.385214, 'USDC', 175000, 175000, 0x, 0x),
                 ('offchain', cast('2024-12-31' as timestamp), 'ETHFI', 82949.3087558, 'USDC', 180000, 180000, 0x, 0x),
                 ('offchain', cast('2025-01-31' as timestamp), 'ETHFI', 100000, 'USDC', 165000, 165000, 0x, 0x),
                 ('offchain', cast('2025-02-28' as timestamp), 'ETHFI', 126429.975704, 'USDC', 120000, 120000, 0x, 0x),
                 ('offchain', cast('2025-03-31' as timestamp), 'ETHFI', 181716.860902, 'USDC', 105000, 105000, 0x, 0x),
                 ('offchain', cast('2025-04-30' as timestamp), 'ETHFI', 203245.147522, 'USDC', 120000, 120000, 0x, 0x)
         ) as tmp_table (project, block_time, token_bought_symbol, token_bought_amount, token_sold_symbol, token_sold_amount, amount_usd, taker, tx_hash)
         where block_time >= from_unixtime(${options.startTimestamp})
         and block_time < from_unixtime(${options.endTimestamp})
     )`;

  const result = await queryDuneSql(options, query);
  return { buybacks: Number(result?.[0]?.revenue_usd || 0) };
}

/**
 * EtherFi Staking Revenue Stream Categories:
 *
 * STAKING_REWARDS: Consolidated category including:
 *   - Core ETH staking rewards, split per oracle report (rewards to eETH holders, the report's fee, and
 *     before the 2024-10-07 upgrade the node-operator share of the legacy reward split)
 *   - Eigenlayer restaking rewards from L2 claims (~11% to protocol, rest to stakers)
 *   - Restaking rewards from stETH holdings in restaker contracts (protocol only)
 *   - Lido stETH rebasing rewards (2.5% to protocol, rest to stakers)
 *   - SSV/OBOL rewards for running validators (protocol only)
 *   - Direct token transfers and miscellaneous earnings (protocol only)
 *
 * DEPOSIT_WITHDRAW_FEES: Withdrawal fees from vault operations (protocol only)
 * INSTANT_WITHDRAW_FEES: Exit fee on instant redemptions (treasury part to protocol, rest to stakers)
 * TOKEN_BUY_BACK: ETHFI buybacks benefiting token holders (holders revenue)
 *
 * Note: Different revenue streams have different protocol vs supply side splits
 */
const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const totalSteth = await getTotalSteth(options);

  const { treasuryRewards, operatorRewards, stakerRewards } = await getEthStakingRewards(options);
  const stethFees = await getStethFees(options, totalSteth);
  const stethRevenue = totalSteth * 3.5 / 100 * 0.025 / 365

  // Eigenlayer restaking rewards claimed weekly on Optimism L2
  const optimismApi = new sdk.ChainApi({ chain: 'optimism', timestamp: options.toTimestamp });
  const restakingRewardsEigen = BigInt(await optimismApi.call({
    target: '0xAB7590CeE3Ef1A863E9A5877fBB82D9bE11504da',
    abi: 'function categoryTVL(string _category) view returns (uint256)',
    params: [EIGEN]
  }));
  const eigenFeesTotal = restakingRewardsEigen / BigInt(7); // Convert weekly to daily
  const eigenRevenueShare = restakingRewardsEigen / BigInt(7 * 90) * BigInt(10); // ~11% protocol share
  dailyFees.add(EIGEN, eigenFeesTotal, MetricLabels.EIGEN_STAKING_REWARDS);
  dailyRevenue.add(EIGEN, eigenRevenueShare, MetricLabels.EIGEN_STAKING_REWARDS);
  dailySupplySideRevenue.add(EIGEN, eigenFeesTotal - eigenRevenueShare, MetricLabels.EIGEN_STAKING_REWARDS);

  // SSV token rewards for running SSV-based validators
  const ssvRevenue = await getSsvRevenue(options);
  dailyFees.add(SSV, ssvRevenue, MetricLabels.SSV_STAKING_REWARDS);
  dailyRevenue.add(SSV, ssvRevenue, MetricLabels.SSV_STAKING_REWARDS);

  // OBOL token rewards for running OBOL-based validators
  const obolRevenue = await getObolRevenue(options);
  dailyFees.add(OBOL, obolRevenue, MetricLabels.OBOL_STAKING_REWARDS);
  dailyRevenue.add(OBOL, obolRevenue, MetricLabels.OBOL_STAKING_REWARDS);

  // add withdrawal fees
  const withdrawalFees = await getWithdrawalFees(options);
  dailyFees.add(EETH, withdrawalFees, MetricLabels.WITHDRAW_FEES);
  dailyRevenue.add(EETH, withdrawalFees, MetricLabels.WITHDRAW_FEES);

  // exit fee on instant withdrawals: part to the treasury, the rest burned for eETH holders
  const { toTreasury, toStakers } = await getInstantWithdrawalFees(options);
  dailyFees.add(EETH, toTreasury + toStakers, MetricLabels.INSTANT_WITHDRAW_FEES);
  dailyRevenue.add(EETH, toTreasury, MetricLabels.INSTANT_WITHDRAW_FEES);
  dailySupplySideRevenue.add(EETH, toStakers, MetricLabels.INSTANT_WITHDRAW_FEES_TO_STAKERS);

  const { wethRevenue, eigenRevenue } = await getMiscStakingRevenue(options);
  dailyRevenue.add(EETH, wethRevenue, MetricLabels.EIGEN_STAKING_REWARDS);
  dailyFees.add(EETH, wethRevenue, MetricLabels.EIGEN_STAKING_REWARDS);
  dailyRevenue.add(EIGEN, eigenRevenue, MetricLabels.EIGEN_STAKING_REWARDS);
  dailyFees.add(EIGEN, eigenRevenue, MetricLabels.EIGEN_STAKING_REWARDS);

  const additionalRevenues = await getAdditionalRevenueStreams(options);

  // ether.fi buybacks (counted as holders revenue)
  const dailyHoldersRevenue = options.createBalances();
  if (additionalRevenues.buybacks > 0) {
    dailyHoldersRevenue.addUSDValue(additionalRevenues.buybacks, METRIC.TOKEN_BUY_BACK);
  }

  // stETH holding rewards from Lido rebasing (protocol keeps revenue portion, stakers get fees)
  dailyFees.add(STETH, stethFees + stethRevenue, MetricLabels.stETH_STAKING_REWARDS);
  dailyRevenue.add(STETH, stethRevenue, MetricLabels.stETH_STAKING_REWARDS); // Protocol share (2.5%)
  dailySupplySideRevenue.add(STETH, stethFees, MetricLabels.stETH_STAKING_REWARDS); // Staker share (rebasing rewards)

  // Core ETH staking rewards, split as the period's own oracle reports split them, instead of a flat
  // 10x of the fee mint. That gross-up was wrong in both directions: on 2026-12-10 it booked 135.349
  // eETH of fees against the reports' own 166.904, and on 2024-10-08 it booked 27601.156 against
  // 174.180.
  // accruedRewards is int128 and goes negative on a slashing report (EtherFiAdmin caps a single
  // report's drop at 3 bps of TVL). The sign is kept rather than floored, so a slashing report
  // lowers fees and supply side; allowNegativeValue below covers that case.
  // Before the 2024-10-07 upgrade, EFIP-4's 5% node-operator share of gross rewards is a validator
  // commission, so it is supply side and only the treasury's 5% is revenue.
  dailyFees.add(EETH, treasuryRewards + operatorRewards + stakerRewards, MetricLabels.ETH_STAKING_REWARDS);
  dailyRevenue.add(EETH, treasuryRewards, MetricLabels.ETH_STAKING_REWARDS_TO_TREASURY);
  dailySupplySideRevenue.add(EETH, stakerRewards, MetricLabels.ETH_STAKING_REWARDS_TO_HOLDERS);
  dailySupplySideRevenue.add(EETH, operatorRewards, MetricLabels.ETH_STAKING_REWARDS_TO_OPERATORS);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
  };
};

const adapter: Adapter = {
  version: 1,
  fetch,
  chains: [CHAIN.ETHEREUM],
  dependencies: [Dependencies.DUNE],
  start: '2024-03-13',
  // a slashing report sets a negative accruedRewards, which is a real loss to eETH holders. The flag
  // is adapter-wide, so it also lets a negative through on the stETH and miscellaneous legs
  allowNegativeValue: true,
  methodology: {
    Fees: "Total rewards generated from ether.fi staking services: ETH staking, Eigenlayer restaking, validator operations, plus eETH withdrawal fees",
    Revenue: "Protocol's share of fees including the fee each oracle report charges on ETH staking rewards, the protocol's share of restaking and validator operations rewards, plus the treasury's part of eETH withdrawal fees; the node-operator commission on core ETH staking rewards before the 2024-10-07 upgrade is excluded and counted as supply side",
    ProtocolRevenue: "ether.fi's share of staking, restaking and validator rewards, plus eETH withdrawal fees, all kept by the protocol treasury.",
    SupplySideRevenue: "Portion of fees distributed to stakers, which for core ETH staking is the rewards each oracle report credits to the eETH exchange rate, plus the node-operator commission on reports before the 2024-10-07 upgrade.",
    HoldersRevenue: "ETHFI bought back on the open market by ether.fi's treasury, plus monthly off-chain buybacks from July 2024 to April 2025; excludes ETHFI bought since September 2026 to fund ether.fi Cash cashback, which the ether.fi Cash listing counts as a cost.",
  },
  breakdownMethodology: {
    Fees: {
      [MetricLabels.ETH_STAKING_REWARDS]: 'Core staking rewards include the rewards credited to eETH holders and the fees for the same period, both read from each oracle report. On 2026-12-10 these were 153.369 ETH and 13.535 ETH. Before the 2024-10-07 upgrade the report carried no fee field, so the 10% of gross rewards the EtherFiNodesManager reward split kept outside the staker share stands in for the fee: on 2024-10-06 gross rewards were 172.880 ETH, of which 155.592 ETH went to eETH holders and 17.288 ETH did not.',
      [MetricLabels.EIGEN_STAKING_REWARDS]: 'EigenLayer restaking rewards claimed weekly on Optimism (converted to daily), plus miscellaneous eETH/EIGEN transfers to the protocol treasury, excluding the core protocol fee mint and instant withdrawal fees.',
      [MetricLabels.stETH_STAKING_REWARDS]: 'Lido rebasing rewards accrued on the stETH/wstETH held by the EtherFiRestaker contract.',
      [MetricLabels.SSV_STAKING_REWARDS]: 'SSV token rewards earned for running SSV-based validators.',
      [MetricLabels.OBOL_STAKING_REWARDS]: 'OBOL token rewards earned for running Obol-based validators.',
      [MetricLabels.WITHDRAW_FEES]: 'Fees charged on eETH withdrawals, tracked as eETH transfers from the withdrawal queue to the treasury.',
      [MetricLabels.INSTANT_WITHDRAW_FEES]: 'Exit fees users pay on instant withdrawals through the redemption manager, treasury and staker parts together.',
    },
    Revenue: {
      [MetricLabels.ETH_STAKING_REWARDS_TO_TREASURY]: 'The fee each oracle report charges on core ETH staking rewards and mints as eETH to the fee recipient. On 2026-12-10 that was 13.535 ETH against 153.369 ETH credited to eETH holders. Before the 2024-10-07 upgrade the report carried no fee. The legacy EtherFiNodesManager reward split kept 10% of gross outside the staker share, and EFIP-4 allocates half of that to the treasury and half to node operators, so only 5% of gross is revenue: on 2024-10-06 that was 8.644 ETH out of 172.880 ETH. We count it as rewards accrue and exclude the 2,752.554 eETH catch-up mint on 2024-10-08 to avoid double counting.',
      [MetricLabels.EIGEN_STAKING_REWARDS]: 'Protocol keeps ~11% of EigenLayer restaking rewards, plus miscellaneous eETH/EIGEN transfers to the protocol treasury, excluding the core protocol fee mint and instant withdrawal fees.',
      [MetricLabels.stETH_STAKING_REWARDS]: 'Protocol keeps a 2.5% share of the stETH staking rewards.',
      [MetricLabels.SSV_STAKING_REWARDS]: 'SSV validator rewards are retained by the protocol.',
      [MetricLabels.OBOL_STAKING_REWARDS]: 'OBOL validator rewards are retained by the protocol.',
      [MetricLabels.WITHDRAW_FEES]: 'eETH withdrawal fees are retained by the protocol.',
      [MetricLabels.INSTANT_WITHDRAW_FEES]: 'Part of instant withdrawal fees sent to the treasury.',
    },
    SupplySideRevenue: {
      [MetricLabels.ETH_STAKING_REWARDS_TO_HOLDERS]: 'The core ETH staking rewards each oracle report credits to the eETH exchange rate, which is everything left after the fee for that report. On 2026-12-10 that was 153.369 ETH out of 166.904 ETH.',
      [MetricLabels.ETH_STAKING_REWARDS_TO_OPERATORS]: 'The node-operator commission on core ETH staking rewards before the 2024-10-07 upgrade. EFIP-4 allocates 5% of gross rewards to node operators, half of the 10% the legacy EtherFiNodesManager reward split kept outside the staker share. On 2024-10-06 that was 8.644 ETH out of 172.880 ETH. From the upgrade on, each report charges one fee that varies by report and does not separate the node-operator part, so the whole fee stays revenue and this is zero from 2024-10-08.',
      [MetricLabels.EIGEN_STAKING_REWARDS]: 'The ~89% of EigenLayer restaking rewards distributed to stakers.',
      [MetricLabels.stETH_STAKING_REWARDS]: 'stETH rebasing rewards passed on to stakers (everything above the 2.5% protocol share).',
      [MetricLabels.INSTANT_WITHDRAW_FEES_TO_STAKERS]: 'Part of instant withdrawal fees burned as eETH shares, which raises the rate for the remaining eETH holders.',
    },
    HoldersRevenue: {
      [METRIC.TOKEN_BUY_BACK]: 'ETHFI bought on the open market by ether.fi\'s treasury, plus monthly off-chain buybacks from July 2024 to April 2025; excludes ETHFI bought since September 2026 for ether.fi Cash cashback.',
    },
  }
};

export default adapter;
