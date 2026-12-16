import { FetchOptions, SimpleAdapter } from '../adapters/types';
import { CHAIN } from '../helpers/chains';
import ADDRESSES from '../helpers/coreAssets.json';
import { METRIC } from '../helpers/metrics';

const config: any = {
  [CHAIN.ETHEREUM]: {
    multiDepositorVaultFactory: {
      address: '0x29722cC9a1cACff4a15914F9bC274B46F3b90B4F',
      fromBlock: 22583788,
    },
    singleDepositorVaultFactory: {
      address: '0x8f1FdB45160234d6E7e3653F5Af8e09A2Ce25AEb',
      fromBlock: 22584116,
    },
  },
  [CHAIN.BASE]: {
    multiDepositorVaultFactory: {
      address: '0x29722cC9a1cACff4a15914F9bC274B46F3b90B4F',
      fromBlock: 30834355,
    },
    singleDepositorVaultFactory: {
      address: '0x8f1FdB45160234d6E7e3653F5Af8e09A2Ce25AEb',
      fromBlock: 30834356,
    },
  },
  // same multi-depositor factories the TVL adapter (projects/aera-v3) reads
  [CHAIN.MORPH]: {
    multiDepositorVaultFactory: {
      address: '0xA735FaF51AE8BD0637b8468828dC83E2C24A8E60',
      fromBlock: 24054994,
    },
  },
  [CHAIN.ARBITRUM]: {
    multiDepositorVaultFactory: {
      address: '0xd1883062629157Ff6Eae51ca355aCA4f52d2BD4E',
      fromBlock: 378204768,
    },
  },
};

const abis = {
  multiDepositorVaultCreated:
    'event VaultCreated(address indexed vault, address indexed owner, address hooks, (string name, string symbol) erc20Params, (address feeCalculator, address feeToken, address feeRecipient) feeVaultParams, address beforeTransferHook, string description)',
  singleDepositorVaultCreated:
    'event VaultCreated(address indexed vault, address indexed owner, address submitHooks, address feeToken, address feeCalculator, address feeRecipient, string description)',
  totalSupply: 'function totalSupply() view returns (uint256)',
  decimals: 'function decimals() view returns (uint8)',
  feeCalculator: 'function feeCalculator() view returns (address)',
  numeraire: 'function NUMERAIRE() view returns (address)',
  // PriceAndFeeCalculator has no version() and getVaultState returns 15 words (480 bytes).
  // PriceAndFeeCalculatorV2.version() is "2.0" and getVaultState returns 18 words (576 bytes).
  // The 18-word return also decodes as 15 words, so the version string is what picks the shape.
  // Narrow: price 8, unclaimed curator fees 13, unclaimed protocol fees 14.
  // Wide: anchor price 10, unclaimed curator fees 16, unclaimed protocol fees 17.
  // https://docs.aera.finance/multi-depositor-vaults/reporting-prices-and-fees
  version: 'function version() view returns (string)',
  getVaultStateNarrow:
    'function getVaultState(address vault) external view returns (uint256[15] state)',
  getVaultStateWide:
    'function getVaultState(address vault) external view returns (uint256[18] state)',
  feesClaimed: 'event FeesClaimed(address indexed feeRecipient, uint256 fees)',
  protocolFeesClaimed:
    'event ProtocolFeesClaimed(address indexed protocolFeeRecipient, uint256 protocolEarnedFees)',
};

const NARROW_PRICE = 8;
const NARROW_VAULT_FEE = 13;
const NARROW_PROTOCOL_FEE = 14;
const WIDE_PRICE = 10;
const WIDE_VAULT_FEE = 16;
const WIDE_PROTOCOL_FEE = 17;

const claimedInWindow = (logs: any[] | undefined, field: string) =>
  (logs ?? []).reduce((sum: bigint, log: any) => sum + BigInt(log[field]), 0n);

// version() is "2.0" only on the 18-word calculator. A revert (null) is the 15-word calculator.
const versionIsWide = (chain: string, vault: string, versionStart: any, versionEnd: any) => {
  const start = versionStart == null ? null : String(versionStart);
  const end = versionEnd == null ? null : String(versionEnd);
  if (start !== end) {
    throw new Error(`aera-v3: ${chain} vault ${vault} fee calculator version changed`);
  }
  if (start != null && start !== '2.0') {
    throw new Error(`aera-v3: ${chain} vault ${vault} fee calculator version ${start} is unknown`);
  }
  return start === '2.0';
};

// The new calculator can be deployed inside the window, so version() may revert at the
// start block. A real start version still has to match the end. A null start version
// takes the read that decodes: 18 words, else 15, else a zero start. That shape has to
// match the end version. A null version with an 18-word return is the wrong shape.
const newCalculatorSwap = (
  chain: string,
  vault: string,
  versionStart: any,
  versionEnd: any,
  narrowStart: any,
  narrowEnd: any,
  wideStart: any,
  wideEnd: any,
) => {
  if (versionStart != null) {
    const wide = versionIsWide(chain, vault, versionStart, versionEnd);
    return { wide, start: wide ? wideStart : narrowStart, end: wide ? wideEnd : narrowEnd };
  }
  const end = versionEnd == null ? null : String(versionEnd);
  if (end != null && end !== '2.0') {
    throw new Error(`aera-v3: ${chain} vault ${vault} fee calculator version ${end} is unknown`);
  }
  const endWide = end === '2.0';
  // Same failure as the window-start calculator: null version() and an 18-word state.
  if (!endWide && wideEnd != null) {
    throw new Error(`aera-v3: ${chain} vault ${vault} fee state is 18 words but version() is absent`);
  }
  let startWide: boolean | null = null;
  let start: any = null;
  if (wideStart != null) {
    startWide = true;
    start = wideStart;
  } else if (narrowStart != null) {
    startWide = false;
    start = narrowStart;
  }
  if (startWide != null && startWide !== endWide) {
    throw new Error(`aera-v3: ${chain} vault ${vault} fee calculator shape changed`);
  }
  return { wide: endWide, start, end: endWide ? wideEnd : narrowEnd };
};

const feeWords = (state: any, wide: boolean) => ({
  paused: Boolean(Number(state[0])),
  price: BigInt(state[wide ? WIDE_PRICE : NARROW_PRICE]),
  curator: BigInt(state[wide ? WIDE_VAULT_FEE : NARROW_VAULT_FEE]),
  protocol: BigInt(state[wide ? WIDE_PROTOCOL_FEE : NARROW_PROTOCOL_FEE]),
});

const ZERO_FEE_WORDS = { paused: false, price: 0n, curator: 0n, protocol: 0n };

const fetch = async (options: FetchOptions) => {
  const { chain, createBalances, getLogs, fromApi, toApi } = options;
  const dailyFees = createBalances();
  const dailyRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();
  const dailySupplySideRevenue = createBalances();

  const chainConfig = config[chain];

  const [multiDepositorVaultLogs, singleDepositorVaultLogs] = await Promise.all(
    [
      getLogs({
        target: chainConfig.multiDepositorVaultFactory.address,
        eventAbi: abis.multiDepositorVaultCreated,
        fromBlock: chainConfig.multiDepositorVaultFactory.fromBlock,
        cacheInCloud: true,
        onlyArgs: false,
      }),
      chainConfig.singleDepositorVaultFactory ? getLogs({
        target: chainConfig.singleDepositorVaultFactory.address,
        eventAbi: abis.singleDepositorVaultCreated,
        fromBlock: chainConfig.singleDepositorVaultFactory.fromBlock,
        cacheInCloud: true,
        onlyArgs: false,
      }) : [],
    ]
  );

  // fromApi is the state at the snapshot block. A vault created later in the window reverts there.
  // A missing block is 0 or NaN, which would drop every vault and return zeros.
  const startBlock = Number((fromApi as any).block);
  if (!Number.isInteger(startBlock) || startBlock <= 0) {
    throw new Error(`aera-v3: ${chain} snapshot block is missing`);
  }

  const vaults: { address: string; single: boolean }[] = [];
  const addVault = (log: any, single: boolean) => {
    const vault = log.args?.vault ?? log.vault;
    const createdBlock = Number(log.blockNumber);
    if (!vault || !Number.isInteger(createdBlock)) {
      throw new Error(`aera-v3: ${chain} vault creation log is missing a vault or a block`);
    }
    if (createdBlock <= startBlock) vaults.push({ address: vault, single });
  };
  multiDepositorVaultLogs.forEach((log: any) => addVault(log, false));
  singleDepositorVaultLogs.forEach((log: any) => addVault(log, true));

  if (!vaults.length) {
    return {
      dailyFees,
      dailyRevenue,
      dailyProtocolRevenue,
      dailySupplySideRevenue,
    };
  }

  const [totalSupplies, decimalsArray, feeCalculators, feeCalculatorsEnd] = await Promise.all([
    // Reverts stay null so one vault can be reported by address. An RPC failure still throws.
    fromApi.multiCall({
      abi: abis.totalSupply,
      calls: vaults.map((v) => v.address),
      permitFailure: true,
    }),
    fromApi.multiCall({
      abi: abis.decimals,
      calls: vaults.map((v) => v.address),
      permitFailure: true,
    }),
    fromApi.multiCall({
      abi: abis.feeCalculator,
      calls: vaults.map((v) => v.address),
      permitFailure: true,
    }),
    toApi.multiCall({
      abi: abis.feeCalculator,
      calls: vaults.map((v) => v.address),
      permitFailure: true,
    }),
  ]);

  const stateCalls = vaults.map((vault, i) => ({
    target: feeCalculators[i],
    params: [vault.address],
  }));

  // fromApi is the snapshot block. getLogs starts on the next block, so a claim is in
  // exactly one window (adapters/utils/runAdapter.ts). Do not pass a fromBlock here.
  const claimLogs = Promise.all([
    getLogs({ targets: vaults.map((v) => v.address), eventAbi: abis.feesClaimed, flatten: false, cacheInCloud: true }),
    getLogs({ targets: vaults.map((v) => v.address), eventAbi: abis.protocolFeesClaimed, flatten: false, cacheInCloud: true }),
  ]);

  const calculatorCalls = feeCalculators.map((fc: string) => ({ target: fc }));
  // Only a vault whose calculator address changes gets these. Others keep the reads above.
  const swapVaults: number[] = [];
  for (let i = 0; i < vaults.length; i++) {
    const start = feeCalculators[i] == null ? null : String(feeCalculators[i]).toLowerCase();
    const end = feeCalculatorsEnd[i] == null ? null : String(feeCalculatorsEnd[i]).toLowerCase();
    // Without this, a failed start read would skip the swap path.
    if (start == null && end != null) {
      throw new Error(`aera-v3: ${chain} vault ${vaults[i].address} fee calculator at window start was not read`);
    }
    if (start && end && start !== end && start !== ADDRESSES.null && end !== ADDRESSES.null) swapVaults.push(i);
  }
  const endCalculatorCalls = swapVaults.map((i) => ({ target: feeCalculatorsEnd[i] }));
  const [
    numeraireTokens,
    versionsStart,
    versionsEnd,
    narrowStatesStart,
    narrowStatesEnd,
    wideStatesStart,
    wideStatesEnd,
    endVersionsStart,
    endVersionsEnd,
    endNumeraires,
  ] = await Promise.all([
    // Zero-address calculators are disabled. Those calls fail on purpose and are skipped below.
    fromApi.multiCall({
      abi: abis.numeraire,
      calls: calculatorCalls,
      permitFailure: true,
    }),
    // Same calculator at both blocks. "2.0" is the 18-word shape. A revert is the 15-word shape.
    fromApi.multiCall({ abi: abis.version, calls: calculatorCalls, permitFailure: true }),
    toApi.multiCall({ abi: abis.version, calls: calculatorCalls, permitFailure: true }),
    fromApi.multiCall({ abi: abis.getVaultStateNarrow, calls: stateCalls, permitFailure: true }),
    toApi.multiCall({ abi: abis.getVaultStateNarrow, calls: stateCalls, permitFailure: true }),
    fromApi.multiCall({ abi: abis.getVaultStateWide, calls: stateCalls, permitFailure: true }),
    toApi.multiCall({ abi: abis.getVaultStateWide, calls: stateCalls, permitFailure: true }),
    endCalculatorCalls.length
      ? fromApi.multiCall({ abi: abis.version, calls: endCalculatorCalls, permitFailure: true })
      : [],
    endCalculatorCalls.length
      ? toApi.multiCall({ abi: abis.version, calls: endCalculatorCalls, permitFailure: true })
      : [],
    endCalculatorCalls.length
      ? toApi.multiCall({ abi: abis.numeraire, calls: endCalculatorCalls, permitFailure: true })
      : [],
  ]);

  // Both shapes of the new calculator, at both blocks. A null start version uses the read that decodes.
  const swapState = new Map<number, { wide: boolean; numeraire: any; start: any; end: any }>();
  const endStateCalls = swapVaults.map((i) => ({
    target: feeCalculatorsEnd[i],
    params: [vaults[i].address],
  }));
  const readSwapStates = (async () => {
    if (!swapVaults.length) return;
    const [narrowStart, narrowEnd, wideStart, wideEnd] = await Promise.all([
      fromApi.multiCall({ abi: abis.getVaultStateNarrow, calls: endStateCalls, permitFailure: true }),
      toApi.multiCall({ abi: abis.getVaultStateNarrow, calls: endStateCalls, permitFailure: true }),
      fromApi.multiCall({ abi: abis.getVaultStateWide, calls: endStateCalls, permitFailure: true }),
      toApi.multiCall({ abi: abis.getVaultStateWide, calls: endStateCalls, permitFailure: true }),
    ]);
    for (let s = 0; s < swapVaults.length; s++) {
      const vault = vaults[swapVaults[s]].address;
      const read = newCalculatorSwap(
        chain,
        vault,
        endVersionsStart[s],
        endVersionsEnd[s],
        narrowStart[s],
        narrowEnd[s],
        wideStart[s],
        wideEnd[s],
      );
      swapState.set(swapVaults[s], {
        wide: read.wide,
        numeraire: endNumeraires[s],
        start: read.start,
        end: read.end,
      });
    }
  })();

  const [[curatorClaimLogs, protocolClaimLogs]] = await Promise.all([claimLogs, readSwapStates]);

  for (let i = 0; i < vaults.length; i++) {
    const vault = vaults[i].address;
    const single = vaults[i].single;
    // Single-depositor vaults are not share tokens, so totalSupply and decimals revert.
    // A multi-depositor vault that reverts here is a failed read.
    if (feeCalculators[i] == null || (!single && (totalSupplies[i] == null || decimalsArray[i] == null))) {
      if (single) continue;
      throw new Error(`aera-v3: ${chain} vault ${vault} supply, decimals, or fee calculator call failed`);
    }

    const totalSupply = single ? 0n : BigInt(totalSupplies[i]);
    const feeCalculator = String(feeCalculators[i]).toLowerCase();
    const feeCalculatorEnd = feeCalculatorsEnd[i] == null ? null : String(feeCalculatorsEnd[i]).toLowerCase();
    if (feeCalculatorEnd == null) {
      throw new Error(`aera-v3: ${chain} vault ${vault} fee calculator call failed`);
    }
    // A swap does not move accruals. Count both calculators, and skip depositor yield for the window.
    const swapped = feeCalculatorEnd !== feeCalculator;
    // A calculator set to the zero address is disabled and has nothing to accrue.
    if (!swapped && feeCalculator === ADDRESSES.null) continue;
    if (swapped && (feeCalculator === ADDRESSES.null || feeCalculatorEnd === ADDRESSES.null)) {
      throw new Error(`aera-v3: ${chain} vault ${vault} fee calculator disabled`);
    }

    const wideStart = wideStatesStart[i];
    const wideEnd = wideStatesEnd[i];
    const narrowStart = narrowStatesStart[i];
    const narrowEnd = narrowStatesEnd[i];
    const wideSides = Number(wideStart != null) + Number(wideEnd != null);
    const narrowSides = Number(narrowStart != null) + Number(narrowEnd != null);
    const wideOk = wideSides === 2;
    const narrowOk = narrowSides === 2;
    // version() of the window-start calculator, read at both ends.
    const isWide = versionIsWide(chain, vault, versionsStart[i], versionsEnd[i]);
    const sides = isWide ? wideSides : narrowSides;
    // The 18-word return also decodes as 15 words, so a wide success without version() is the wrong shape.
    if (!isWide && wideOk) {
      throw new Error(`aera-v3: ${chain} vault ${vault} fee state is 18 words but version() is absent`);
    }
    if (sides === 1) {
      throw new Error(`aera-v3: ${chain} vault ${vault} fee state decoded on only one side of the window`);
    }
    if (!(isWide ? wideOk : narrowOk)) {
      // DelayedFeeCalculator, used by some single-depositor vaults, has no getVaultState.
      if (single) continue;
      throw new Error(`aera-v3: ${chain} vault ${vault} fee state did not decode`);
    }

    const numeraireToken = numeraireTokens[i];
    if (numeraireToken == null) {
      throw new Error(`aera-v3: ${chain} vault ${vault} numeraire call failed`);
    }

    const startWords = feeWords(isWide ? wideStart : narrowStart, isWide);
    const endWords = feeWords(isWide ? wideEnd : narrowEnd, isWide);
    let curatorFee = endWords.curator - startWords.curator;
    let protocolFee = endWords.protocol - startWords.protocol;
    if (swapped) {
      const extra = swapState.get(i);
      if (extra == null) {
        throw new Error(`aera-v3: ${chain} vault ${vault} fee calculator swap was not read`);
      }
      if (extra.numeraire == null) {
        throw new Error(`aera-v3: ${chain} vault ${vault} numeraire call failed`);
      }
      if (String(extra.numeraire).toLowerCase() !== String(numeraireToken).toLowerCase()) {
        throw new Error(`aera-v3: ${chain} vault ${vault} fee calculators use different numeraires`);
      }
      if (extra.end == null) {
        throw new Error(`aera-v3: ${chain} vault ${vault} fee state did not decode`);
      }
      // The old calculator's accruals are stranded, but still counted if its accountant keeps accruing.
      // A revert on the new calculator at the window start means the vault was not registered yet.
      const newStart = extra.start == null ? ZERO_FEE_WORDS : feeWords(extra.start, extra.wide);
      const newEnd = feeWords(extra.end, extra.wide);
      curatorFee += newEnd.curator - newStart.curator;
      protocolFee += newEnd.protocol - newStart.protocol;
    }

    // Share price is net of fees still owed to the curator and the protocol.
    // Depositor yield is the price change alone. Fees are the unclaimed balance change
    // plus amounts claimed in this log range, and they sit on top of depositor yield.
    // A single-depositor vault has no share supply, so only the fees are booked.
    // Pause freezes the unit price and does not clear accrued fees. An empty vault has
    // no depositor yield. Fee deltas and claims are still booked in both cases.
    // A swap moves the unit price onto the new calculator, so this window has no depositor yield.
    if (!swapped && !single && totalSupply !== 0n && !startWords.paused && !endWords.paused) {
      const decimals = BigInt(decimalsArray[i]);
      const depositorYield = (totalSupply * (endWords.price - startWords.price)) / (10n ** decimals);
      dailyFees.add(numeraireToken, depositorYield, METRIC.ASSETS_YIELDS);
      dailySupplySideRevenue.add(numeraireToken, depositorYield, METRIC.ASSETS_YIELDS);
    }
    const curatorClaimed = claimedInWindow(curatorClaimLogs[i], 'fees');
    const protocolClaimed = claimedInWindow(protocolClaimLogs[i], 'protocolEarnedFees');
    curatorFee += curatorClaimed;
    protocolFee += protocolClaimed;

    dailyFees.add(numeraireToken, curatorFee, METRIC.CURATORS_FEES);
    dailySupplySideRevenue.add(numeraireToken, curatorFee, METRIC.CURATORS_FEES);
    dailyFees.add(numeraireToken, protocolFee, METRIC.PROTOCOL_FEES);
    dailyRevenue.add(numeraireToken, protocolFee, METRIC.PROTOCOL_FEES);
    dailyProtocolRevenue.add(numeraireToken, protocolFee, METRIC.PROTOCOL_FEES);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  };
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Change in the value of depositors' shares.",
    [METRIC.CURATORS_FEES]:
      'Fees accrued to the curator. Each vault sets its own rate, from 0 to 100 bps a year of vault value and from 0 to 20 percent of gains.',
    [METRIC.PROTOCOL_FEES]:
      "Protocol fee accrued on vault value and on gains. No protocol fee is charged, so this is zero until Aera sets one.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]:
      "Protocol fee accrued on vault value and on gains. No protocol fee is charged, so this is zero until Aera sets one.",
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: "Change in the value of depositors' shares.",
    [METRIC.CURATORS_FEES]: "Fees accrued to the curator and paid to that vault's fee recipient.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]:
      "Protocol fee accrued on vault value and on gains. No protocol fee is charged, so this is zero until Aera sets one.",
  },
};

const methodology = {
  Fees: "Yield on assets in Aera vaults: the change in what depositors' shares are worth, plus fees accrued to the curator and to the protocol.",
  Revenue:
    "The protocol's fee on Aera vaults. No protocol fee is charged, so this is zero until Aera sets one.",
  ProtocolRevenue:
    "The protocol's fee on Aera vaults. No protocol fee is charged, so this is zero until Aera sets one.",
  SupplySideRevenue:
    "The change in what depositors' shares are worth, plus fees accrued to the curator. Curator fees are set on each vault at 0 to 100 bps a year of vault value and 0 to 20 percent of gains.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: {
    [CHAIN.ETHEREUM]: { start: '2025-05-28' },
    [CHAIN.BASE]: { start: '2025-05-28' },
    [CHAIN.MORPH]: { start: '2026-06-26' },
    [CHAIN.ARBITRUM]: { start: '2025-09-13' },
  },
  allowNegativeValue: true, // share price can fall, so depositor yield can be negative
  methodology,
  breakdownMethodology,
};

export default adapter;
