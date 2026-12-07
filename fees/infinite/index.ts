import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { addTokensReceived } from "../../helpers/token";

// Infinite Trading wallets. The DAO Safe and the DAO gas Safe have the same address on every chain.
const DAO_SAFE = "0xb5dB6e5a301E595B76F40319896a8dbDc277CEfB"; // DAO treasury Safe; also the cbEGGS fee address and the Aero v2 factory treasury
const DAO_GAS_SAFE = "0x1E2cD0E5905AFB73a67c497D82be271Cc65302Eb"; // Safe owned by the DAO Safe: receives per-call API fees, manages most Optimism/Polygon vaults
const OPERATIONS_WALLET = "0xE6C312d661bE5e3eC022e2F18e084713A434A340"; // Infinite Trading operations wallet: manages the scalping/agent vaults, Aero v2 keeper and strategist
const PROTOCOL_WALLETS = [DAO_SAFE, DAO_GAS_SAFE, OPERATIONS_WALLET].map((a) => a.toLowerCase());
const DAO_WALLETS = [DAO_SAFE, DAO_GAS_SAFE];

const LABELS = {
  VAULT_FEES: "Vault Management & Performance Fees",
  VAULT_FEES_TO_DHEDGE: "Vault Fees To dHEDGE",
  VAULT_ENTRY_EXIT: "Vault Entry/Exit Fees",
  HARVEST_FEES: "Auto-Compounder Harvest Fees",
  HARVEST_FEES_TO_CALLERS: "Harvest Fees To Callers",
  COMPOUNDER_YIELD: "Auto-Compounder Yield",
  COMPOUNDER_YIELD_TO_DEPOSITORS: "Auto-Compounder Yield To Depositors And Keepers",
  BUYBACK: METRIC.TOKEN_BUY_BACK,
  CBEGGS: "cbEGGS Fees",
  CBEGGS_TO_BACKING: "cbEGGS Fees To Backing",
  API_FEES: "API Execution Fees",
  SWAP_REFERRAL: "Swap Referral Fees",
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

// cbEGGS (Base): 10% of every fee stays in the contract as ETH backing, 90% goes to the fee address
const CBEGGS = "0xdDbAbe113c376f51E5817242871879353098c296";
const CBEGGS_FEE_SHARE = 0.9;
const sendEthAbi = "event SendEth(address to, uint256 amount)";
const transferAbi = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad32 = (addr: string) => "0x" + addr.toLowerCase().replace("0x", "").padStart(64, "0");

// ITP (Optimism), the protocol token. Burns are transfers to the zero address (ITP.burn) or to 0x...dEaD.
const ITP = "0x0a7B751FcDBBAA8BB988B9217ad5Fb5cfe7bf7A0";
const BURN_ADDRESSES = new Set(["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]);
// DAO-wallet burns of 1M ITP or more clear unused treasury tokens and are not buybacks; same rule as the
// Burns page of infinitetrading.io/dashboard ("Buybacks & Burns" vs "Unused Tokens Burn").
const UNUSED_TOKENS_BURN_THRESHOLD = 1_000_000n * 10n ** 18n;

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
// Each harvest emits FeesCharged per token: income is the gross yield; dao goes to the DAO Safe, strategist/keeper to their wallets.
const AERO_FACTORIES: Record<string, string> = {
  [CHAIN.OPTIMISM]: "0x337Fe450bCD603B1c637AB0F4C073d926a1aE3Dc",
  [CHAIN.BASE]: "0xB60ce95161506EeC22A2D68A784DD21cf78adcA9",
};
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

// Odos v2 routers paid a referral share of vault swaps to the DAO gas Safe (stopped when vault swaps moved to Odos v3).
const ODOS_V2_ROUTER: Record<string, string> = {
  [CHAIN.OPTIMISM]: "0xCa423977156BB05b13A2BA3b76Bc5419E2fE9680",
  [CHAIN.BASE]: "0x19cEeAd7105607Cd444F5ad10dd51356436095a1",
};
// Native ETH received by the DAO gas Safe (Safe SafeReceived event). Senders are the API users' gas wallets;
// transfers from Infinite's own wallets are funding moves, not fees.
const safeReceivedAbi = "event SafeReceived(address indexed sender, uint256 value)";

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

  // Management and performance fees: minted as vault tokens, valued at the token price of the mint.
  const feeLogs = await options.getLogs({ targets: pools, eventAbi: managerFeeMintedAbi, onlyArgs: true });
  for (const log of feeLogs) {
    if (!PROTOCOL_WALLETS.includes(String(log.manager).toLowerCase())) continue;
    const price = BigInt(log.tokenPriceAtLastFeeMint);
    const managerFeeUsd = Number((BigInt(log.managerFee) * price) / 10n ** 18n) / 1e18;
    const dhedgeFeeUsd = Number((BigInt(log.daoFee) * price) / 10n ** 18n) / 1e18;
    m.dailyFees.addUSDValue(managerFeeUsd, LABELS.VAULT_FEES);
    m.dailyFees.addUSDValue(dhedgeFeeUsd, LABELS.VAULT_FEES);
    m.dailyRevenue.addUSDValue(managerFeeUsd, LABELS.VAULT_FEES);
    m.dailyProtocolRevenue.addUSDValue(managerFeeUsd, LABELS.VAULT_FEES);
    m.dailySupplySideRevenue.addUSDValue(dhedgeFeeUsd, LABELS.VAULT_FEES_TO_DHEDGE);
  }

  // Entry and exit fees minted to an Infinite wallet, valued at the vault token price at the end of the window.
  const [prices, entryLogs, exitLogs] = await Promise.all([
    options.toApi.multiCall({ abi: "uint256:tokenPrice", calls: pools }),
    options.getLogs({ targets: pools, eventAbi: entryFeeMintedAbi, onlyArgs: true, flatten: false }),
    options.getLogs({ targets: pools, eventAbi: exitFeeMintedAbi, onlyArgs: true, flatten: false }),
  ]);
  pools.forEach((_pool, i) => {
    const price = BigInt(prices[i]);
    const rows = [
      ...(entryLogs[i] || []).map((l: any) => [l.recipient, l.entryFeeAmount]),
      ...(exitLogs[i] || []).map((l: any) => [l.recipient, l.exitFeeAmount]),
    ];
    for (const [recipient, amount] of rows) {
      if (!PROTOCOL_WALLETS.includes(String(recipient).toLowerCase())) continue;
      const usd = Number((BigInt(amount) * price) / 10n ** 18n) / 1e18;
      m.dailyFees.addUSDValue(usd, LABELS.VAULT_ENTRY_EXIT);
      m.dailyRevenue.addUSDValue(usd, LABELS.VAULT_ENTRY_EXIT);
      m.dailyProtocolRevenue.addUSDValue(usd, LABELS.VAULT_ENTRY_EXIT);
    }
  });
}

async function addAeroVaultFees(options: FetchOptions, m: Metrics) {
  const factory = AERO_FACTORIES[options.chain];
  if (!factory) return;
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
      const income = BigInt(log.income);
      const kept = BigInt(log.dao) + (strategistIsProtocol ? BigInt(log.strategist) : 0n);
      m.dailyFees.add(log.token, income, LABELS.COMPOUNDER_YIELD);
      m.dailyRevenue.add(log.token, kept, LABELS.COMPOUNDER_YIELD);
      m.dailyProtocolRevenue.add(log.token, kept, LABELS.COMPOUNDER_YIELD);
      m.dailySupplySideRevenue.add(log.token, income - kept, LABELS.COMPOUNDER_YIELD_TO_DEPOSITORS);
    }
  });
}

async function addApiAndReferralFees(options: FetchOptions, m: Metrics) {
  // Per-call API fees: one native transfer from the caller's gas wallet to the DAO gas Safe per charged call.
  const received = await options.getLogs({ target: DAO_GAS_SAFE, eventAbi: safeReceivedAbi, onlyArgs: true });
  for (const log of received) {
    if (PROTOCOL_WALLETS.includes(String(log.sender).toLowerCase())) continue;
    m.dailyFees.addGasToken(log.value, LABELS.API_FEES);
    m.dailyRevenue.addGasToken(log.value, LABELS.API_FEES);
    m.dailyProtocolRevenue.addGasToken(log.value, LABELS.API_FEES);
  }

  const router = ODOS_V2_ROUTER[options.chain];
  if (router) {
    const referral = await addTokensReceived({ options, target: DAO_GAS_SAFE, fromAdddesses: [router] });
    m.dailyFees.addBalances(referral, LABELS.SWAP_REFERRAL);
    m.dailyRevenue.addBalances(referral, LABELS.SWAP_REFERRAL);
    m.dailyProtocolRevenue.addBalances(referral, LABELS.SWAP_REFERRAL);
  }
}

// ITP bought back and burned by the DAO wallets out of protocol revenue
async function addDaoBuybacks(options: FetchOptions, m: Metrics) {
  const logs = (
    await Promise.all(
      DAO_WALLETS.map((wallet) =>
        options.getLogs({ target: ITP, eventAbi: transferAbi, topics: [TRANSFER_TOPIC, pad32(wallet)] as any, onlyArgs: true }),
      ),
    )
  ).flat();
  const buybacks = options.createBalances();
  for (const log of logs) {
    if (!BURN_ADDRESSES.has(String(log.to).toLowerCase())) continue;
    const amount = BigInt(log.value);
    if (amount >= UNUSED_TOKENS_BURN_THRESHOLD) continue;
    buybacks.add(ITP, amount);
  }
  m.dailyHoldersRevenue.addBalances(buybacks, LABELS.BUYBACK);
  // the buyback is paid from revenue already counted above, so it moves from protocol revenue to holders revenue
  m.dailyProtocolRevenue.subtract(buybacks, LABELS.VAULT_FEES);
}

const fetchOptimism = async (options: FetchOptions): Promise<FetchResultV2> => {
  const m = newMetrics(options);
  const natives = await options.api.multiCall({ abi: "address:native", calls: VELO_COMPOUNDERS });
  const logs = await options.getLogs({ targets: VELO_COMPOUNDERS, eventAbi: feeChargedAbi, onlyArgs: true, flatten: false });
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
  await addApiAndReferralFees(options, m);
  await addDaoBuybacks(options, m);
  return m;
};

const fetchBase = async (options: FetchOptions): Promise<FetchResultV2> => {
  const m = newMetrics(options);

  // cbEGGS. The fee address also trades cbEGGS: in its own buys and sells the fee comes back to itself, so those txs are skipped.
  const feeAddress = String(await options.api.call({ target: CBEGGS, abi: "function FEE_ADDRESS() view returns (address)" })).toLowerCase();
  const [sendEthLogs, feeAddressSells, feeAddressBuys] = await Promise.all([
    options.getLogs({ target: CBEGGS, eventAbi: sendEthAbi, entireLog: true, parseLog: true }),
    options.getLogs({ target: CBEGGS, eventAbi: transferAbi, topics: [TRANSFER_TOPIC, pad32(feeAddress)] as any, entireLog: true }),
    options.getLogs({ target: CBEGGS, eventAbi: transferAbi, topics: [TRANSFER_TOPIC, null, pad32(feeAddress)] as any, entireLog: true }),
  ]);
  const ownTradeTxs = new Set([...feeAddressSells, ...feeAddressBuys].map((l: any) => String(l.transactionHash).toLowerCase()));
  for (const raw of sendEthLogs) {
    const log = raw.args ?? raw;
    if (String(log.to).toLowerCase() !== feeAddress) continue;
    if (ownTradeTxs.has(String(raw.transactionHash).toLowerCase())) continue;
    const toFeeAddress = BigInt(log.amount);
    const total = (toFeeAddress * 10n) / BigInt(CBEGGS_FEE_SHARE * 10);
    m.dailyFees.addGasToken(total, LABELS.CBEGGS);
    m.dailyRevenue.addGasToken(toFeeAddress, LABELS.CBEGGS);
    m.dailyProtocolRevenue.addGasToken(toFeeAddress, LABELS.CBEGGS);
    m.dailySupplySideRevenue.addGasToken(total - toFeeAddress, LABELS.CBEGGS_TO_BACKING);
  }

  // Uniswap V3 auto-compounders
  const poolAddrs = await options.api.multiCall({ abi: "address:pool", calls: UNIV3_COMPOUNDERS });
  const token0s = await options.api.multiCall({ abi: "address:token0", calls: poolAddrs });
  const token1s = await options.api.multiCall({ abi: "address:token1", calls: poolAddrs });
  const [compoundLogs, distLogs, zapInLogs, zapOutLogs] = await Promise.all([
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: compoundedAbi, onlyArgs: true, flatten: false }),
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: feesDistributedAbi, onlyArgs: true, flatten: false }),
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: zappedInAbi, onlyArgs: true }),
    options.getLogs({ targets: UNIV3_COMPOUNDERS, eventAbi: zappedOutAbi, onlyArgs: true }),
  ]);
  UNIV3_COMPOUNDERS.forEach((_vault, i) => {
    // Compounded and FeesDistributed are emitted together on every successful compound
    let gross0 = 0n, gross1 = 0n, dao0 = 0n, dao1 = 0n;
    for (const log of compoundLogs[i] || []) { gross0 += BigInt(log.fee0); gross1 += BigInt(log.fee1); }
    for (const log of distLogs[i] || []) { dao0 += BigInt(log.daoFee0); dao1 += BigInt(log.daoFee1); }
    m.dailyFees.add(token0s[i], gross0, LABELS.COMPOUNDER_YIELD);
    m.dailyFees.add(token1s[i], gross1, LABELS.COMPOUNDER_YIELD);
    m.dailyRevenue.add(token0s[i], dao0, LABELS.COMPOUNDER_YIELD);
    m.dailyRevenue.add(token1s[i], dao1, LABELS.COMPOUNDER_YIELD);
    m.dailyProtocolRevenue.add(token0s[i], dao0, LABELS.COMPOUNDER_YIELD);
    m.dailyProtocolRevenue.add(token1s[i], dao1, LABELS.COMPOUNDER_YIELD);
    m.dailySupplySideRevenue.add(token0s[i], gross0 - dao0, LABELS.COMPOUNDER_YIELD_TO_DEPOSITORS);
    m.dailySupplySideRevenue.add(token1s[i], gross1 - dao1, LABELS.COMPOUNDER_YIELD_TO_DEPOSITORS);
  });
  for (const log of zapInLogs) addProtocolFee(m, log.tokenIn, log.zapFee, LABELS.ZAP_FEES);
  for (const log of zapOutLogs) addProtocolFee(m, log.tokenOut, log.zapFee, LABELS.ZAP_FEES);

  await addAeroVaultFees(options, m);
  await addDhedgeVaultFees(options, m);
  await addApiAndReferralFees(options, m);
  return m;
};

const fetchOther = async (options: FetchOptions): Promise<FetchResultV2> => {
  const m = newMetrics(options);
  await addDhedgeVaultFees(options, m);
  await addApiAndReferralFees(options, m);
  return m;
};

const methodology = {
  Fees: "Management, performance, entry and exit fees of the dHEDGE vaults Infinite Trading manages (dHEDGE's share included), the yield earned by Infinite's Aero and Uniswap V3 auto-compounder vaults, Velodrome auto-compounder harvest fees, cbEGGS buy and sell fees, auto-compounder zap fees, per-call API execution fees and swap referral fees.",
  Revenue: "Fees kept by Infinite Trading: the manager share of vault fees, the DAO share of auto-compounder yield and harvest fees, cbEGGS fees sent to the DAO, zap fees, API fees, referral fees, and the harvest fees the Velodrome auto-compounders use to buy back and burn ITP.",
  SupplySideRevenue: "dHEDGE's share of vault fees, auto-compounder yield left to depositors and keepers, harvest-call rewards, and the 10% of cbEGGS fees that stays in the contract as ETH backing.",
  ProtocolRevenue: "Fees paid to the Infinite Trading DAO wallets, less the ITP the DAO buys back and burns.",
  HoldersRevenue: "ITP bought back and burned: the burn share of Velodrome auto-compounder harvest fees and ITP burned by the DAO wallets (DAO burns of 1M ITP or more clear unused treasury tokens and are excluded).",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.VAULT_FEES]: "Management and performance fees minted by dHEDGE vaults managed by Infinite wallets, valued at the vault token price at mint, including dHEDGE's share.",
    [LABELS.VAULT_ENTRY_EXIT]: "Entry and exit fees of Infinite-managed dHEDGE vaults paid to an Infinite wallet.",
    [LABELS.HARVEST_FEES]: "Harvest fees charged by the Velodrome auto-compounders (caller, DAO and burn shares).",
    [LABELS.COMPOUNDER_YIELD]: "Gross yield (gauge rewards and pool fees) earned by the Aero v2 and Uniswap V3 auto-compounder vaults.",
    [LABELS.CBEGGS]: "Buy and sell fees of the cbEGGS contract.",
    [LABELS.API_FEES]: "Per-call fees for trades executed through the Infinite Trading API, paid in the native gas token to the DAO gas Safe.",
    [LABELS.SWAP_REFERRAL]: "Odos v2 referral share of vault swaps.",
    [LABELS.ZAP_FEES]: "Zap-in and zap-out fees of the Uniswap V3 auto-compounders.",
  },
  Revenue: {
    [LABELS.VAULT_FEES]: "Manager share of dHEDGE vault management and performance fees.",
    [LABELS.VAULT_ENTRY_EXIT]: "Entry and exit fees paid to the manager.",
    [LABELS.HARVEST_FEES]: "DAO share of Velodrome auto-compounder harvest fees.",
    [LABELS.COMPOUNDER_YIELD]: "DAO share (and Infinite strategist share) of auto-compounder yield.",
    [LABELS.BUYBACK]: "Velodrome auto-compounder harvest fees used to buy back and burn ITP.",
    [LABELS.CBEGGS]: "90% of cbEGGS fees, sent to the fee address.",
    [LABELS.API_FEES]: "API execution fees received by the DAO gas Safe.",
    [LABELS.SWAP_REFERRAL]: "Referral fees received by the DAO gas Safe.",
    [LABELS.ZAP_FEES]: "Zap fees sent to the DAO.",
  },
  SupplySideRevenue: {
    [LABELS.VAULT_FEES_TO_DHEDGE]: "dHEDGE protocol share of the vault fees.",
    [LABELS.HARVEST_FEES_TO_CALLERS]: "Velodrome auto-compounder harvest fee paid to whoever calls harvest.",
    [LABELS.COMPOUNDER_YIELD_TO_DEPOSITORS]: "Auto-compounder yield compounded for depositors, plus keeper and executor rewards.",
    [LABELS.CBEGGS_TO_BACKING]: "10% of cbEGGS fees left in the contract as ETH backing for cbEGGS holders.",
  },
  ProtocolRevenue: {
    [LABELS.VAULT_FEES]: "Manager share of dHEDGE vault fees, less ITP bought back and burned by the DAO wallets.",
    [LABELS.VAULT_ENTRY_EXIT]: "Entry and exit fees paid to the manager.",
    [LABELS.HARVEST_FEES]: "DAO share of Velodrome auto-compounder harvest fees.",
    [LABELS.COMPOUNDER_YIELD]: "DAO share (and Infinite strategist share) of auto-compounder yield.",
    [LABELS.CBEGGS]: "90% of cbEGGS fees, sent to the fee address.",
    [LABELS.API_FEES]: "API execution fees received by the DAO gas Safe.",
    [LABELS.SWAP_REFERRAL]: "Referral fees received by the DAO gas Safe.",
    [LABELS.ZAP_FEES]: "Zap fees sent to the DAO.",
  },
  HoldersRevenue: {
    [LABELS.BUYBACK]: "ITP bought back and burned: the Velodrome auto-compounder burn share and buyback burns by the DAO wallets.",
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
