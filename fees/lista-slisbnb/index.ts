import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getPositionedLogArgs } from "../../helpers/logs";
import { ChainApi } from "@defillama/sdk";
import ADDRESSES from "../../helpers/coreAssets.json";

/**
 * Fetches data from Lista DAO
 * @doc https://listaorg.notion.site/Profit-cfd754931df449eaa9a207e38d3e0a54
 * @test npx ts-node --transpile-only cli/testAdapter.ts fees lista-slisbnb
 *
 * @treasury
 * https://bscscan.com/address/0x8d388136d578dcd791d081c6042284ced6d9b0c6#tokentxns
 * https://bscscan.com/address/0x34b504a5cf0ff41f8a480580533b6dda687fa3da#tokentxns
 */

const ListaStakeManagerAddress = "0x1adB950d8bB3dA4bE104211D5AB038628e477fE6";

// ListaStakeManager.compoundRewards() runs once a day: it books the BSC staking rewards earned by the
// pool (totalProfit), takes fee = max(totalProfit * synFee, totalDelegated * annualRate / 365) as the
// protocol commission (minted as slisBNB to revenuePool) and emits RewardsCompounded(fee) in BNB.
//
// The commission is read from this event rather than inferred from the slisBNB exchange-rate move,
// because the rate also rises for two reasons that are not staking rewards and carry no fee:
// (1) the validator-commission refund that RefundCommission deposits and compoundRewards burns back to
//     holders day by day, and
// (2) rewards accrued on shares awaiting withdrawal, which ClaimUndelegatedFrom leaves with the
//     remaining holders.
// Inferring from the rate overstated Revenue by ~3.5% in Aug-2026 versus the fee actually minted.
const REWARDS_COMPOUNDED = "event RewardsCompounded(uint256 _amount)";
const LISTA_STAKE_MANAGER_UPGRADE_BLOCK = 38738901;
const TEN_DECIMALS = 10n ** 10n;

// ---- Other DAO staking income (moved here from lista-lisusd, same rules) ----
// All of it is kept by the treasury: it is added to Fees, Revenue and ProtocolRevenue, never to the
// 70/30 commission split or to HoldersRevenue.
const newTreasuryActivationTime = 1727222400; // 2024-09-25
const oldTreasury = "0x0000000000000000000000008d388136d578dcd791d081c6042284ced6d9b0c6";
const newTreasury = "0x00000000000000000000000034b504a5cf0ff41f8a480580533b6dda687fa3da";
const transferHash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const slisBNB = "0xb0b84d294e0c75a6abe60171b70edeb2efd14a1b";
// BNB yield skimmed from the CDP's BNB collateral: SnBnbYieldConverterStrategy sends slisBNB to the
// treasury; from 2026-10-02 the YieldAccount it moved to emits YieldSkimmed (slisAmount is what the
// treasury receives, matched 1:1 by an slisBNB transfer in the same tx since the account went live).
const SnBnbYieldConverterStrategy = "0x0000000000000000000000006f28fec449dbd2056b76ac666350af8773e03873";
const yieldAccount = "0xfd4057cd72a31a080a0f6cf234a922f2f647c608";
// ETH / wBETH staking profit from the CDP's CeETHVault to the treasury.
const CeETHVault = "0x000000000000000000000000a230805c28121cc97b348f8209c79bebea3839c0";
// Validator commission of Lista's own BSC validators: booked once when the ops multisig deposits the
// DAO's share into the ListaDAOCredit Safe or, from 2026-12-01, straight into the DAO collection wallet
// (SafeReceived). ListaDAOCredit's own forward to the collection wallet has a different sender.
const listaDAOCredit = "0x0D92Ac7a4590874a493eB62b37D3Ea3390966B13";
const daoCollectionWallet = "0x09702Ea135d9D707DD51f530864f2B9220aAD87B";
const opsMultisig = "0x1d60bbbef79fb9540d271dbb01925380323a8f66";
const opsMultisigDirectStart = 1796083200; // 2026-12-01 00:00 UTC
const SAFE_RECEIVED = "event SafeReceived(address indexed sender, uint256 value)";

const BNB_STAKING_PROFIT = "BNB Liquid Staking Profit";
const ETH_STAKING_PROFIT = "ETH Staking Profit";
const VALIDATOR_REWARDS = "Validator Rewards";

async function daoStakingIncome(options: FetchOptions) {
  const income = options.createBalances();
  const treasury = options.startOfDay >= newTreasuryActivationTime ? newTreasury : oldTreasury;
  const [ethLogs, wbethLogs, strategyLogs, skimLogs, creditLogs, collectionLogs] = await Promise.all([
    options.getLogs({ target: ADDRESSES.bsc.ETH, topics: [transferHash, CeETHVault, treasury] }),
    options.getLogs({ target: ADDRESSES.bsc.wBETH, topics: [transferHash, CeETHVault, treasury] }),
    options.getLogs({ target: slisBNB, topics: [transferHash, SnBnbYieldConverterStrategy, treasury] }),
    options.getLogs({ target: yieldAccount, eventAbi: "event YieldSkimmed(uint256 slisAmount, uint256 bnbValue, uint256 claimableAtCall)" }),
    options.getLogs({ target: listaDAOCredit, eventAbi: SAFE_RECEIVED }),
    options.startTimestamp >= opsMultisigDirectStart ? options.getLogs({ target: daoCollectionWallet, eventAbi: SAFE_RECEIVED }) : Promise.resolve([]),
  ]);
  ethLogs.forEach((log: any) => income.add(ADDRESSES.bsc.ETH, Number(log.data), ETH_STAKING_PROFIT));
  wbethLogs.forEach((log: any) => income.add(ADDRESSES.bsc.wBETH, Number(log.data), ETH_STAKING_PROFIT));
  strategyLogs.forEach((log: any) => income.add(slisBNB, Number(log.data), BNB_STAKING_PROFIT));
  skimLogs.forEach((log: any) => income.add(slisBNB, log.slisAmount, BNB_STAKING_PROFIT));
  const validator = [...creditLogs, ...collectionLogs.filter((log: any) => String(log.sender).toLowerCase() === opsMultisig)];
  validator.forEach((log: any) => income.add(ADDRESSES.bsc.WBNB, Number(log.value), VALIDATOR_REWARDS));
  return income;
}

const fetch = async (options: FetchOptions) => {
  const logs = await getPositionedLogArgs(options, {
    target: ListaStakeManagerAddress,
    eventAbi: REWARDS_COMPOUNDED,
  });

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const log of logs) {
    const block = log.blockNumber;
    const before = new ChainApi({ chain: options.chain, block: block - 1 });
    const synFee = BigInt(await before.call({ target: ListaStakeManagerAddress, abi: 'uint256:synFee' }));
    const emitted = BigInt(log._amount);
    let rewards: bigint;
    let commission: bigint;

    if (block < LISTA_STAKE_MANAGER_UPGRADE_BLOCK) {
      rewards = emitted * TEN_DECIMALS / (TEN_DECIMALS - synFee);
      commission = rewards - emitted;
    } else {
      const after = new ChainApi({ chain: options.chain, block });
      const [delegatedBefore, delegatedAfter, annualRate] = await Promise.all([
        before.call({ target: ListaStakeManagerAddress, abi: 'uint256:totalDelegated' }),
        after.call({ target: ListaStakeManagerAddress, abi: 'uint256:totalDelegated' }),
        before.call({ target: ListaStakeManagerAddress, abi: 'uint256:annualRate', permitFailure: true }),
      ]);
      commission = emitted;
      rewards = BigInt(delegatedAfter) - BigInt(delegatedBefore);
      const feeFromProfit = rewards * synFee / TEN_DECIMALS;
      const feeFromPrincipal = BigInt(delegatedBefore) * BigInt(annualRate ?? 0) / 365n / TEN_DECIMALS;
      const expectedFee = feeFromProfit > feeFromPrincipal ? feeFromProfit : feeFromPrincipal;
      if (rewards < commission || expectedFee !== commission)
        throw new Error(`compoundRewards at block ${block}: totalDelegated rose by ${rewards}, which gives a fee of ${expectedFee}, not the emitted ${commission}`);
    }

    dailyFees.addGasToken(rewards.toString(), 'BNB Staking Rewards');
    dailyRevenue.addGasToken(commission.toString(), 'BNB Staking Rewards Commission');
    dailySupplySideRevenue.addGasToken((rewards - commission).toString(), 'BNB Staking Rewards To Stakers');
  }

  const dailyHoldersRevenue = dailyRevenue.clone(0.3, 'Token Buy Back'); // 30% of commission buys back LISTA
  const dailyProtocolRevenue = dailyRevenue.clone(0.7, 'BNB Staking Rewards Commission'); // 70% to treasury

  const daoIncome = await daoStakingIncome(options);
  dailyFees.addBalances(daoIncome);
  dailyRevenue.addBalances(daoIncome);
  dailyProtocolRevenue.addBalances(daoIncome);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};
const methodology = {
  Fees: 'Total BNB staking rewards booked by each ListaStakeManager.compoundRewards run, read as the rise in totalDelegated across it (before the 2024-05-15 upgrade, the net reward the event carried grossed up by synFee), plus the DAO staking income below.',
  Revenue: 'The DAO staking income (BNB yield skimmed from CDP collateral, ETH staking profit, validator commission of Lista validators) plus: Lista DAO charges a commission (ListaStakeManager.synFee) on the staking yields, read from the daily RewardsCompounded event, i.e. the commission actually minted to revenuePool; before the 2024-05-15 upgrade the event carried the stakers net reward, so the commission is the synFee share of the grossed-up reward.',
  ProtocolRevenue: '70% of the slisBNB commission, plus all of the DAO staking income.',
  HoldersRevenue: '30% of the commission is used to buy back LISTA.',
  SupplySideRevenue: 'Stakers earn the staking rewards net of the commission.',
}
const DAO_INCOME_BREAKDOWN = {
  [BNB_STAKING_PROFIT]: 'BNB staking yield skimmed from the CDP BNB collateral: SnBnbYieldConverterStrategy until 2026-09-30, the YieldAccount it moved to from 2026-10-02.',
  [ETH_STAKING_PROFIT]: 'ETH / wBETH staking profit sent from the CDP CeETHVault to the treasury.',
  [VALIDATOR_REWARDS]: 'Commission of Lista-operated BSC validators, booked once when the ops multisig deposits it into the ListaDAOCredit Safe or, from 2026-12, straight into the DAO collection wallet (SafeReceived).',
};

const adapter: SimpleAdapter = {
  version: 2,
  adapter: {
    [CHAIN.BSC]: {
      fetch,
      start: '2023-08-30',
    },
  },
  pullHourly: true,
  methodology,
  breakdownMethodology: {
    Fees: {
      'BNB Staking Rewards': 'Total BNB staking rewards collected by running BSC validators.',
      ...DAO_INCOME_BREAKDOWN,
    },
    Revenue: {
      'BNB Staking Rewards Commission': 'Commission actually taken on each compoundRewards run (RewardsCompounded._amount).',
      ...DAO_INCOME_BREAKDOWN,
    },
    ProtocolRevenue: {
      'BNB Staking Rewards Commission': '70% of the commission is retained by the treasury.',
      ...DAO_INCOME_BREAKDOWN,
    },
    SupplySideRevenue: {
      'BNB Staking Rewards To Stakers': 'Stakers earn the staking rewards net of the commission.',
    },
    HoldersRevenue: {
      'Token Buy Back': '30% of the commission is used to buy back LISTA.',
    },
  }
};

export default adapter;
