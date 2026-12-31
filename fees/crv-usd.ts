import { ChainApi } from "@defillama/sdk";
import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getLlammaLiquidations } from "../helpers/curve/liquidations";
import { METRIC } from "../helpers/metrics";

type ChainConfig = {
  factory: string;
  feeSplitter: string;
  feeSplitterStartBlock: number;
  feeAllocatorStartBlock: number;
  daoFeeCollector: string;
  crvusd: string;
};

export const config: Record<string, ChainConfig> = {
  [CHAIN.ETHEREUM]: {
    factory: '0xC9332fdCB1C491Dcc683bAe86Fe3cb70360738BC',
    feeSplitter: '0x2dFd89449faff8a532790667bAb21cF733C064F2', // fee splitter sends crvusd revenue to scrvusd
    feeSplitterStartBlock: 20922363,
    feeAllocatorStartBlock: 22795776,  // Fee allocator voted in servce on June 27, 2025
                                       // send 10% to treasury
                                       // https://etherscan.io/tx/0xd38160744c06ae16d6edde5c444294e7e16db9a4d9f0631dc8599076c12685fd
    daoFeeCollector: '0xa2Bcd1a4Efbd04B63cd03f5aFf2561106EBCCe00',
    crvusd: ADDRESSES.ethereum.CRVUSD,
  },
};

const LABELS = {
  BorrowInterest: 'crvUSD Borrow Interest',
  ManagementFees: 'crvUSD Management Fees',
  StakingRewards: 'crvUSD Rewards To scrvUSD Stakers',
  TreasuryFees: 'crvUSD Fees To Treasury',
  veCRVHoldersRevenue: 'crvUSD Fees To veCRV Holders',
  AmmSwapFees: 'crvUSD AMM Swap Fees',
  AmmSwapFeesToBorrowers: 'crvUSD AMM Swap Fees To Borrowers',
  LiquidationFees: METRIC.LIQUIDATION_FEES,
  LiquidationFeesToLiquidators: 'Liquidation Fees To Liquidators',
}

const fetch = async (options: FetchOptions) => {
  const { createBalances, getLogs, fromApi, toApi, chain, getFromBlock, getToBlock } = options;

  const chainConfig = config[chain];
  if (!chainConfig) throw new Error(`Chain ${chain} not supported`);

  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();
  const dailyHoldersRevenue = createBalances();

  const fromBlock = await getFromBlock();
  const toBlock = await getToBlock();

  // Get all controllers and AMMs dynamically from factory
  const controllers: string[] = await fromApi.fetchList({ target: chainConfig.factory, lengthAbi: 'n_collaterals', itemAbi: 'controllers' });
  const amms: string[] = await fromApi.fetchList({ target: chainConfig.factory, lengthAbi: 'n_collaterals', itemAbi: 'amms' });

  // check if we're before or after FeeSplitter deployment
  // https://etherscan.io/tx/0x19d099a74fd61daa11073aa182bc61b2e8dcaebe3f8db81fbdc0ebf2613a0735
  const useFeeSplitter = toBlock >= chainConfig.feeSplitterStartBlock;

  if (useFeeSplitter) {
    // after Oct-08-2024:track transfers from FeeSplitter contract
    const feeSplitterPadded = '0x' + chainConfig.feeSplitter.slice(2).toLowerCase().padStart(64, '0');

    const transferLogs = await getLogs({
      target: chainConfig.crvusd,
      eventAbi: 'event Transfer(address indexed from, address indexed to, uint256 value)',
      topics: [
        '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
        feeSplitterPadded, // from = FeeSplitter
      ],
      fromBlock,
      toBlock,
    });


    for (const log of transferLogs) {
      if (log.from.toLowerCase() === chainConfig.feeSplitter.toLowerCase()) {
        dailyFees.add(chainConfig.crvusd, log.value, LABELS.BorrowInterest);

        // Only DAO collector portion is token holder revenue
        if (log.to.toLowerCase() === chainConfig.daoFeeCollector.toLowerCase()) {
          dailyRevenue.add(chainConfig.crvusd, log.value, LABELS.BorrowInterest);

          // After June 2025: 10% goes to treasury, 90% to veCRV holders
          if (toBlock >= chainConfig.feeAllocatorStartBlock) {
            dailyProtocolRevenue.add(chainConfig.crvusd, BigInt(log.value) * 1n / 10n, LABELS.TreasuryFees);
            dailyHoldersRevenue.add(chainConfig.crvusd, BigInt(log.value) * 9n / 10n, LABELS.veCRVHoldersRevenue);
          } else {
            dailyHoldersRevenue.add(chainConfig.crvusd, log.value, LABELS.veCRVHoldersRevenue);
          }

        }
      }
    }
  } else {
    // Before Oct-08-2024: feetch fee collect events
    await Promise.all(controllers.map(async controller => {
      const logs = await getLogs({
        target: controller,
        eventAbi: 'event CollectFees(uint256 amount, uint256 new_supply)',
        fromBlock,
        toBlock,
      });
      logs.forEach((log: any) => {
        dailyFees.add(chainConfig.crvusd, log.amount, LABELS.BorrowInterest);
        dailyRevenue.add(chainConfig.crvusd, log.amount, LABELS.BorrowInterest);
      });

      const feesStart = await fromApi.call({ target: controller, abi: "uint256:admin_fees" });
      const feesEnd = await toApi.call({ target: controller, abi: "uint256:admin_fees" });
      if (BigInt(feesEnd) > BigInt(feesStart)) {
        dailyFees.add(chainConfig.crvusd, feesEnd - feesStart, LABELS.ManagementFees);
        dailyRevenue.add(chainConfig.crvusd, feesEnd - feesStart, LABELS.ManagementFees);
        
        // Before FeeSplitter, all fees went to token holders
        dailyHoldersRevenue.add(chainConfig.crvusd, feesEnd - feesStart, LABELS.veCRVHoldersRevenue);
      }
    }));
  }
  
  const tempBalance = dailyFees.clone();
  tempBalance.subtract(dailyRevenue);

  const dailySupplySideRevenue = createBalances();
  dailySupplySideRevenue.addBalances(tempBalance, LABELS.StakingRewards);

  // added after the split above, as swap fees stay with the borrowers and not with scrvUSD stakers (admin_fee is at most 1e-18)
  const ammFees = await toApi.multiCall({ abi: "uint256:fee", calls: amms });
  const swapLogs = await getLogs({
    targets: amms,
    eventAbi: 'event TokenExchange(address indexed buyer, uint256 sold_id, uint256 tokens_sold, uint256 bought_id, uint256 tokens_bought)',
    fromBlock,
    toBlock,
    flatten: false,
  });

  swapLogs.forEach((logs: any[], i: number) => {
    const fee = Number(ammFees[i]) / 1e18;
    for (const log of logs) {
      // coin 0 is crvUSD; a fee paid in collateral is valued at the swap's own price, as sfrxETH has days without a price
      const swapFee = Number(log.sold_id) === 0
        ? Number(log.tokens_sold) * fee
        : Number(log.tokens_bought) * fee / (1 - fee);
      dailyFees.add(chainConfig.crvusd, swapFee, LABELS.AmmSwapFees);
      dailySupplySideRevenue.add(chainConfig.crvusd, swapFee, LABELS.AmmSwapFeesToBorrowers);
    }
  });

  // no fixed penalty: the liquidator repays the debt and takes the position, so the borrower loses what it is worth above the debt
  const liquidations = await getLlammaLiquidations(options, controllers);
  const collaterals: string[] = await fromApi.fetchList({ target: chainConfig.factory, lengthAbi: 'n_collaterals', itemAbi: 'collaterals' });
  const decimals = await toApi.multiCall({ abi: 'erc20:decimals', calls: collaterals });
  for (const [i, logs] of liquidations.entries()) {
    for (const { args, blockNumber } of logs) {
      // the AMM's own price at that block, as prices move fast during liquidations and sfrxETH has days without a price
      const price = await new ChainApi({ chain, block: blockNumber }).call({ target: amms[i], abi: 'uint256:price_oracle' });
      const collateralValue = BigInt(args.collateral_received) * BigInt(price) / 10n ** BigInt(decimals[i]);
      const loss = collateralValue + BigInt(args.stablecoin_received) - BigInt(args.debt);
      if (loss <= 0n) continue; // worth less than the debt: nothing left to lose
      dailyFees.add(chainConfig.crvusd, loss, LABELS.LiquidationFees);
      dailySupplySideRevenue.add(chainConfig.crvusd, loss, LABELS.LiquidationFeesToLiquidators);
    }
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
  };
};

const adapter: SimpleAdapter = {
  note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2023-05-15',
  methodology: {
    Fees: 'All borrow interest paid by borrowers, plus swap fees from the LLAMMA liquidation AMMs, without the higher fee charged after a fast price move, plus what borrowers lose to liquidators in hard liquidations. Loans closed by their own borrower are not counted.',
    Revenue: 'All borrow interest go to protocol treasury + veCRV holders.',
    ProtocolRevenue: 'Revenue share to protocol treasury.',
    HoldersRevenue: 'Revenue share to veCRV holders.',
    SupplySideRevenue: 'Revenue share to scrvUSD stakers, plus AMM swap fees, which go to borrowers, plus liquidation fees, which go to liquidators.',
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.BorrowInterest]: 'Borrow interest fees collected and distributed through the FeeSplitter contract (post Oct 2024) and from controller contracts via CollectFees events (pre FeeSplitter).',
      [LABELS.ManagementFees]: 'Uncollected admin fees accrued in controller contracts between start and end of the period.',
      [LABELS.AmmSwapFees]: 'Swap fees paid by traders in the LLAMMA liquidation AMMs, at the fee set in each AMM contract. The higher fee charged after a fast price move is not counted.',
      [LABELS.LiquidationFees]: 'What borrowers lose in hard liquidations: the value of the position that the liquidator takes, above the debt repaid for it. Loans closed by their own borrower are not counted.',
    },
    Revenue: {
      [LABELS.BorrowInterest]: 'Borrow interest fees collected and distributed through the FeeSplitter contract (post Oct 2024) and from controller contracts via CollectFees events (pre FeeSplitter).',
      [LABELS.ManagementFees]: 'Uncollected admin fees accrued in controller contracts between start and end of the period.',
    },
    SupplySideRevenue: {
      [LABELS.StakingRewards]: 'Revenue share to scrvUSD stakers.',
      [LABELS.AmmSwapFeesToBorrowers]: 'AMM swap fees, which stay in the AMM for the borrowers whose collateral is in it.',
      [LABELS.LiquidationFeesToLiquidators]: 'What borrowers lose in hard liquidations, kept by the liquidators.',
    },
    HoldersRevenue: {
      [LABELS.veCRVHoldersRevenue]: 'Revenue share to veCRV holders.',
    },
  }
};

export default adapter;
