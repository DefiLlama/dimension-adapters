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
const REWARDS_COMPOUNDED = "event RewardsCompounded(uint256 _amount)";
// Before this block RewardsCompounded carried the stakers' net reward, from it on the commission.
const LISTA_STAKE_MANAGER_UPGRADE_BLOCK = 38738901;
const TEN_DECIMALS = 10n ** 10n;

// Staking income kept in full by the treasury, outside the 70/30 commission split.
const newTreasuryActivationTime = 1727222400; // 2024-09-25
const oldTreasury = "0x0000000000000000000000008d388136d578dcd791d081c6042284ced6d9b0c6";
const newTreasury = "0x00000000000000000000000034b504a5cf0ff41f8a480580533b6dda687fa3da";
const transferHash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const slisBNB = "0xb0b84d294e0c75a6abe60171b70edeb2efd14a1b";
// Both hold BNB collateral originally deposited in the CDP as slisBNB and send its staking yield to the treasury.
// The yield is already part of the rewards ListaStakeManager compounds.
const SnBnbYieldConverterStrategy = "0x0000000000000000000000006f28fec449dbd2056b76ac666350af8773e03873";
const yieldAccount = "0xfd4057cd72a31a080a0f6cf234a922f2f647c608";
// Holds the CDP's ETH collateral and sends its staking profit to the treasury.
const CeETHVault = "0x000000000000000000000000a230805c28121cc97b348f8209c79bebea3839c0";
// Commission of Lista's own BSC validators: the ops multisig deposits the DAO's share into ListaDAOCredit
// or straight into the DAO collection wallet. ListaDAOCredit's forward to that wallet is not counted again.
const listaDAOCredit = "0x0D92Ac7a4590874a493eB62b37D3Ea3390966B13";
const daoCollectionWallet = "0x09702Ea135d9D707DD51f530864f2B9220aAD87B";
const opsMultisig = "0x1d60bbbef79fb9540d271dbb01925380323a8f66";
const opsMultisigDirectStart = 1796083200; // 2026-12-01 00:00 UTC
const SAFE_RECEIVED = "event SafeReceived(address indexed sender, uint256 value)";

const BNB_STAKING_PROFIT = "BNB Liquid Staking Profit";
const ETH_STAKING_PROFIT = "ETH Staking Profit";
const VALIDATOR_REWARDS = "Validator Rewards";
const REWARDS_TO_STAKERS = "BNB Staking Rewards To Stakers";

async function getTreasuryStakingIncome(options: FetchOptions) {
  const bnbYieldSkim = options.createBalances();
  const otherIncome = options.createBalances();
  const treasury = options.startOfDay >= newTreasuryActivationTime ? newTreasury : oldTreasury;
  const [ethLogs, wbethLogs, strategyLogs, skimLogs, creditLogs, collectionLogs] = await Promise.all([
    options.getLogs({ target: ADDRESSES.bsc.ETH, topics: [transferHash, CeETHVault, treasury] }),
    options.getLogs({ target: ADDRESSES.bsc.wBETH, topics: [transferHash, CeETHVault, treasury] }),
    options.getLogs({ target: slisBNB, topics: [transferHash, SnBnbYieldConverterStrategy, treasury] }),
    options.getLogs({ target: yieldAccount, eventAbi: "event YieldSkimmed(uint256 slisAmount, uint256 bnbValue, uint256 claimableAtCall)" }),
    options.getLogs({ target: listaDAOCredit, eventAbi: SAFE_RECEIVED }),
    options.startTimestamp >= opsMultisigDirectStart ? options.getLogs({ target: daoCollectionWallet, eventAbi: SAFE_RECEIVED }) : Promise.resolve([]),
  ]);
  ethLogs.forEach((log: any) => otherIncome.add(ADDRESSES.bsc.ETH, Number(log.data), ETH_STAKING_PROFIT));
  wbethLogs.forEach((log: any) => otherIncome.add(ADDRESSES.bsc.wBETH, Number(log.data), ETH_STAKING_PROFIT));
  strategyLogs.forEach((log: any) => bnbYieldSkim.add(slisBNB, Number(log.data), BNB_STAKING_PROFIT));
  skimLogs.forEach((log: any) => bnbYieldSkim.add(slisBNB, log.slisAmount, BNB_STAKING_PROFIT));
  const validator = [...creditLogs, ...collectionLogs.filter((log: any) => String(log.sender).toLowerCase() === opsMultisig)];
  validator.forEach((log: any) => otherIncome.add(ADDRESSES.bsc.WBNB, Number(log.value), VALIDATOR_REWARDS));
  return { bnbYieldSkim, otherIncome };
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
    dailySupplySideRevenue.addGasToken((rewards - commission).toString(), REWARDS_TO_STAKERS);
  }

  const dailyHoldersRevenue = dailyRevenue.clone(0.3, 'Token Buy Back'); // 30% of commission buys back LISTA
  const dailyProtocolRevenue = dailyRevenue.clone(0.7, 'BNB Staking Rewards Commission'); // 70% to treasury

  const { bnbYieldSkim, otherIncome } = await getTreasuryStakingIncome(options);
  dailyFees.addBalances(otherIncome);
  dailySupplySideRevenue.subtract(bnbYieldSkim, REWARDS_TO_STAKERS);
  for (const revenue of [dailyRevenue, dailyProtocolRevenue]) {
    revenue.addBalances(bnbYieldSkim);
    revenue.addBalances(otherIncome);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};
const methodology = {
  Fees: 'All BNB staking rewards earned by the BNB staked through Lista, ETH / wBETH staking profit on CDP collateral, and the commission of the BSC validators Lista operates.',
  Revenue: 'Commission Lista takes on BNB staking rewards, the staking yield the treasury keeps on BNB collateral originally deposited in Lista CDP, ETH / wBETH staking profit on CDP collateral, and the commission of the BSC validators Lista operates.',
  ProtocolRevenue: '70% of the commission on BNB staking rewards, plus all of the staking yield kept on BNB collateral originally deposited in Lista CDP, ETH / wBETH staking profit and validator commission.',
  HoldersRevenue: '30% of the commission is used to buy back LISTA.',
  SupplySideRevenue: 'BNB staking rewards left to stakers after the commission and the yield the treasury keeps on BNB collateral originally deposited in Lista CDP.',
}

const OTHER_INCOME_BREAKDOWN = {
  [ETH_STAKING_PROFIT]: 'ETH / wBETH staking profit on CDP collateral, sent to the treasury.',
  [VALIDATOR_REWARDS]: "DAO's share of the commission earned by the BSC validators Lista operates.",
};

const TREASURY_INCOME_BREAKDOWN = {
  [BNB_STAKING_PROFIT]: 'Staking yield on BNB collateral originally deposited in Lista CDP, kept by the treasury instead of the depositors.',
  ...OTHER_INCOME_BREAKDOWN,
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
  allowNegativeValue: true, // CDP yield is skimmed up to a week after the rewards it comes from
  methodology,
  breakdownMethodology: {
    Fees: {
      'BNB Staking Rewards': 'Total BNB staking rewards collected by running BSC validators.',
      ...OTHER_INCOME_BREAKDOWN,
    },
    Revenue: {
      'BNB Staking Rewards Commission': 'Commission actually taken on each compoundRewards run (RewardsCompounded._amount).',
      ...TREASURY_INCOME_BREAKDOWN,
    },
    ProtocolRevenue: {
      'BNB Staking Rewards Commission': '70% of the commission is retained by the treasury.',
      ...TREASURY_INCOME_BREAKDOWN,
    },
    SupplySideRevenue: {
      [REWARDS_TO_STAKERS]: 'Staking rewards net of the commission and of the yield the treasury keeps on BNB collateral originally deposited in Lista CDP.',
    },
    HoldersRevenue: {
      'Token Buy Back': '30% of the commission is used to buy back LISTA.',
    },
  }
};

export default adapter;
