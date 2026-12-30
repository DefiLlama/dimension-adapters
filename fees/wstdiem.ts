import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Source: https://github.com/Liquid-Protocol-Ops/liquid-protocol-v0/blob/main/src/vault/InferenceVault.sol
const VAULT = "0xe49FA849cB37b0e7A42B2335e333fb99474167ba"; // wstDIEM
const DIEM = "0xF4d97F2da56e8c3098f3a8D538DB630A2606a024";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // native USDC on Base, https://developers.circle.com/stablecoins/usdc-contract-addresses
// Marketplaces pay the vault's inference sales to KEEPER in USDC. KEEPER sends its USDC to VENUE_ADAPTER, which swaps it
// to DIEM and credits the vault in a follow-up tx, e.g. 0xd46b954500b0b8cb60d8d278d281c4a6279baf24c92d7048a91719a59ddfb2d8
const KEEPER = "0x988ce72d127b8a06821bbb3708897dbdc0d66f2f";
const VENUE_ADAPTER = "0x91b3e39ef6335d97876adb4448a998c7cbd3885f";
const BPS = 10_000n;
const LOOKBACK_SECONDS = 30 * 3600; // the longest a top-up to KEEPER has waited to be compounded is 27h

// USDC sent to KEEPER from these wallets is money added to the vault, not inference sold, so it is not a fee
const TOP_UP_WALLETS = new Set([
  "0x872c561f699b42977c093f0ed8b4c9a431280c6c", // team Safe
  "0x2afe303f4abd285631872c5a971e5d32fbf1e087", // treasury
  "0x1755a0c2de072723cddd8276dac7226918cbd722", // team wallet, tx 0x392b2de09d40d6252cbac5f8811e0737567aaa505d222a45a83f585ec0d5e180
  "0x1a7af923c9ef662530b1bb48831fed71a6d6fec8", // team wallet that resells third-party inference credit
  "0x34ad460c30c0e3f0b40ae3438ff3f8938b9323e1", // one-off transfer, not a marketplace, tx 0x45503d6c0d04fd1895406b277e8aeeea191beec3acbf9cc46c331c9bec9fdc93
]);

// On these days third-party inference credit was also resold through the vault's marketplace accounts. This is its share
// of the USDC the marketplaces paid KEEPER that day (https://dune.com/queries/9398311, https://dune.com/queries/9369291)
const THIRD_PARTY_SHARE: Record<string, number> = {
  "2026-12-10": 0.6124,
  "2026-12-11": 0.2268,
  "2026-12-12": 0.2939,
  "2026-12-13": 0.2484,
  "2026-12-24": 0.5692,
};

// Deposits owned by these wallets are the protocol's own money, so the deposit fee on them is not a fee paid by users
const OWN_DEPOSITORS = new Set([
  ...TOP_UP_WALLETS,
  "0x47d1f0eb7d4d76dc84c6a1fb577f5447456a9d04", // treasury subaccount, owner() is the treasury
]);

// topic0 of the ERC-20 event Transfer(address,address,uint256)
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad = (address: string) => "0x" + address.slice(2).toLowerCase().padStart(64, "0");

const abis = {
  yieldFeeBps: "uint256:yieldFeeBps",
  depositFeeBps: "uint256:depositFeeBps",
  treasury: "address:treasury",
  deposit: "event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)",
  credited: "event DIEMCredited(address indexed adapter, uint256 amount)",
  operatorCredited: "event WstDIEMCredited(address indexed adapter, address indexed recipient, uint256 diemAmount, uint256 shares)",
  transfer: "event Transfer(address indexed from, address indexed to, uint256 value)",
};

const txOf = (log: any): string => String(log.transactionHash ?? log.transaction_hash).toLowerCase();
// Orders logs by block, then by log index. Assumes fewer than 100,000 logs in a block
const LOG_INDEX_STRIDE = 1e5;
const positionOf = (log: any): number => Number(log.blockNumber ?? log.block_number) * LOG_INDEX_STRIDE + Number(log.logIndex ?? log.log_index ?? log.index);
const sumBetween = (logs: any[], from: number, to: number): bigint => logs
  .filter((log: any) => positionOf(log) > from && positionOf(log) < to)
  .reduce((acc: bigint, log: any) => acc + BigInt(log.args.value), 0n);

const lastBefore = (logs: any[], position: number): number => Math.max(0, ...logs.map(positionOf).filter((p: number) => p < position));

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [yieldFeeBps, depositFeeBps, treasury] = await options.toApi.batchCall([
    { target: VAULT, abi: abis.yieldFeeBps },
    { target: VAULT, abi: abis.depositFeeBps },
    { target: VAULT, abi: abis.treasury },
  ]);

  const credits = await options.getLogs({ target: VAULT, eventAbi: abis.credited, onlyArgs: false });
  if (credits.length) {
    // Base block time has changed since launch (2s, now 0.2s), so size the lookback from this window's own block rate
    const [windowStart, windowEnd] = [await options.getFromBlock(), await options.getToBlock()];
    const blocksPerSecond = (windowEnd - windowStart) / (options.endTimestamp - options.startTimestamp);
    const fromBlock = windowStart - Math.ceil(blocksPerSecond * LOOKBACK_SECONDS);
    const operatorCredits = await options.getLogs({ target: VAULT, eventAbi: abis.operatorCredited, onlyArgs: false });
    const spends = await options.getLogs({ target: USDC, eventAbi: abis.transfer, topics: [TRANSFER_TOPIC, pad(KEEPER), pad(VENUE_ADAPTER)], onlyArgs: false, fromBlock });
    const earlierCredits = await options.getLogs({ target: VAULT, eventAbi: abis.credited, onlyArgs: false, fromBlock });
    const received = await options.getLogs({ target: USDC, eventAbi: abis.transfer, topics: [TRANSFER_TOPIC, null as any, pad(KEEPER)], onlyArgs: false, fromBlock });
    const topUps = received.filter((log: any) => TOP_UP_WALLETS.has(log.args.from.toLowerCase()));

    const operatorByTx = Object.fromEntries(operatorCredits.map((log: any) => [txOf(log), BigInt(log.args.diemAmount)]));
    const ownShareBps = BPS - BigInt(Math.round((THIRD_PARTY_SHARE[options.dateString] ?? 0) * 10_000));

    for (const credit of credits) {
      // Each credit swaps what KEEPER received between the previous credit's USDC spend and its own, so only top-ups that
      // arrived in between are part of it
      const position = positionOf(credit);
      const previous = lastBefore(earlierCredits, position);
      const spent = sumBetween(spends, previous, position);
      if (!spent) throw new Error(`wstDIEM: no USDC spend found for credit ${txOf(credit)}`);
      const topUp = sumBetween(topUps, lastBefore(spends, previous), lastBefore(spends, position));
      const sales = topUp < spent ? spent - topUp : 0n;
      const ownSales = (amount: bigint) => (amount * sales * ownShareBps) / (spent * BPS);

      const credited = ownSales(BigInt(credit.args.amount));
      const operatorFee = ownSales(operatorByTx[txOf(credit)] ?? 0n);
      const yieldFee = (credited * BigInt(yieldFeeBps)) / BPS;

      dailyFees.add(DIEM, credited + operatorFee, "Inference Yield");
      dailySupplySideRevenue.add(DIEM, credited - yieldFee, "Inference Yield To wstDIEM Holders");
      dailyRevenue.add(DIEM, yieldFee + operatorFee, "Inference Yield Fee To Treasury");
    }
  }

  const deposits = await options.getLogs({ target: VAULT, eventAbi: abis.deposit });
  for (const deposit of deposits) {
    const owner = deposit.owner.toLowerCase();
    if (owner === treasury.toLowerCase() || OWN_DEPOSITORS.has(owner)) continue;
    const fee = (BigInt(deposit.assets) * BigInt(depositFeeBps)) / BPS;
    dailyFees.add(DIEM, fee, "Deposit Fees");
    dailyRevenue.add(DIEM, fee, "Deposit Fees To Treasury");
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Venice inference credit earned by the vault's staked DIEM and compounded back into the vault as DIEM, plus the deposit fee (2.5% at launch, 0.25% from July 16 2026, 0.05% from October 22 2026). Deposits by the treasury, its subaccount and the team Safe, USDC the team adds to the vault, and resold third-party inference credit are excluded.",
  Revenue: "A 5% yield fee on the compounded inference credit, an operator fee on the same yield (10% at launch, 5% from July 16 2026, none since October 22 2026), and the deposit fee (2.5% at launch, 0.25% from July 16 2026, 0.05% from October 22 2026), all paid to the treasury as wstDIEM.",
  ProtocolRevenue: "A 5% yield fee on the compounded inference credit, an operator fee on the same yield (10% at launch, 5% from July 16 2026, none since October 22 2026), and the deposit fee (2.5% at launch, 0.25% from July 16 2026, 0.05% from October 22 2026), all kept by the treasury as wstDIEM.",
  SupplySideRevenue: "Compounded inference credit left after fees, earned by wstDIEM holders through a rising share price.",
};

const breakdownMethodology = {
  Fees: {
    "Inference Yield": "Venice inference credit earned by the vault's staked DIEM and compounded back into the vault as DIEM, before fees. Excludes USDC the team adds to the vault and resold third-party inference credit.",
    "Deposit Fees": "Fee on DIEM deposited into the vault: 2.5% at launch, 0.25% from July 16 2026, 0.05% from October 22 2026. Deposits by the treasury, its subaccount and the team Safe are excluded.",
  },
  Revenue: {
    "Inference Yield Fee To Treasury": "5% yield fee on each compounded credit, plus an operator fee on the same yield (10% at launch, 5% from July 16 2026, none since October 22 2026), paid to the treasury as wstDIEM.",
    "Deposit Fees To Treasury": "Deposit fee minted to the treasury as wstDIEM.",
  },
  ProtocolRevenue: {
    "Inference Yield Fee To Treasury": "5% yield fee on each compounded credit, plus an operator fee on the same yield (10% at launch, 5% from July 16 2026, none since October 22 2026), kept by the treasury as wstDIEM.",
    "Deposit Fees To Treasury": "Deposit fee kept by the treasury as wstDIEM.",
  },
  SupplySideRevenue: {
    "Inference Yield To wstDIEM Holders": "Compounded inference credit left after fees, earned through a rising share price.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.BASE],
  fetch,
  start: "2026-06-10",
  methodology,
  breakdownMethodology,
};

export default adapter;
