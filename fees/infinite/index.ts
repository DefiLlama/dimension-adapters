import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getTransactionsWithRetry } from "../../helpers/getTxReceipts";

// Infinite Trading wallets. The DAO Safe and the DAO gas Safe have the same address on every chain.
const DAO_SAFE = "0xb5dB6e5a301E595B76F40319896a8dbDc277CEfB"; // DAO treasury Safe; also the cbEGGS fee address and the Aero v2 factory treasury
const DAO_GAS_SAFE = "0x1E2cD0E5905AFB73a67c497D82be271Cc65302Eb"; // Safe owned by the DAO Safe: receives per-call API fees, manages most Optimism/Polygon vaults
const OPERATIONS_WALLET = "0xE6C312d661bE5e3eC022e2F18e084713A434A340"; // Infinite Trading operations wallet: manages the scalping/agent vaults, Aero v2 keeper and strategist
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

// dHEDGE v2 factories (addresses from the dHEDGE v2 SDK); vaults run by Infinite are found with getManagedPools.
const DHEDGE_FACTORY: Record<string, string> = {
  [CHAIN.OPTIMISM]: "0x5e61a079A178f0E5784107a4963baAe0c5a680c6",
  [CHAIN.BASE]: "0x49Afe3abCf66CF09Fab86cb1139D8811C8afe56F",
  [CHAIN.ARBITRUM]: "0xffFb5fB14606EB3a548C113026355020dDF27535",
  [CHAIN.POLYGON]: "0xfdc7b8bFe0DD3513Cc669bB8d601Cb83e2F69cB0",
  [CHAIN.ETHEREUM]: "0x96D33bCF84DdE326014248E2896F79bbb9c13D6d",
};
const managerFeeMintedAbi = "event ManagerFeeMinted(address pool, address manager, uint256 available, uint256 daoFee, uint256 managerFee, uint256 tokenPriceAtLastFeeMint)";
const entryFeeMintedAbi = "event EntryFeeMinted(address recipient, uint256 entryFeeAmount)";
const exitFeeMintedAbi = "event ExitFeeMinted(address recipient, uint256 exitFeeAmount)";

// cbEGGS (Base): 90% of every fee goes to the fee address, the other 10% is sent to 0x...dEaD and burned
const CBEGGS = "0xdDbAbe113c376f51E5817242871879353098c296";
const CBEGGS_FEE_SHARE = 0.9;
const sendEthAbi = "event SendEth(address to, uint256 amount)";
const transferAbi = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad32 = (addr: string) => "0x" + addr.toLowerCase().replace("0x", "").padStart(64, "0");

// Velodrome auto-compounders (Optimism). The vault is also the strategy; native() is ITP and the burn share is burned with ITP.burn.
const feeChargedAbi = "event ChargedFees(uint256 callFees, uint256 infiniteFees, uint256 burnedFees)";
const VELO_COMPOUNDERS = [
  "0x569D92f0c94C04C74c2f3237983281875D9e2247", // ITP/VELO
  "0xFCEa66a3333a4A3d911ce86cEf8Bdbb8bC16aCA6", // ITP/DHT
  "0x2811a577cf57A2Aa34e94B0Eb56157066717563f", // ITP/wstETH
  "0x8A2e22BdA1fF16bdEf27b6072e087452fa874b69", // ITP/OP
  "0x3092F8dE262F363398F15DDE5E609a752938Cc11", // ITP/WBTC
  "0xC4628802a42F83E5bce3caB05A4ac2F6E485F276", // ITP/USDC
];

// Aero v2 auto-compounder factories (Optimism, Base). Only vaults the DAO marks official are counted, as in the TVL adapter.
// Each harvest emits FeesCharged per token: income is the harvested yield (mostly AERO/VELO gauge emissions, which are not fees);
// dao, strategist and keeper are the fees the vault charges on it.
const AERO_FACTORIES: Record<string, string> = {
  [CHAIN.OPTIMISM]: "0x337Fe450bCD603B1c637AB0F4C073d926a1aE3Dc",
  [CHAIN.BASE]: "0xB60ce95161506EeC22A2D68A784DD21cf78adcA9",
};
const AERO_V2_START = 1792800000; // 2026-10-24, both v2 factories deployed (no Aero v2 vaults before)
const feesChargedAbi = "event FeesCharged(address indexed token, uint256 income, uint256 dao, uint256 strategist, uint256 keeper)";

// Uniswap V3 auto-compounders (Base): Compounded reports the gross LP fees; 1.5% goes to the DAO, 0.5% to the executor.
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

// Native ETH received by the DAO gas Safe (Safe SafeReceived event). Senders are the API users' gas wallets;
// transfers from Infinite's own wallets are funding moves, not fees.
const safeReceivedAbi = "event SafeReceived(address indexed sender, uint256 value)";
// Wrapped native tokens: ETH they send to the Safe is the Safe's own unwrap (withdraw), not a fee
const WRAPPED_NATIVE: Record<string, string> = {
  [CHAIN.OPTIMISM]: "0x4200000000000000000000000000000000000006",
  [CHAIN.BASE]: "0x4200000000000000000000000000000000000006",
  [CHAIN.ARBITRUM]: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
  [CHAIN.POLYGON]: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270",
  [CHAIN.ETHEREUM]: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
};

type Metrics = {
  dailyFees: any;
  dailyRevenue: any;
  dailySupplySideRevenue: any;
  dailyProtocolRevenue: any;
  dailyHoldersRevenue: any;
};

function newMetrics(options: FetchOptions): Metrics {
  return {
    dailyFees: options.createBalances(),
    dailyRevenue: options.createBalances(),
    dailySupplySideRevenue: options.createBalances(),
    dailyProtocolRevenue: options.createBalances(),
    dailyHoldersRevenue: options.createBalances(),
  };
}

// fees, revenue and protocol revenue at once (all of it is kept by the DAO)
function addProtocolFee(m: Metrics, token: string, amount: any, label: string) {
  m.dailyFees.add(token, amount, label);
  m.dailyRevenue.add(token, amount, label);
  m.dailyProtocolRevenue.add(token, amount, label);
}

async function addDhedgeVaultFees(options: FetchOptions, m: Metrics) {
  const factory = DHEDGE_FACTORY[options.chain];
  if (!factory) return;
  const managed = await options.api.multiCall({
    abi: "function getManagedPools(address manager) view returns (address[])",
    target: factory,
    calls: PROTOCOL_WALLETS,
  });
  const pools: string[] = [...new Set<string>(managed.flat().map((p: string) => p.toLowerCase()))];
  if (!pools.length) return;

  // Fees are minted as vault tokens and valued at the vault token price (USD, 18 decimals) at the end of the window.
  // tokenPriceAtLastFeeMint in ManagerFeeMinted is the performance-fee high-water mark, not the share price, so it is not used.
  const [feeLogs, entryLogs, exitLogs] = await Promise.all([
    options.getLogs({ targets: pools, eventAbi: managerFeeMintedAbi, onlyArgs: true, flatten: false }),
    options.getLogs({ targets: pools, eventAbi: entryFeeMintedAbi, onlyArgs: true, flatten: false }),
    options.getLogs({ targets: pools, eventAbi: exitFeeMintedAbi, onlyArgs: true, flatten: false }),
  ]);
  const withFees = pools.filter((_, i) => feeLogs[i]?.length || entryLogs[i]?.length || exitLogs[i]?.length);
  if (!withFees.length) return;
  const prices = await options.toApi.multiCall({ abi: "uint256:tokenPrice", calls: withFees });
  const toUsd = (amount: any, pool: string) => Number((BigInt(amount) * BigInt(prices[withFees.indexOf(pool)])) / 10n ** 18n) / 1e18;

  pools.forEach((pool, i) => {
    // Management and performance fees: the manager share is Infinite's, the daoFee share goes to dHEDGE.
    for (const log of feeLogs[i] || []) {
      if (!PROTOCOL_WALLETS.includes(String(log.manager).toLowerCase())) continue;
      const managerFeeUsd = toUsd(log.managerFee, pool);
      const dhedgeFeeUsd = toUsd(log.daoFee, pool);
      m.dailyFees.addUSDValue(managerFeeUsd + dhedgeFeeUsd, LABELS.VAULT_FEES);
      m.dailyRevenue.addUSDValue(managerFeeUsd, LABELS.VAULT_FEES);
      m.dailyProtocolRevenue.addUSDValue(managerFeeUsd, LABELS.VAULT_FEES);
      m.dailySupplySideRevenue.addUSDValue(dhedgeFeeUsd, LABELS.VAULT_FEES_TO_DHEDGE);
    }
    // Entry and exit fees: one event per recipient; Infinite's wallets keep their part, the rest goes to dHEDGE.
    const rows = [
      ...(entryLogs[i] || []).map((l: any) => [l.recipient, l.entryFeeAmount]),
      ...(exitLogs[i] || []).map((l: any) => [l.recipient, l.exitFeeAmount]),
    ];
    for (const [recipient, amount] of rows) {
      const usd = toUsd(amount, pool);
      m.dailyFees.addUSDValue(usd, LABELS.VAULT_ENTRY_EXIT);
      if (PROTOCOL_WALLETS.includes(String(recipient).toLowerCase())) {
        m.dailyRevenue.addUSDValue(usd, LABELS.VAULT_ENTRY_EXIT);
        m.dailyProtocolRevenue.addUSDValue(usd, LABELS.VAULT_ENTRY_EXIT);
      } else {
        m.dailySupplySideRevenue.addUSDValue(usd, LABELS.VAULT_FEES_TO_DHEDGE);
      }
    }
  });
}

async function addAeroVaultFees(options: FetchOptions, m: Metrics) {
  const factory = AERO_FACTORIES[options.chain];
  if (!factory || options.endTimestamp <= AERO_V2_START) return;
  const count = await options.toApi.call({ target: factory, abi: "uint256:vaultCount" });
  const vaults: string[] = await options.toApi.multiCall({
    target: factory,
    abi: "function vaults(uint256) view returns (address)",
    calls: Array.from({ length: Number(count) }, (_, i) => i),
  });
  if (!vaults.length) return;
  const official = await options.toApi.multiCall({ target: factory, abi: "function isOfficial(address) view returns (bool)", calls: vaults });
  const ours = vaults.filter((_, i) => official[i]);
  if (!ours.length) return;
  const strategists: string[] = await options.toApi.multiCall({ abi: "address:strategist", calls: ours });
  const logs = await options.getLogs({ targets: ours, eventAbi: feesChargedAbi, onlyArgs: true, flatten: false });
  logs.forEach((vaultLogs: any[], i: number) => {
    // The strategist share is protocol revenue only when the strategist is an Infinite wallet.
    const strategistIsProtocol = PROTOCOL_WALLETS.includes(String(strategists[i]).toLowerCase());
    for (const log of vaultLogs) {
      const charged = BigInt(log.dao) + BigInt(log.strategist) + BigInt(log.keeper);
      const kept = BigInt(log.dao) + (strategistIsProtocol ? BigInt(log.strategist) : 0n);
      m.dailyFees.add(log.token, charged, LABELS.VAULT_CHARGES);
      m.dailyRevenue.add(log.token, kept, LABELS.VAULT_CHARGES);
      m.dailyProtocolRevenue.add(log.token, kept, LABELS.VAULT_CHARGES);
      m.dailySupplySideRevenue.add(log.token, charged - kept, LABELS.VAULT_CHARGES_TO_KEEPERS);
    }
  });
}

async function addApiFees(options: FetchOptions, m: Metrics) {
  // Per-call API fees: one native transfer from the caller's gas wallet to the DAO gas Safe per charged call.
  const received = await options.getLogs({ target: DAO_GAS_SAFE, eventAbi: safeReceivedAbi, onlyArgs: true });
  for (const log of received) {
    const sender = String(log.sender).toLowerCase();
    if (PROTOCOL_WALLETS.includes(sender) || sender === WRAPPED_NATIVE[options.chain]?.toLowerCase()) continue;
    m.dailyFees.addGasToken(log.value, LABELS.API_FEES);
    m.dailyRevenue.addGasToken(log.value, LABELS.API_FEES);
    m.dailyProtocolRevenue.addGasToken(log.value, LABELS.API_FEES);
  }

}


const fetchOptimism = async (options: FetchOptions): Promise<FetchResultV2> => {
  const m = newMetrics(options);
  // logs first: native() is only called on vaults that harvested in the window (older windows predate some vaults)
  const logs = await options.getLogs({ targets: VELO_COMPOUNDERS, eventAbi: feeChargedAbi, onlyArgs: true, flatten: false });
  const active = VELO_COMPOUNDERS.filter((_, i) => logs[i]?.length);
  const activeNatives = active.length ? await options.toApi.multiCall({ abi: "address:native", calls: active }) : [];
  const natives = VELO_COMPOUNDERS.map((v) => activeNatives[active.indexOf(v)]);
  logs.forEach((vaultLogs: any[], i: number) => {
    for (const log of vaultLogs) {
      const callFees = BigInt(log.callFees);
      const infiniteFees = BigInt(log.infiniteFees);
      const burnedFees = BigInt(log.burnedFees);
      m.dailyFees.add(natives[i], callFees + infiniteFees + burnedFees, LABELS.HARVEST_FEES);
      m.dailyRevenue.add(natives[i], infiniteFees, LABELS.HARVEST_FEES);
      m.dailyRevenue.add(natives[i], burnedFees, LABELS.BUYBACK);
      m.dailyProtocolRevenue.add(natives[i], infiniteFees, LABELS.HARVEST_FEES);
      m.dailyHoldersRevenue.add(natives[i], burnedFees, LABELS.BUYBACK);
      m.dailySupplySideRevenue.add(natives[i], callFees, LABELS.HARVEST_FEES_TO_CALLERS);
    }
  });
  await addAeroVaultFees(options, m);
  await addDhedgeVaultFees(options, m);
  await addApiFees(options, m);
  return m;
};

const fetchBase = async (options: FetchOptions): Promise<FetchResultV2> => {
  const m = newMetrics(options);

  // cbEGGS. The fee address also trades cbEGGS: in its own buys and sells the fee comes back to itself, so those txs are skipped.
  // logs first: FEE_ADDRESS() is only read when cbEGGS paid fees in the window (Base windows start before cbEGGS existed)
  const sendEthLogs = await options.getLogs({ target: CBEGGS, eventAbi: sendEthAbi, entireLog: true, parseLog: true });
  const feeAddress = sendEthLogs.length
    ? String(await options.toApi.call({ target: CBEGGS, abi: "function FEE_ADDRESS() view returns (address)" })).toLowerCase()
    : "";
  const [feeAddressSells, feeAddressBuys] = feeAddress
    ? await Promise.all([
      options.getLogs({ target: CBEGGS, eventAbi: transferAbi, topics: [TRANSFER_TOPIC, pad32(feeAddress)] as any, entireLog: true }),
      options.getLogs({ target: CBEGGS, eventAbi: transferAbi, topics: [TRANSFER_TOPIC, null, pad32(feeAddress)] as any, entireLog: true }),
    ])
    : [[], []];
  // Sells from the fee address are always its own trades. A buy minted to the fee address is its own trade only when the
  // fee address sent the transaction (as an EOA, or as a Safe through execTransaction); a third party may buy(FEE_ADDRESS) and pays a real fee.
  const ownTradeTxs = new Set(feeAddressSells.map((l: any) => String(l.transactionHash).toLowerCase()));
  const buyHashes = [...new Set(feeAddressBuys.map((l: any) => String(l.transactionHash).toLowerCase()))].filter((h) => !ownTradeTxs.has(h));
  if (buyHashes.length) {
    const txs = await getTransactionsWithRetry(options.chain, buyHashes);
    txs.forEach((tx: any, i: number) => {
      if (!tx) throw new Error(`cbEGGS: transaction ${buyHashes[i]} not found`);
      if (String(tx.from).toLowerCase() === feeAddress || String(tx.to).toLowerCase() === feeAddress) ownTradeTxs.add(buyHashes[i]);
    });
  }
  for (const raw of sendEthLogs) {
    const log = raw.args ?? raw;
    if (String(log.to).toLowerCase() !== feeAddress) continue;
    if (ownTradeTxs.has(String(raw.transactionHash).toLowerCase())) continue;
    const toFeeAddress = BigInt(log.amount);
    const total = (toFeeAddress * 10n) / BigInt(CBEGGS_FEE_SHARE * 10);
    m.dailyFees.addGasToken(total, LABELS.CBEGGS);
    m.dailyRevenue.addGasToken(toFeeAddress, LABELS.CBEGGS);
    m.dailyRevenue.addGasToken(total - toFeeAddress, LABELS.CBEGGS_BURNED);
    m.dailyProtocolRevenue.addGasToken(toFeeAddress, LABELS.CBEGGS);
    m.dailyProtocolRevenue.addGasToken(total - toFeeAddress, LABELS.CBEGGS_BURNED);
  }

  // Uniswap V3 auto-compounders. Logs first: the vaults' pool tokens are only read for vaults that compounded in the window.
  const [compoundLogs, distLogs, zapInLogs, zapOutLogs] = await Promise.all([
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: compoundedAbi, onlyArgs: true, flatten: false }),
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: feesDistributedAbi, onlyArgs: true, flatten: false }),
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: zappedInAbi, onlyArgs: true }),
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: zappedOutAbi, onlyArgs: true }),
  ]);
  const compounded = UNIV3_COMPOUNDERS.filter((_, i) => compoundLogs[i]?.length || distLogs[i]?.length);
  const poolAddrs = compounded.length ? await options.toApi.multiCall({ abi: "address:pool", calls: compounded }) : [];
  const t0 = poolAddrs.length ? await options.toApi.multiCall({ abi: "address:token0", calls: poolAddrs }) : [];
  const t1 = poolAddrs.length ? await options.toApi.multiCall({ abi: "address:token1", calls: poolAddrs }) : [];
  const token0s = UNIV3_COMPOUNDERS.map((v) => t0[compounded.indexOf(v)]);
  const token1s = UNIV3_COMPOUNDERS.map((v) => t1[compounded.indexOf(v)]);
  UNIV3_COMPOUNDERS.forEach((_vault, i) => {
    if (!compounded.includes(UNIV3_COMPOUNDERS[i])) return;
    // Compounded and FeesDistributed are emitted together on every successful compound
    let gross0 = 0n, gross1 = 0n, dao0 = 0n, dao1 = 0n;
    for (const log of compoundLogs[i] || []) { gross0 += BigInt(log.fee0); gross1 += BigInt(log.fee1); }
    for (const log of distLogs[i] || []) { dao0 += BigInt(log.daoFee0); dao1 += BigInt(log.daoFee1); }
    m.dailyFees.add(token0s[i], gross0, LABELS.LP_FEES);
    m.dailyFees.add(token1s[i], gross1, LABELS.LP_FEES);
    m.dailyRevenue.add(token0s[i], dao0, LABELS.LP_FEES);
    m.dailyRevenue.add(token1s[i], dao1, LABELS.LP_FEES);
    m.dailyProtocolRevenue.add(token0s[i], dao0, LABELS.LP_FEES);
    m.dailyProtocolRevenue.add(token1s[i], dao1, LABELS.LP_FEES);
    m.dailySupplySideRevenue.add(token0s[i], gross0 - dao0, LABELS.LP_FEES_TO_DEPOSITORS);
    m.dailySupplySideRevenue.add(token1s[i], gross1 - dao1, LABELS.LP_FEES_TO_DEPOSITORS);
  });
  for (const log of zapInLogs) addProtocolFee(m, log.tokenIn, log.zapFee, LABELS.ZAP_FEES);
  for (const log of zapOutLogs) addProtocolFee(m, log.tokenOut, log.zapFee, LABELS.ZAP_FEES);

  await addAeroVaultFees(options, m);
  await addDhedgeVaultFees(options, m);
  await addApiFees(options, m);
  return m;
};

const fetchOther = async (options: FetchOptions): Promise<FetchResultV2> => {
  const m = newMetrics(options);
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

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  // dHEDGE's own fee adapter also counts the manager fees of these vaults
  doublecounted: true,
  adapter: {
    [CHAIN.OPTIMISM]: { fetch: fetchOptimism, start: "2024-11-28" },
    [CHAIN.BASE]: { fetch: fetchBase, start: "2024-12-07" },
    [CHAIN.ARBITRUM]: { fetch: fetchOther, start: "2024-12-05" },
    [CHAIN.POLYGON]: { fetch: fetchOther, start: "2024-11-25" },
    [CHAIN.ETHEREUM]: { fetch: fetchOther, start: "2026-04-30" },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
