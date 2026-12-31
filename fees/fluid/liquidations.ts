import { Balances, ChainApi } from "@defillama/sdk";
import { FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";
import { ABI, EVENT_ABI, zeroAddress } from "./config";
import { getDexResolver, getVaultsResolver } from "./fees";

const ORACLE_PRICE_SCALE = 10n ** 27n;
const EXCHANGE_PRICE_SCALE = 10n ** 12n;
const PERCENT_SCALE = 10n ** 4n;
const SHARE_SCALE = 10n ** 18n;

// polygon has no price for the native token under the address Fluid uses
const toPricedToken = (token: string) => token.toLowerCase() === ADDRESSES.GAS_TOKEN_2 ? zeroAddress : token;

// the resolver only logs a failed read, which here would change the fee without an error
const getVaultDatas = async (api: ChainApi, vaults: string[]): Promise<Record<string, any>> => {
  const vaultDatas = await (await getVaultsResolver(api)).getVaultEntireData(vaults);
  return Object.fromEntries(vaults.map((vault, index) => {
    if (!vaultDatas[index]) throw new Error(`fluid: no data for liquidated vault ${vault} on ${api.chain} at block ${api.block}`);
    return [vault, vaultDatas[index]];
  }));
};

const getVaults = async (api: ChainApi): Promise<Set<string>> => {
  const vaults: string[] = await (await getVaultsResolver(api)).getAllVaultsAddresses();
  return new Set(vaults.map((vault) => vault.toLowerCase()));
};

// Direct liquidation: the borrower loses the repaid debt times the vault's liquidation penalty.
// Absorption, above the vault's max limit: the vault takes the whole position and sells it to liquidators later, so the borrower loses all its equity.
export const getDailyLiquidationFees = async (options: FetchOptions): Promise<Balances> => {
  const liquidationFees = options.createBalances();
  const allVaults = await getVaults(options.api);
  if (!allVaults.size) return liquidationFees;

  // plasma is not on the logs indexer, where targets would be one scan per vault
  // allowParseFailure only lets another contract's log through undecoded, and the vault filter drops it
  const source = options.chain === CHAIN.PLASMA ? { noTarget: true, allowParseFailure: true } : { targets: [...allVaults] };
  const getVaultLogs = async (eventAbi: string): Promise<any[]> => {
    const logs: any[] = await options.getLogs({ ...source, eventAbi, entireLog: true, parseLog: true });
    return logs.filter((log) => allVaults.has(log.address.toLowerCase()));
  };
  const liquidateLogs = await getVaultLogs(EVENT_ABI.logLiquidate);
  const absorbLogs = await getVaultLogs(EVENT_ABI.logAbsorb);
  const liquidatedVaults = [...new Set([...liquidateLogs, ...absorbLogs].map((log) => log.address.toLowerCase()))];
  if (!liquidatedVaults.length) return liquidationFees;

  const vaultsFrom = await getVaults(options.fromApi);
  const vaultDatasFrom = await getVaultDatas(options.fromApi, liquidatedVaults.filter((vault) => vaultsFrom.has(vault)));
  const vaultDatasTo = await getVaultDatas(options.api, liquidatedVaults);

  // smart debt is counted in shares of the DEX the vault borrows from
  const smartDebtDexes = liquidatedVaults.filter((vault) => vaultDatasTo[vault].isSmartDebt).map((vault) => vaultDatasTo[vault].constantVariables.borrow);
  const dexStates = await (await getDexResolver(options.api)).getDexStates(smartDebtDexes);

  for (const vault of liquidatedVaults) {
    const { constantVariables, configs, exchangePricesAndRates, totalSupplyAndBorrow, isSmartDebt } = vaultDatasTo[vault];
    const maxLimit = BigInt(configs.liquidationMaxLimit);
    const isFromVault = (log: any) => log.address.toLowerCase() === vault;

    let fee = 0n;
    let absorbedDebt = 0n;
    for (const log of absorbLogs.filter(isFromVault)) {
      // exchange prices of the period end: the resolver can revert at the block of an absorption
      const debt = BigInt(log.args.debtAbsorbedRaw_) * BigInt(exchangePricesAndRates.vaultBorrowExchangePrice) / EXCHANGE_PRICE_SCALE;
      if (debt === 0n) continue;
      const collateral = BigInt(log.args.colAbsorbedRaw_) * BigInt(exchangePricesAndRates.vaultSupplyExchangePrice) / EXCHANGE_PRICE_SCALE;
      const blockApi = new ChainApi({ chain: options.chain, block: log.blockNumber });
      const price = BigInt(await blockApi.call({ target: configs.oracle, abis: ABI.oraclePrice }));
      // one event can cover several positions and only gives their sum, so underwater debt lowers the equity of the others
      const equity = collateral * price / ORACLE_PRICE_SCALE - debt;
      // absorbed only above the max limit, which caps the loss; worth less than its debt, there is nothing left to lose
      const maxLoss = debt * (PERCENT_SCALE - maxLimit) / maxLimit;
      if (equity > 0n) fee += equity < maxLoss ? equity : maxLoss;
      absorbedDebt += debt;
    }

    // liquidators also repay absorbed debt, whose fee is counted at absorption
    const repaidDebt = liquidateLogs.filter(isFromVault).reduce((sum, log) => sum + BigInt(log.args.debtAmt_), 0n);
    const poolDebtFrom = BigInt(vaultDatasFrom[vault]?.totalSupplyAndBorrow.absorbedBorrow ?? 0); // 0 for a vault created today
    const repaidFromPool = poolDebtFrom + absorbedDebt - BigInt(totalSupplyAndBorrow.absorbedBorrow);
    fee += (repaidDebt - repaidFromPool) * BigInt(configs.liquidationPenalty) / PERCENT_SCALE;

    const { borrow, borrowToken } = constantVariables;
    if (!isSmartDebt) {
      // T1 resolvers return borrowToken as a plain address
      liquidationFees.add(toPricedToken(typeof borrowToken === "string" ? borrowToken : borrowToken.token0), fee);
      continue;
    }

    const dexState = dexStates[smartDebtDexes.indexOf(borrow)];
    liquidationFees.add(toPricedToken(borrowToken.token0), fee * BigInt(dexState.token0PerBorrowShare) / SHARE_SCALE);
    liquidationFees.add(toPricedToken(borrowToken.token1), fee * BigInt(dexState.token1PerBorrowShare) / SHARE_SCALE);
  }

  return liquidationFees;
};
