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
// Before this block (2024-10-07) oracle reports carried only the stakers' 90% of rewards and no protocol fee.
const PROTOCOL_FEE_UPGRADE_BLOCK = 20916919;
// Paid the 10% accumulated before the upgrade in one mint, already counted daily as it accrued:
// https://etherscan.io/tx/0x6325f7044e039e22c9725687ea081549dde8901e1f35f83895b9f95cd1208c04
const FEE_CATCH_UP_BLOCK = 20921808;
// Protocol treasury in October 2024, its transfers to the current treasury are fees already counted when minted.
const FORMER_TREASURY = "0xfd0718999a120633f783f59821f3b643ab276677";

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

// EtherFiAdmin.executeTasks(OracleReport report, ...): the first word is the offset of the report, whose 6th and 7th fields
// are accruedRewards and protocolFees. https://etherscan.io/address/0x0ef8fa4760db8f5cd4d993f3e3416f30f942d705#code
const decodeOracleReport = (calldata: string) => {
  const word = (index: number) => BigInt(`0x${calldata.slice(10 + index * 64, 74 + index * 64)}`);
  const reportStart = Number(word(0)) / 32;
  return {
    accruedRewards: BigInt.asIntN(128, word(reportStart + 5)),
    protocolFees: word(reportStart + 6),
  };
}

const getEthStakingRewards = async (options: FetchOptions) => {
  const rebaseLogs = await options.getLogs({
    target: LIQUIDITY_POOL,
    eventAbi: "event Rebase(uint256 totalEthLocked, uint256 totalEEthShares)",
    entireLog: true,
    parseLog: true,
  });
  const feeLogs = await options.getLogs({
    target: LIQUIDITY_POOL,
    eventAbi: "event ProtocolFeePaid(uint128 protocolFees)",
  });
  const reportTxs = await getTransactionsWithRetry(options.chain, rebaseLogs.map((log: any) => log.transactionHash));

  let stakerRewards = 0n;
  let protocolCut = 0n;
  let reportedFees = 0n;
  rebaseLogs.forEach(({ transactionHash, blockNumber }: any, index: number) => {
    const reportTx = reportTxs[index];
    if (!reportTx) throw new Error(`ether-fi-stake: oracle report tx ${transactionHash} not found`);
    const { accruedRewards, protocolFees } = decodeOracleReport(reportTx.data);
    stakerRewards += accruedRewards;

    if (Number(blockNumber) < PROTOCOL_FEE_UPGRADE_BLOCK) {
      protocolCut += accruedRewards / 9n;
      return;
    }
    reportedFees += protocolFees;
    if (Number(blockNumber) !== FEE_CATCH_UP_BLOCK) protocolCut += protocolFees;
  });

  const paidFees = feeLogs.reduce((acc: bigint, log: any) => acc + BigInt(log.protocolFees), 0n);
  if (reportedFees !== paidFees) throw new Error(`ether-fi-stake: oracle reports show ${reportedFees} wei of fees but ${paidFees} wei was paid, the report layout may have changed`);

  // EFIP-4 splits the protocol's cut equally between node operators and the treasury
  // https://github.com/etherfi-protocol/smart-contracts/blob/d43f42ff2a76b672be70f379240d9e8b8bde66bf/proposals/EFIP-4.md
  const operatorRewards = protocolCut / 2n;
  return { stakerRewards, operatorRewards, treasuryRewards: protocolCut - operatorRewards };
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

  // mints are the protocol fee already counted from ProtocolFeePaid; transfers from the redemption manager are counted from Redeemed
  const countedElsewhere = [ethers.ZeroAddress, REDEMPTION_MANAGER.toLowerCase(), FORMER_TREASURY];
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
 *   - Core ETH staking rewards (~90% to stakers, rest split equally between node operators and the protocol)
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

  // Core ETH staking rewards from oracle reports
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
  allowNegativeValue: true, // validator slashing makes an oracle report's staking rewards negative
  methodology: {
    Fees: "Total rewards generated from ether.fi staking services: ETH staking, Eigenlayer restaking, validator operations, plus eETH withdrawal fees",
    Revenue: "Protocol's share of fees including its half of the ~10% cut on ETH staking rewards, its share of restaking and validator operations rewards, plus the treasury's part of eETH withdrawal fees; excludes the half of the staking cut owed to node operators.",
    ProtocolRevenue: "ether.fi's share of staking, restaking and validator rewards, plus eETH withdrawal fees, all kept by the protocol treasury.",
    SupplySideRevenue: "Staking and restaking rewards passed on to eETH holders, the node operators' half of the ~10% cut on ETH staking rewards, and the part of instant withdrawal fees that goes to eETH holders.",
    HoldersRevenue: "ETHFI bought back on the open market by ether.fi's treasury, plus monthly off-chain buybacks from July 2024 to April 2025; excludes ETHFI bought since September 2026 to fund ether.fi Cash cashback, which the ether.fi Cash listing counts as a cost.",
  },
  breakdownMethodology: {
    Fees: {
      [MetricLabels.ETH_STAKING_REWARDS]: 'All rewards earned by ether.fi validators on staked ETH, before the ~10% cut for node operators and the treasury.',
      [MetricLabels.EIGEN_STAKING_REWARDS]: 'EigenLayer restaking rewards claimed weekly on Optimism (converted to daily), plus miscellaneous eETH/EIGEN transfers to the protocol treasury, excluding the core protocol fee mint and instant withdrawal fees.',
      [MetricLabels.stETH_STAKING_REWARDS]: 'Lido rebasing rewards accrued on the stETH/wstETH held by the EtherFiRestaker contract.',
      [MetricLabels.SSV_STAKING_REWARDS]: 'SSV token rewards earned for running SSV-based validators.',
      [MetricLabels.OBOL_STAKING_REWARDS]: 'OBOL token rewards earned for running Obol-based validators.',
      [MetricLabels.WITHDRAW_FEES]: 'Fees charged on eETH withdrawals, tracked as eETH transfers from the withdrawal queue to the treasury.',
      [MetricLabels.INSTANT_WITHDRAW_FEES]: 'Exit fees users pay on instant withdrawals through the redemption manager, treasury and staker parts together.',
    },
    Revenue: {
      [MetricLabels.ETH_STAKING_REWARDS_TO_TREASURY]: 'The treasury\'s half of the ~10% cut on ETH staking rewards; the cut built up before October 2024 is counted on the days it was earned, not when it was paid out on 2024-10-08.',
      [MetricLabels.EIGEN_STAKING_REWARDS]: 'Protocol keeps ~11% of EigenLayer restaking rewards, plus miscellaneous eETH/EIGEN transfers to the protocol treasury, excluding the core protocol fee mint and instant withdrawal fees.',
      [MetricLabels.stETH_STAKING_REWARDS]: 'Protocol keeps a 2.5% share of the stETH staking rewards.',
      [MetricLabels.SSV_STAKING_REWARDS]: 'SSV validator rewards are retained by the protocol.',
      [MetricLabels.OBOL_STAKING_REWARDS]: 'OBOL validator rewards are retained by the protocol.',
      [MetricLabels.WITHDRAW_FEES]: 'eETH withdrawal fees are retained by the protocol.',
      [MetricLabels.INSTANT_WITHDRAW_FEES]: 'Part of instant withdrawal fees sent to the treasury.',
    },
    SupplySideRevenue: {
      [MetricLabels.ETH_STAKING_REWARDS_TO_HOLDERS]: 'The ~90% of ETH staking rewards that raises the value of eETH for its holders.',
      [MetricLabels.ETH_STAKING_REWARDS_TO_OPERATORS]: 'The node operators\' half of the ~10% cut on ETH staking rewards, paid for running the validators.',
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
