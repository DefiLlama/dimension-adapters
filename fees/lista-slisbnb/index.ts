import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getPositionedLogArgs } from "../../helpers/logs";
import { ChainApi } from "@defillama/sdk";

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

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};
const methodology = {
  Fees: 'Total BNB staking rewards booked by each ListaStakeManager.compoundRewards run, read as the rise in totalDelegated across it; before the 2024-05-15 upgrade, the net reward the event carried grossed up by synFee.',
  Revenue: 'Lista DAO charges a commission (ListaStakeManager.synFee) on the staking yields, read from the daily RewardsCompounded event, i.e. the commission actually minted to revenuePool; before the 2024-05-15 upgrade the event carried the stakers net reward, so the commission is the synFee share of the grossed-up reward.',
  ProtocolRevenue: '70% of the commission is retained by the treasury.',
  HoldersRevenue: '30% of the commission is used to buy back LISTA.',
  SupplySideRevenue: 'Stakers earn the staking rewards net of the commission.',
}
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
    },
    Revenue: {
      'BNB Staking Rewards Commission': 'Commission actually taken on each compoundRewards run (RewardsCompounded._amount).',
    },
    ProtocolRevenue: {
      'BNB Staking Rewards Commission': '70% of the commission is retained by the treasury.',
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
