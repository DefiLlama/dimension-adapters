import ADDRESSES from '../helpers/coreAssets.json'
import { Adapter, Dependencies, FetchOptions, FetchResultFees } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";
import { METRIC } from '../helpers/metrics';
import { Interface } from 'ethers';

const ONCHAIN_START = 1796688000; // 2026-12-08 UTC, the final Dune day was incomplete.
// https://docs.gains.trade/what-is-gains-network/contract-addresses
const DIAMONDS: Record<string, string> = {
  [CHAIN.POLYGON]: '0x209A9A01980377916851af2cA075C2b170452018',
  [CHAIN.ARBITRUM]: '0xFF162c694eAA571f685030649814282eA457f169',
  [CHAIN.BASE]: '0x6cD5aC19a07518A8092eEFfDA4f1174C72704eeb',
  [CHAIN.APECHAIN]: '0x2BE5D7058AdBa14Bc38E4A83E94A81f7491b0163',
  [CHAIN.MEGAETH]: '0x2D5B1ba6E2093a5b927Fe5bF8C049B107de31eaF',
};

const tradeFees = {
  GovFeeCharged: { label: METRIC.PROTOCOL_FEES, recipient: 'protocol' },
  GnsOtcFeeCharged: { label: METRIC.STAKING_REWARDS, recipient: 'holders' },
  GTokenFeeCharged: { label: METRIC.LP_FEES, recipient: 'suppliers' },
  GTokenOcFeeCharged: { label: METRIC.LP_FEES, recipient: 'suppliers' },
  ReferralFeeCharged: { label: 'Referral Fees', recipient: 'suppliers' },
  TriggerFeeCharged: { label: METRIC.OPERATORS_FEES, recipient: 'suppliers' },
} as const;

const holdingFees = '(int256 fundingFeeCollateral, uint256 borrowingFeeCollateral, uint256 borrowingFeeCollateral_old, int256 totalFeeCollateral)';
const feeEvents = new Interface([
  ...Object.keys(tradeFees).map(name => `event ${name}(address indexed trader, uint8 indexed collateralIndex, uint256 amountCollateral)`),
  'event BorrowingFeeCharged(address indexed trader, uint32 indexed index, uint8 indexed collateralIndex, uint256 amountCollateral)',
  `event HoldingFeesChargedOnTrade(uint8 indexed collateralIndex, address indexed trader, uint32 indexed index, uint64 currentPairPrice, ${holdingFees} tradeHoldingFees, uint256 availableCollateralInDiamond, uint256 amountSentToVaultCollateral, uint256 newRealizedTradingFeesCollateral, int256 newRealizedPnlCollateral)`,
  `event HoldingFeesRealizedOnTrade(uint8 indexed collateralIndex, address indexed trader, uint32 indexed index, uint64 currentPairPrice, ${holdingFees} tradeHoldingFees, int256 newRealizedPnlCollateral)`,
]);
const feeTopics: string[] = [];
feeEvents.forEachEvent(event => feeTopics.push(event.topicHash));
const getCollaterals = 'function getCollaterals() view returns ((address collateral, bool isActive, uint88 __placeholder, uint128 precision, uint128 precisionDelta)[])';

interface IStats {
  unix_ts: number;
  day: string;
  blockchain: string;
  daily_volume: number;

  // Fees
  project_fund: number;
  dev_fund: number; // deprecated; only used for older entries
  referral: number;
  nft_bots: number;
  all_fees: number;
  borrowing_fee: number;
  rollover_fee: number;
  cumul_fees: number; // all time chain fees

  // gTokens
  dai_stakers: number;
  usdc_stakers: number;
  weth_stakers: number;
  usdm_stakers: number;
  btcusd_stakers: number;
  ggns_stakers: number;

  // GNS staking
  gns_stakers: number;
}

// Prefetch function that will run once before any fetch calls
const prefetch = async (options: FetchOptions) => {
  if (options.startTimestamp >= ONCHAIN_START) return;
  return queryDuneSql(options, `select
      *
    from
      dune.gains.result_g_trade_stats_defi_llama
    where
      day >= from_unixtime(${options.startTimestamp})
      AND day < from_unixtime(${options.endTimestamp})`);
};

const fetch = async (options: FetchOptions): Promise<FetchResultFees> => {
  if (options.startTimestamp >= ONCHAIN_START) return fetchOnchain(options);
  if (options.chain === CHAIN.APECHAIN) return fetchApechain(options);

  const stats: IStats[] = options.preFetchedResults || [];
  if (!stats.some((stat) => stat.unix_ts === options.startOfDay)) throw new Error(`gains-network: the dune stats table has no rows for ${options.dateString} yet`);
  const chainStat = stats.find((stat) => stat.unix_ts === options.startOfDay && stat.blockchain === options.chain);
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  if (chainStat) {
    dailyRevenue.addUSDValue(chainStat.dev_fund + chainStat.project_fund, METRIC.PROTOCOL_FEES);
    dailyRevenue.addUSDValue(chainStat.gns_stakers, METRIC.STAKING_REWARDS);
    dailyHoldersRevenue.addUSDValue(chainStat.gns_stakers, METRIC.STAKING_REWARDS);
    dailySupplySideRevenue.addUSDValue(
      chainStat.dai_stakers + chainStat.usdc_stakers + chainStat.weth_stakers + chainStat.usdm_stakers + chainStat.btcusd_stakers + chainStat.ggns_stakers,
      METRIC.LP_FEES
    );
    dailySupplySideRevenue.addUSDValue(chainStat.referral, 'Referral Fees');
    dailySupplySideRevenue.addUSDValue(chainStat.nft_bots, METRIC.OPERATORS_FEES);
    dailySupplySideRevenue.addUSDValue(chainStat.borrowing_fee, 'Borrowing Fees');
  }
  dailyFees.addBalances(dailyRevenue);
  dailyFees.addBalances(dailySupplySideRevenue);

  return {
    dailyFees,
    dailyRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const fetchOnchain = async (options: FetchOptions): Promise<FetchResultFees> => {
  const { chain, createBalances, getLogs, toApi } = options;
  const diamond = DIAMONDS[chain];
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyHoldersRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  const logs = await getLogs({ target: diamond, topics: [feeTopics] as any, onlyArgs: false });
  if (logs.length > 0) {
    const collaterals: { collateral: string }[] = await toApi.call({ target: diamond, abi: getCollaterals });
    for (const log of logs) {
      const event = feeEvents.parseLog(log);
      if (!event) throw new Error(`gains-network: unexpected fee event on ${chain}`);
      const { collateralIndex, amountCollateral, tradeHoldingFees } = event.args;
      const collateral = collaterals[Number(collateralIndex) - 1]?.collateral;
      if (!collateral) throw new Error(`gains-network: unknown collateral ${collateralIndex} on ${chain}`);

      const fee = tradeFees[event.name as keyof typeof tradeFees];
      // Funding moves between traders. The two borrowing components go to vaults.
      const amount = tradeHoldingFees
        ? tradeHoldingFees.borrowingFeeCollateral + tradeHoldingFees.borrowingFeeCollateral_old
        : amountCollateral;
      const label = fee?.label ?? 'Borrowing Fees';
      dailyFees.add(collateral, amount, label);
      if (fee?.recipient === 'holders') dailyHoldersRevenue.add(collateral, amount, label);
      if (fee?.recipient === 'protocol' || fee?.recipient === 'holders') {
        dailyRevenue.add(collateral, amount, label);
      } else {
        dailySupplySideRevenue.add(collateral, amount, label);
      }
    }
  }

  return { dailyFees, dailyRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const fetchApechain = async ({ createBalances, getLogs }: FetchOptions): Promise<FetchResultFees> => {
  // Dune does not currently support Apechain. Using events until support is added.
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyHoldersRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();
  const DIAMOND = DIAMONDS[CHAIN.APECHAIN];
  const APE = ADDRESSES.apechain.WAPE; // wAPE

  const [govFee, referralFee, triggerFee, stakingFee, gTokenFee, borrowingFee]: any = await Promise.all(
    [
      "event GovFeeCharged(address indexed trader, uint8 indexed collateralIndex, uint256 amountCollateral)",
      "event ReferralFeeCharged(address indexed trader, uint8 indexed collateralIndex, uint256 amountCollateral)",
      "event TriggerFeeCharged(address indexed trader, uint8 indexed collateralIndex, uint256 amountCollateral)",
      "event GnsOtcFeeCharged(address indexed trader, uint8 indexed collateralIndex, uint256 amountCollateral)",
      "event GTokenFeeCharged(address indexed trader, uint8 indexed collateralIndex, uint256 amountCollateral)",
      "event BorrowingFeeCharged(address indexed trader, uint32 indexed index, uint8 indexed collateralIndex, uint256 amountCollateral)",
    ].map((eventAbi) => getLogs({ target: DIAMOND, eventAbi }))
  );

  govFee.forEach((i: any) => dailyFees.add(APE, i.amountCollateral, METRIC.PROTOCOL_FEES));
  referralFee.forEach((i: any) => dailyFees.add(APE, i.amountCollateral, 'Referral Fees'));
  triggerFee.forEach((i: any) => dailyFees.add(APE, i.amountCollateral, METRIC.OPERATORS_FEES));
  stakingFee.forEach((i: any) => dailyFees.add(APE, i.amountCollateral, METRIC.STAKING_REWARDS));
  gTokenFee.forEach((i: any) => dailyFees.add(APE, i.amountCollateral, METRIC.LP_FEES));
  borrowingFee.forEach((i: any) => dailyFees.add(APE, i.amountCollateral, 'Borrowing Fees'));

  govFee.forEach((i: any) => dailyRevenue.add(APE, i.amountCollateral, METRIC.PROTOCOL_FEES));
  stakingFee.forEach((i: any) => dailyRevenue.add(APE, i.amountCollateral, METRIC.STAKING_REWARDS));

  stakingFee.forEach((i: any) => dailyHoldersRevenue.add(APE, i.amountCollateral, METRIC.STAKING_REWARDS));

  gTokenFee.forEach((i: any) => dailySupplySideRevenue.add(APE, i.amountCollateral, METRIC.LP_FEES));
  referralFee.forEach((i: any) => dailySupplySideRevenue.add(APE, i.amountCollateral, 'Referral Fees'));
  triggerFee.forEach((i: any) => dailySupplySideRevenue.add(APE, i.amountCollateral, METRIC.OPERATORS_FEES));
  borrowingFee.forEach((i: any) => dailySupplySideRevenue.add(APE, i.amountCollateral, 'Borrowing Fees'));

  return { dailyFees, dailyRevenue, dailyHoldersRevenue, dailySupplySideRevenue };
};

const adapter: Adapter = {
  version: 1, // The historical Dune source returns daily rows.
  adapter: {
    [CHAIN.POLYGON]: {
      fetch,
      start: "2022-06-03",
    },
    [CHAIN.ARBITRUM]: {
      fetch,
      start: "2022-12-30",
    },
    [CHAIN.BASE]: {
      fetch,
      start: "2024-09-26",
    },
    [CHAIN.APECHAIN]: {
      fetch,
      start: "2024-11-19",
    },
    [CHAIN.MEGAETH]: {
      fetch,
      start: "2026-02-09",
    },
  },
  prefetch: prefetch,
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Fees: 'Trading fees and realized borrowing fees paid by users.',
    Revenue: 'Share of trading fees to protocol and token holders.',
    SupplySideRevenue: 'Share of trading fees to LPs.',
    HoldersRevenue: 'Share of revenue to buy back and burn GNS tokens.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.PROTOCOL_FEES]: "Fees charged for protocol governance and development fund",
      [METRIC.OPERATORS_FEES]: "Fees paid to bots that execute limit orders and liquidations",
      [METRIC.STAKING_REWARDS]: "Portion of trading fees distributed to GNS token stakers",
      'Referral Fees': "Trading fees distributed to referrers who onboard new traders",
      [METRIC.LP_FEES]: "Fees earned by gToken vault depositors who provide trading liquidity",
      'Borrowing Fees': "Fees charged to traders for maintaining open leveraged positions",
    },
    Revenue: {
      [METRIC.PROTOCOL_FEES]: "Share of fees going to protocol treasury and development fund",
      [METRIC.STAKING_REWARDS]: "Share of fees distributed to GNS token stakers",
    },
    HoldersRevenue: {
      [METRIC.STAKING_REWARDS]: "Fees distributed to GNS token stakers",
    },
    SupplySideRevenue: {
      [METRIC.LP_FEES]: "Fees distributed to gToken vault depositors",
      'Referral Fees': "Fees distributed to referrers",
      [METRIC.OPERATORS_FEES]: "Fees distributed to trigger bots",
      'Borrowing Fees': "Borrowing fees distributed to liquidity providers",
    },
  },
};

export default adapter;
