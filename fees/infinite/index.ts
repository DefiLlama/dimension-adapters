import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getTransactionsWithRetry } from "../../helpers/getTxReceipts";
import { METRIC } from "../../helpers/metrics";

// Infinite Trading wallets, same address on every chain
const DAO_SAFE = "0xb5dB6e5a301E595B76F40319896a8dbDc277CEfB"; // DAO treasury Safe; cbEGGS fee address and Aero v2 factory treasury
const DAO_GAS_SAFE = "0x1E2cD0E5905AFB73a67c497D82be271Cc65302Eb"; // owned by the DAO Safe: receives per-call API fees, manages most Optimism/Polygon vaults
const OPERATIONS_WALLET = "0xE6C312d661bE5e3eC022e2F18e084713A434A340"; // manages the scalping/agent vaults; Aero v2 keeper and strategist
const PROTOCOL_WALLETS = [DAO_SAFE, DAO_GAS_SAFE, OPERATIONS_WALLET].map((a) => a.toLowerCase());

const LABELS = {
  VAULT_FEES: "Vault Management & Performance Fees",
  VAULT_FEES_TO_DHEDGE: "Vault Fees To dHEDGE",
  VAULT_ENTRY_EXIT: "Vault Entry/Exit Fees",
  HARVEST_FEES: "Auto-Compounder Harvest Fees",
  HARVEST_FEES_TO_CALLERS: "Harvest Fees To Callers",
  VAULT_CHARGES: "Auto-Compounder Vault Fees",
  VAULT_CHARGES_TO_KEEPERS: "Auto-Compounder Vault Fees To Keepers And Strategists",
  LP_FEES: "Auto-Compounder LP Fees",
  LP_FEES_TO_DEPOSITORS: "Auto-Compounder LP Fees To Depositors And Executors",
  BUYBACK: METRIC.TOKEN_BUY_BACK,
  CBEGGS: "cbEGGS Fees",
  CBEGGS_BURNED: "cbEGGS Fees Burned",
  API_FEES: "API Execution Fees",
  ZAP_FEES: "Zap Fees",
};

// dHEDGE v2 factories from the dHEDGE v2 SDK; Aero v2 auto-compounder factories deployed 2026-10-24
const chainConfig: Record<string, { start: string; dhedgeFactory: string; aeroFactory?: string }> = {
  [CHAIN.OPTIMISM]: { start: "2024-11-28", dhedgeFactory: "0x5e61a079A178f0E5784107a4963baAe0c5a680c6", aeroFactory: "0x337Fe450bCD603B1c637AB0F4C073d926a1aE3Dc" },
  [CHAIN.BASE]: { start: "2024-12-07", dhedgeFactory: "0x49Afe3abCf66CF09Fab86cb1139D8811C8afe56F", aeroFactory: "0xB60ce95161506EeC22A2D68A784DD21cf78adcA9" },
  [CHAIN.ARBITRUM]: { start: "2024-12-05", dhedgeFactory: "0xffFb5fB14606EB3a548C113026355020dDF27535" },
  [CHAIN.POLYGON]: { start: "2024-11-25", dhedgeFactory: "0xfdc7b8bFe0DD3513Cc669bB8d601Cb83e2F69cB0" },
  [CHAIN.ETHEREUM]: { start: "2026-04-30", dhedgeFactory: "0x96D33bCF84DdE326014248E2896F79bbb9c13D6d" },
};
const AERO_V2_START = 1792800000; // 2026-10-24, both Aero v2 factories deployed

const managerFeeMintedAbi = "event ManagerFeeMinted(address pool, address manager, uint256 available, uint256 daoFee, uint256 managerFee, uint256 tokenPriceAtLastFeeMint)";
const entryFeeMintedAbi = "event EntryFeeMinted(address recipient, uint256 entryFeeAmount)";
const exitFeeMintedAbi = "event ExitFeeMinted(address recipient, uint256 exitFeeAmount)";
const feesChargedAbi = "event FeesCharged(address indexed token, uint256 income, uint256 dao, uint256 strategist, uint256 keeper)";
const safeReceivedAbi = "event SafeReceived(address indexed sender, uint256 value)";

// cbEGGS (Base): 90% of every fee goes to the fee address, 10% is sent to 0x...dEaD
const CBEGGS = "0xdDbAbe113c376f51E5817242871879353098c296";
const CBEGGS_FEE_ADDRESS_SHARE_PCT = 90n;
const sendEthAbi = "event SendEth(address to, uint256 amount)";
const transferAbi = "event Transfer(address indexed from, address indexed to, uint256 value)";

// Velodrome auto-compounders (Optimism): native() is ITP, the burn share is burned with ITP.burn
const chargedFeesAbi = "event ChargedFees(uint256 callFees, uint256 infiniteFees, uint256 burnedFees)";
const VELO_COMPOUNDERS = [
  "0x569D92f0c94C04C74c2f3237983281875D9e2247", // ITP/VELO
  "0xFCEa66a3333a4A3d911ce86cEf8Bdbb8bC16aCA6", // ITP/DHT
  "0x2811a577cf57A2Aa34e94B0Eb56157066717563f", // ITP/wstETH
  "0x8A2e22BdA1fF16bdEf27b6072e087452fa874b69", // ITP/OP
  "0x3092F8dE262F363398F15DDE5E609a752938Cc11", // ITP/WBTC
  "0xC4628802a42F83E5bce3caB05A4ac2F6E485F276", // ITP/USDC
];

// Uniswap V3 auto-compounders (Base): Compounded reports gross LP fees; 1.5% goes to the DAO (DAO_FEE_BPS = 150), 0.5% to the executor
const compoundedAbi = "event Compounded(uint256 fee0, uint256 fee1, uint128 liquidityAdded)";
const feesDistributedAbi = "event FeesDistributed(address indexed executor, uint256 daoFee0, uint256 daoFee1, uint256 executorFee0, uint256 executorFee1)";
const zappedInAbi = "event ZappedIn(address indexed user, address indexed tokenIn, uint256 amountIn, uint256 zapFee, uint128 liquidityAdded, uint256 shares)";
const zappedOutAbi = "event ZappedOut(address indexed user, address indexed tokenOut, uint256 shares, uint256 amountOut, uint256 zapFee)";
const UNIV3_COMPOUNDERS = [
  "0xf0e3305e81744e4dfa2d01c0a145814357a89018", // ITP/USDC
  "0xD248B1e882c4444674D83eF912713113B719f7Ce", // cbEGGS/WETH
  "0x2fe57c7a0978d5bA39461572b87db41131b43646", // ITP/cbXRP
  "0xa1bca9f6d9618348e7c33284082e2959a3449aa8", // ITP/cbEGGS
  "0xd75d5d3ef0880ff25fd66d4fdf5b461ffb97674d", // ITP/AERO
];

const newMetrics = (options: FetchOptions) => ({
  dailyFees: options.createBalances(),
  dailyRevenue: options.createBalances(),
  dailySupplySideRevenue: options.createBalances(),
  dailyProtocolRevenue: options.createBalances(),
  dailyHoldersRevenue: options.createBalances(),
});
type Metrics = ReturnType<typeof newMetrics>;

const isProtocolWallet = (address: string) => PROTOCOL_WALLETS.includes(String(address).toLowerCase());

function addFeeSplit(m: Metrics, token: string, gross: bigint, kept: bigint, label: string, supplySideLabel: string) {
  m.dailyFees.add(token, gross, label);
  m.dailyRevenue.add(token, kept, label);
  m.dailyProtocolRevenue.add(token, kept, label);
  m.dailySupplySideRevenue.add(token, gross - kept, supplySideLabel);
}

function addProtocolFee(m: Metrics, token: string, amount: bigint, label: string) {
  m.dailyFees.add(token, amount, label);
  m.dailyRevenue.add(token, amount, label);
  m.dailyProtocolRevenue.add(token, amount, label);
}

async function addDhedgeVaultFees(options: FetchOptions, m: Metrics) {
  const managed = await options.api.multiCall({
    abi: "function getManagedPools(address manager) view returns (address[])",
    target: chainConfig[options.chain].dhedgeFactory,
    calls: PROTOCOL_WALLETS,
  });
  const pools: string[] = [...new Set<string>(managed.flat().map((p: string) => p.toLowerCase()))];
  if (!pools.length) return;

  const [feeLogs, entryLogs, exitLogs] = await Promise.all([
    options.getLogs({ targets: pools, eventAbi: managerFeeMintedAbi, flatten: false }),
    options.getLogs({ targets: pools, eventAbi: entryFeeMintedAbi, flatten: false }),
    options.getLogs({ targets: pools, eventAbi: exitFeeMintedAbi, flatten: false }),
  ]);
  const withFees = pools.filter((_, i) => feeLogs[i].length || entryLogs[i].length || exitLogs[i].length);
  if (!withFees.length) return;

  // fees are minted as vault shares, valued at the share price (USD, 18 decimals) at the window end;
  // tokenPriceAtLastFeeMint is the performance-fee high-water mark, not the share price
  const prices = await options.api.multiCall({ abi: "uint256:tokenPrice", calls: withFees });
  const toUsd = (amount: any, pool: string) => Number((BigInt(amount) * BigInt(prices[withFees.indexOf(pool)])) / 10n ** 18n) / 1e18;

  pools.forEach((pool, i) => {
    for (const log of feeLogs[i]) {
      if (!isProtocolWallet(log.manager)) continue;
      const managerFeeUsd = toUsd(log.managerFee, pool);
      const dhedgeFeeUsd = toUsd(log.daoFee, pool);
      m.dailyFees.addUSDValue(managerFeeUsd + dhedgeFeeUsd, LABELS.VAULT_FEES);
      m.dailyRevenue.addUSDValue(managerFeeUsd, LABELS.VAULT_FEES);
      m.dailyProtocolRevenue.addUSDValue(managerFeeUsd, LABELS.VAULT_FEES);
      m.dailySupplySideRevenue.addUSDValue(dhedgeFeeUsd, LABELS.VAULT_FEES_TO_DHEDGE);
    }
    // one event per recipient: Infinite's wallets keep their part, the rest goes to dHEDGE
    const entryExitFees = [
      ...entryLogs[i].map((l: any) => [l.recipient, l.entryFeeAmount]),
      ...exitLogs[i].map((l: any) => [l.recipient, l.exitFeeAmount]),
    ];
    for (const [recipient, amount] of entryExitFees) {
      const usd = toUsd(amount, pool);
      m.dailyFees.addUSDValue(usd, LABELS.VAULT_ENTRY_EXIT);
      if (isProtocolWallet(recipient)) {
        m.dailyRevenue.addUSDValue(usd, LABELS.VAULT_ENTRY_EXIT);
        m.dailyProtocolRevenue.addUSDValue(usd, LABELS.VAULT_ENTRY_EXIT);
      } else {
        m.dailySupplySideRevenue.addUSDValue(usd, LABELS.VAULT_FEES_TO_DHEDGE);
      }
    }
  });
}

// Aero v2 auto-compounders: only vaults the DAO marks official; counts the dao, strategist and keeper charges,
// not FeesCharged.income (harvested AERO/VELO gauge emissions)
async function addAeroVaultFees(options: FetchOptions, m: Metrics) {
  const factory = chainConfig[options.chain].aeroFactory;
  if (!factory || options.endTimestamp <= AERO_V2_START) return;
  const count = await options.api.call({ target: factory, abi: "uint256:vaultCount" });
  const vaults: string[] = await options.api.multiCall({
    target: factory,
    abi: "function vaults(uint256) view returns (address)",
    calls: Array.from({ length: Number(count) }, (_, i) => i),
  });
  const official = await options.api.multiCall({ target: factory, abi: "function isOfficial(address) view returns (bool)", calls: vaults });
  const officialVaults = vaults.filter((_, i) => official[i]);
  if (!officialVaults.length) return;
  const strategists: string[] = await options.api.multiCall({ abi: "function strategist() view returns (address)", calls: officialVaults });
  const logs = await options.getLogs({ targets: officialVaults, eventAbi: feesChargedAbi, flatten: false });
  logs.forEach((vaultLogs: any[], i: number) => {
    const strategistIsProtocol = isProtocolWallet(strategists[i]);
    for (const log of vaultLogs) {
      const charged = BigInt(log.dao) + BigInt(log.strategist) + BigInt(log.keeper);
      const kept = BigInt(log.dao) + (strategistIsProtocol ? BigInt(log.strategist) : 0n);
      addFeeSplit(m, log.token, charged, kept, LABELS.VAULT_CHARGES, LABELS.VAULT_CHARGES_TO_KEEPERS);
    }
  });
}

// per-call API fees: plain native transfers the payer sends straight to the DAO gas Safe;
// ETH from contracts (router refunds, bridge outputs, WETH unwraps) and from Infinite's own wallets is not a fee
async function addApiFees(options: FetchOptions, m: Metrics) {
  const received = (await options.getLogs({ target: DAO_GAS_SAFE, eventAbi: safeReceivedAbi, onlyArgs: false }))
    .filter((log: any) => !isProtocolWallet(log.args.sender));
  if (!received.length) return;
  const txs = await getTransactionsWithRetry(options.chain, received.map((log: any) => log.transactionHash));
  received.forEach((log: any, i: number) => {
    const tx: any = txs[i];
    if (!tx) throw new Error(`infinite: transaction ${log.transactionHash} not found`);
    const sender = String(log.args.sender).toLowerCase();
    if (String(tx.from).toLowerCase() !== sender || String(tx.to).toLowerCase() !== DAO_GAS_SAFE.toLowerCase()) return;
    m.dailyFees.addGasToken(log.args.value, LABELS.API_FEES);
    m.dailyRevenue.addGasToken(log.args.value, LABELS.API_FEES);
    m.dailyProtocolRevenue.addGasToken(log.args.value, LABELS.API_FEES);
  });
}

async function addVeloCompounderFees(options: FetchOptions, m: Metrics) {
  const logs = await options.getLogs({ targets: VELO_COMPOUNDERS, eventAbi: chargedFeesAbi, flatten: false });
  const active = VELO_COMPOUNDERS.filter((_, i) => logs[i].length);
  if (!active.length) return;
  const natives = await options.api.multiCall({ abi: "address:native", calls: active });
  active.forEach((vault, j) => {
    const itp = natives[j];
    for (const log of logs[VELO_COMPOUNDERS.indexOf(vault)]) {
      m.dailyFees.add(itp, BigInt(log.callFees) + BigInt(log.infiniteFees) + BigInt(log.burnedFees), LABELS.HARVEST_FEES);
      m.dailyRevenue.add(itp, log.infiniteFees, LABELS.HARVEST_FEES);
      m.dailyProtocolRevenue.add(itp, log.infiniteFees, LABELS.HARVEST_FEES);
      m.dailyRevenue.add(itp, log.burnedFees, LABELS.BUYBACK);
      m.dailyHoldersRevenue.add(itp, log.burnedFees, LABELS.BUYBACK);
      m.dailySupplySideRevenue.add(itp, log.callFees, LABELS.HARVEST_FEES_TO_CALLERS);
    }
  });
}

async function addCbEggsFees(options: FetchOptions, m: Metrics) {
  const sendEthLogs = await options.getLogs({ target: CBEGGS, eventAbi: sendEthAbi, onlyArgs: false });
  if (!sendEthLogs.length) return;
  const feeAddress = String(await options.api.call({ target: CBEGGS, abi: "function FEE_ADDRESS() view returns (address)" })).toLowerCase();
  // the fee address also trades cbEGGS; in those txs the fee comes back to itself
  const transfers = await options.getLogs({ target: CBEGGS, eventAbi: transferAbi, onlyArgs: false });
  const ownTradeTxs = new Set(transfers
    .filter((l: any) => [String(l.args.from).toLowerCase(), String(l.args.to).toLowerCase()].includes(feeAddress))
    .map((l: any) => l.transactionHash.toLowerCase()));
  for (const log of sendEthLogs) {
    if (String(log.args.to).toLowerCase() !== feeAddress || ownTradeTxs.has(log.transactionHash.toLowerCase())) continue;
    const toFeeAddress = BigInt(log.args.amount);
    const burned = (toFeeAddress * 100n) / CBEGGS_FEE_ADDRESS_SHARE_PCT - toFeeAddress;
    m.dailyFees.addGasToken(toFeeAddress + burned, LABELS.CBEGGS);
    m.dailyRevenue.addGasToken(toFeeAddress, LABELS.CBEGGS);
    m.dailyProtocolRevenue.addGasToken(toFeeAddress, LABELS.CBEGGS);
    m.dailyRevenue.addGasToken(burned, LABELS.CBEGGS_BURNED);
    m.dailyProtocolRevenue.addGasToken(burned, LABELS.CBEGGS_BURNED);
  }
}

async function addUniV3CompounderFees(options: FetchOptions, m: Metrics) {
  const [compoundLogs, distLogs, zapInLogs, zapOutLogs] = await Promise.all([
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: compoundedAbi, flatten: false }),
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: feesDistributedAbi, flatten: false }),
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: zappedInAbi }),
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: zappedOutAbi }),
  ]);
  for (const log of zapInLogs) addProtocolFee(m, log.tokenIn, log.zapFee, LABELS.ZAP_FEES);
  for (const log of zapOutLogs) addProtocolFee(m, log.tokenOut, log.zapFee, LABELS.ZAP_FEES);

  const active = UNIV3_COMPOUNDERS.filter((_, i) => compoundLogs[i].length || distLogs[i].length);
  if (!active.length) return;
  const pools = await options.api.multiCall({ abi: "address:pool", calls: active });
  const token0s = await options.api.multiCall({ abi: "address:token0", calls: pools });
  const token1s = await options.api.multiCall({ abi: "address:token1", calls: pools });
  active.forEach((vault, j) => {
    const i = UNIV3_COMPOUNDERS.indexOf(vault);
    let gross0 = 0n, gross1 = 0n, dao0 = 0n, dao1 = 0n;
    for (const log of compoundLogs[i]) { gross0 += BigInt(log.fee0); gross1 += BigInt(log.fee1); }
    for (const log of distLogs[i]) { dao0 += BigInt(log.daoFee0); dao1 += BigInt(log.daoFee1); }
    addFeeSplit(m, token0s[j], gross0, dao0, LABELS.LP_FEES, LABELS.LP_FEES_TO_DEPOSITORS);
    addFeeSplit(m, token1s[j], gross1, dao1, LABELS.LP_FEES, LABELS.LP_FEES_TO_DEPOSITORS);
  });
}

const fetch = async (options: FetchOptions) => {
  const m = newMetrics(options);
  if (options.chain === CHAIN.OPTIMISM) await addVeloCompounderFees(options, m);
  if (options.chain === CHAIN.BASE) {
    await addCbEggsFees(options, m);
    await addUniV3CompounderFees(options, m);
  }
  await addAeroVaultFees(options, m);
  await addDhedgeVaultFees(options, m);
  await addApiFees(options, m);
  return m;
};

const methodology = {
  Fees: "Management, performance, entry and exit fees of the dHEDGE vaults Infinite Trading manages (dHEDGE's share included), the fees Infinite's Aero and Velodrome auto-compounder vaults charge on harvested rewards, trading fees earned by Infinite's Uniswap V3 auto-compounder positions, auto-compounder zap fees, cbEGGS buy and sell fees, and per-call API execution fees.",
  Revenue: "Fees kept by Infinite Trading: the manager share of vault fees, the DAO share of auto-compounder fees, zap fees, API fees, cbEGGS fees (90% to the DAO, 10% burned), and the Velodrome auto-compounder fees used to buy back and burn ITP.",
  SupplySideRevenue: "dHEDGE's share of vault fees, Uniswap V3 trading fees compounded for depositors, and auto-compounder fees paid to harvest callers, keepers, executors and outside strategists.",
  ProtocolRevenue: "Fees paid to the Infinite Trading DAO wallets, plus the 10% of cbEGGS fees the protocol burns.",
  HoldersRevenue: "Velodrome auto-compounder harvest fees used to buy ITP and burn it.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.VAULT_FEES]: "Management and performance fees minted by dHEDGE vaults managed by Infinite wallets, valued at the vault token price, including dHEDGE's share.",
    [LABELS.VAULT_ENTRY_EXIT]: "Entry and exit fees of Infinite-managed dHEDGE vaults, including dHEDGE's share.",
    [LABELS.HARVEST_FEES]: "Fees the Velodrome auto-compounders charge on each harvest (caller reward, DAO share and ITP burn share).",
    [LABELS.VAULT_CHARGES]: "Fees the Aero v2 auto-compounders charge on harvested rewards (DAO, strategist and keeper shares).",
    [LABELS.LP_FEES]: "Trading fees earned by the Uniswap V3 positions of Infinite's auto-compounders.",
    [LABELS.CBEGGS]: "Buy and sell fees of the cbEGGS contract.",
    [LABELS.API_FEES]: "Per-call fees for trades executed through the Infinite Trading API, paid in the native gas token to the DAO gas Safe.",
    [LABELS.ZAP_FEES]: "Zap-in and zap-out fees of the Uniswap V3 auto-compounders.",
  },
  Revenue: {
    [LABELS.VAULT_FEES]: "Manager share of dHEDGE vault management and performance fees.",
    [LABELS.VAULT_ENTRY_EXIT]: "Entry and exit fees paid to the manager.",
    [LABELS.HARVEST_FEES]: "DAO share of Velodrome auto-compounder harvest fees.",
    [LABELS.VAULT_CHARGES]: "DAO share (and Infinite strategist share) of Aero v2 auto-compounder fees.",
    [LABELS.LP_FEES]: "DAO share (1.5%) of the trading fees compounded by the Uniswap V3 auto-compounders.",
    [LABELS.BUYBACK]: "Velodrome auto-compounder harvest fees used to buy back and burn ITP.",
    [LABELS.CBEGGS]: "90% of cbEGGS fees, sent to the fee address.",
    [LABELS.CBEGGS_BURNED]: "10% of cbEGGS fees, sent to 0x...dEaD and burned.",
    [LABELS.API_FEES]: "API execution fees received by the DAO gas Safe.",
    [LABELS.ZAP_FEES]: "Zap fees sent to the DAO.",
  },
  SupplySideRevenue: {
    [LABELS.VAULT_FEES_TO_DHEDGE]: "dHEDGE protocol share of vault management, performance, entry and exit fees.",
    [LABELS.HARVEST_FEES_TO_CALLERS]: "Velodrome auto-compounder harvest fee paid to whoever calls harvest.",
    [LABELS.VAULT_CHARGES_TO_KEEPERS]: "Aero v2 auto-compounder fees paid to keepers and to strategists that are not Infinite wallets.",
    [LABELS.LP_FEES_TO_DEPOSITORS]: "Uniswap V3 trading fees compounded for depositors, plus the executor reward.",
  },
  ProtocolRevenue: {
    [LABELS.VAULT_FEES]: "Manager share of dHEDGE vault management and performance fees.",
    [LABELS.VAULT_ENTRY_EXIT]: "Entry and exit fees paid to the manager.",
    [LABELS.HARVEST_FEES]: "DAO share of Velodrome auto-compounder harvest fees.",
    [LABELS.VAULT_CHARGES]: "DAO share (and Infinite strategist share) of Aero v2 auto-compounder fees.",
    [LABELS.LP_FEES]: "DAO share (1.5%) of the trading fees compounded by the Uniswap V3 auto-compounders.",
    [LABELS.CBEGGS]: "90% of cbEGGS fees, sent to the fee address.",
    [LABELS.CBEGGS_BURNED]: "10% of cbEGGS fees, sent to 0x...dEaD and burned by the protocol.",
    [LABELS.API_FEES]: "API execution fees received by the DAO gas Safe.",
    [LABELS.ZAP_FEES]: "Zap fees sent to the DAO.",
  },
  HoldersRevenue: {
    [LABELS.BUYBACK]: "Velodrome auto-compounder harvest fees used to buy ITP and burn it.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  doublecounted: true, // fees/dhedge also counts the manager fees of these vaults
  fetch,
  adapter: chainConfig,
  methodology,
  breakdownMethodology,
};

export default adapter;
