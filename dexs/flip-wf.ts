import ADDRESSES from "../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { queryAllium } from "../helpers/allium";
import { assertComplete, programEventsSql, u64, u8 } from "../helpers/alliumSolanaEvents";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { nullAddress } from "../helpers/token";

// Contracts: https://github.com/flipwf/flip-contracts
const LAUNCHPADS = [
  "0x8fE800A9db078854A8f13F91823a94b86A7EEd23", // V1
  "0xDB898125Ec9Dc1ca334a261A7Dc084ed4Cf571E7", // V2
  "0x516ce12C77D41779DC4AF89a22180EBFf2902a8D", // V3
];
const POOL_ROUTER = "0x6E11AD296ff9FED050b10E325cD0650302cB32c1";
const POOL_LAUNCHER = "0xDDD86f7D57218b13935E95841Aa87a4eb437537A";

// Fee recipient of the launchpads and the pool launcher since 2026-12-19, sets aside shareBps for FLP buybacks
const BUYBACK_VAULT = "0x6B893A2e5732B15a50E8Ed13419e7b2837A167c8";
const BUYBACK_START = 1797724800; // 2026-12-20

// Fixed at deployment, see params() on each launchpad
const PROTOCOL_FEE_BPS = 80n;
const GRADUATION_FEE_BPS = 150n;
// Share of the protocol fee paid to a referrer the owner has approved, the same on Solana
const REFERRER_SHARE_BPS = 2500n;
const BPS = 10_000n;

const SOLANA_PROGRAM = "AximFrb6ih1k7DjJWC3fj5yz3gosXqze7mAw1VmH1agV";
// params.protocol_fee_bps in the program's global account
const SOLANA_PROTOCOL_FEE_BPS = 75;
// Anchor event discriminators, sha256("event:<name>")[0..8]
const SOLANA_TRADE = "18FEDA98FD2B1251";
const SOLANA_LAUNCH_FEE_PAID = "40819CF3FB224878";
const SOLANA_MIGRATED = "0242A4359E7A80EC";

const TRADE_EVENT = "event Trade(address indexed token, address indexed trader, address indexed referrer, bool isBuy, uint256 quoteAmount, uint256 baseAmount, uint256 feePaid, uint256 snipeTaxPaid, uint128 vQuote, uint128 vBase, uint128 realQuote)";
const LAUNCH_FEE_EVENT = "event LaunchFeePaid(address indexed token, address indexed creator, uint256 amount)";
const GRADUATED_EVENT = "event Graduated(address indexed token, address indexed pair, uint256 quoteSeeded, uint256 tokensSeeded, uint256 lpBurned)";
const POOL_TRADE_EVENT = "event PoolTrade(address indexed token, address indexed trader, bool isBuy, uint256 quoteAmount, uint256 tokenAmount, uint256 fee)";
const CREATOR_CREDIT_EVENT = "event CreatorFeeCredited(address indexed token, address indexed creator, uint256 amount)";
const TAX_DISTRIBUTED_EVENT = "event TaxDistributed(address indexed token, uint256 tokens, uint256 ethOut, uint256 toCreator, uint256 toPlatform)";

const LABELS = {
  CURVE_FEES: "Bonding Curve Fees",
  OPENING_TAX: "Opening Tax",
  LAUNCH_FEES: "Launch Fees",
  GRADUATION_FEES: "Graduation Fees",
  POOL_TRADE_FEES: "Pool Trade Fees",
  TOKEN_TAX: "Token Tax",
  TREASURY: "Fees To Treasury",
  REFERRERS: "Referrer Fees",
  RESERVE: "Opening Tax To Token Reserve",
};

const fetchEthereum = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const buybackBps = options.startTimestamp >= BUYBACK_START
    ? BigInt(await options.api.call({ target: BUYBACK_VAULT, abi: "uint16:shareBps" }))
    : 0n;

  const addVaultRevenue = (amount: bigint) => {
    const toBuybacks = (amount * buybackBps) / BPS;
    dailyHoldersRevenue.addGasToken(toBuybacks, METRIC.TOKEN_BUY_BACK);
    dailyProtocolRevenue.addGasToken(amount - toBuybacks, LABELS.TREASURY);
  };

  const tradesByLaunchpad = await options.getLogs({ targets: LAUNCHPADS, eventAbi: TRADE_EVENT, flatten: false });
  const trades = tradesByLaunchpad.flatMap((logs: any[], i: number) =>
    logs.map((log: any) => ({ log, launchpad: LAUNCHPADS[i], referrer: log.referrer.toLowerCase() })));

  // Trade logs whatever referrer the trader passed, only approved ones are paid
  const referralKey = (launchpad: string, referrer: string) => `${launchpad}-${referrer}`;
  const referrals = [...new Map(trades
    .filter((t: any) => t.referrer !== nullAddress)
    .map((t: any) => [referralKey(t.launchpad, t.referrer), t])).values()] as any[];
  const approvals = await options.api.multiCall({
    abi: "function referrerApproved(address) view returns (bool)",
    calls: referrals.map((t) => ({ target: t.launchpad, params: [t.referrer] })),
  });
  const approved = new Set(referrals.filter((_, i) => approvals[i]).map((t) => referralKey(t.launchpad, t.referrer)));

  trades.forEach(({ log, launchpad, referrer }: any) => {
    const fee = BigInt(log.feePaid);
    const openingTax = BigInt(log.snipeTaxPaid);
    // quoteAmount is net of fee and tax on buys, gross on sells
    const tradeSize = BigInt(log.quoteAmount) + (log.isBuy ? fee + openingTax : 0n);
    const protocolFee = (tradeSize * PROTOCOL_FEE_BPS) / BPS;
    const isReferred = referrer !== log.trader.toLowerCase() && approved.has(referralKey(launchpad, referrer));
    const referrerFee = isReferred ? (protocolFee * REFERRER_SHARE_BPS) / BPS : 0n;

    dailyVolume.addGasToken(tradeSize);
    dailyFees.addGasToken(fee, LABELS.CURVE_FEES);
    dailyFees.addGasToken(openingTax, LABELS.OPENING_TAX);
    addVaultRevenue(protocolFee - referrerFee);
    dailySupplySideRevenue.addGasToken(referrerFee, LABELS.REFERRERS);
    dailySupplySideRevenue.addGasToken(fee - protocolFee, METRIC.CREATOR_FEES);
    dailySupplySideRevenue.addGasToken(openingTax, LABELS.RESERVE);
  });

  const launchFees = await options.getLogs({ targets: LAUNCHPADS, eventAbi: LAUNCH_FEE_EVENT });
  launchFees.forEach((log: any) => {
    dailyFees.addGasToken(log.amount, LABELS.LAUNCH_FEES);
    addVaultRevenue(BigInt(log.amount));
  });

  const graduations = await options.getLogs({ targets: LAUNCHPADS, eventAbi: GRADUATED_EVENT });
  graduations.forEach((log: any) => {
    // quoteSeeded is the raise after the graduation fee
    const graduationFee = (BigInt(log.quoteSeeded) * GRADUATION_FEE_BPS) / (BPS - GRADUATION_FEE_BPS);
    dailyFees.addGasToken(graduationFee, LABELS.GRADUATION_FEES);
    addVaultRevenue(graduationFee);
  });

  const launcherTrades = await options.getLogs({ target: POOL_LAUNCHER, eventAbi: POOL_TRADE_EVENT });
  launcherTrades.forEach((log: any) => {
    dailyFees.addGasToken(log.fee, LABELS.POOL_TRADE_FEES);
    addVaultRevenue(BigInt(log.fee));
  });

  const tokenTaxes = await options.getLogs({ target: POOL_LAUNCHER, eventAbi: TAX_DISTRIBUTED_EVENT });
  tokenTaxes.forEach((log: any) => {
    dailyFees.addGasToken(log.ethOut, LABELS.TOKEN_TAX);
    addVaultRevenue(BigInt(log.toPlatform));
    dailySupplySideRevenue.addGasToken(log.toCreator, METRIC.CREATOR_FEES);
  });

  const routerTrades = await options.getLogs({ target: POOL_ROUTER, eventAbi: POOL_TRADE_EVENT });
  routerTrades.forEach((log: any) => {
    dailyFees.addGasToken(log.fee, LABELS.POOL_TRADE_FEES);
    dailyProtocolRevenue.addGasToken(log.fee, LABELS.TREASURY);
  });

  const creatorCredits = await options.getLogs({ target: POOL_ROUTER, eventAbi: CREATOR_CREDIT_EVENT });
  creatorCredits.forEach((log: any) => {
    dailyProtocolRevenue.addGasToken(-BigInt(log.amount), LABELS.TREASURY);
    dailySupplySideRevenue.addGasToken(log.amount, METRIC.CREATOR_FEES);
  });

  const dailyRevenue = dailyProtocolRevenue.clone();
  dailyRevenue.add(dailyHoldersRevenue);

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const fetchSolana = async (options: FetchOptions) => {
  const [row] = await queryAllium(`${programEventsSql(SOLANA_PROGRAM, options)},
  raw_trades AS (
    -- Trade: mint @8 | trader @40 | referrer Option<Pubkey> @72, one tag byte and 32 more bytes when it is set |
    -- is_buy u8 | quote_amount u64 | base_amount u64 | fee_paid u64 | snipe_tax_paid u64
    -- the program sets referrer only when it is approved and paid
    SELECT ${u8("data", 72)} = '01' AS has_referrer,
      SUBSTR(data, IFF(has_referrer, 211, 147)) AS body
    FROM program_events
    WHERE STARTSWITH(data, '${SOLANA_TRADE}')
  ),
  trades AS (
    -- quote_amount is net of fee and tax on buys, gross on sells
    SELECT ${u64("body", 1)} + IFF(${u8("body", 0)} = '01', ${u64("body", 17)} + ${u64("body", 25)}, 0) AS trade_size,
      ${u64("body", 17)} AS fee,
      ${u64("body", 25)} AS opening_tax,
      LEAST(FLOOR(trade_size * ${SOLANA_PROTOCOL_FEE_BPS} / 10000), fee) AS protocol_part,
      IFF(has_referrer, FLOOR(protocol_part * ${REFERRER_SHARE_BPS} / 10000), 0) AS referrer_fee
    FROM raw_trades
  )
  SELECT checks.*,
    (SELECT COALESCE(SUM(trade_size), 0) FROM trades)::VARCHAR AS volume,
    (SELECT COALESCE(SUM(fee), 0) FROM trades)::VARCHAR AS curve_fees,
    (SELECT COALESCE(SUM(protocol_part - referrer_fee), 0) FROM trades)::VARCHAR AS protocol_fees,
    (SELECT COALESCE(SUM(referrer_fee), 0) FROM trades)::VARCHAR AS referrer_fees,
    (SELECT COALESCE(SUM(fee - protocol_part), 0) FROM trades)::VARCHAR AS creator_fees,
    (SELECT COALESCE(SUM(opening_tax), 0) FROM trades)::VARCHAR AS opening_tax,
    -- LaunchFeePaid: mint @8 | creator @40 | amount u64 @72
    (SELECT COALESCE(SUM(${u64("data", 72)}), 0) FROM program_events WHERE STARTSWITH(data, '${SOLANA_LAUNCH_FEE_PAID}'))::VARCHAR AS launch_fees,
    -- Migrated: mint @8 | quote_seeded u64 @40 | tokens_seeded u64 @48 | migration_fee u64 @56
    (SELECT COALESCE(SUM(${u64("data", 56)}), 0) FROM program_events WHERE STARTSWITH(data, '${SOLANA_MIGRATED}'))::VARCHAR AS graduation_fees
  FROM checks`);
  assertComplete(row, "flip-wf", options);

  const SOL = ADDRESSES.solana.SOL;
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  dailyVolume.add(SOL, row.volume);
  dailyFees.add(SOL, row.curve_fees, LABELS.CURVE_FEES);
  dailyFees.add(SOL, row.opening_tax, LABELS.OPENING_TAX);
  dailyFees.add(SOL, row.launch_fees, LABELS.LAUNCH_FEES);
  dailyFees.add(SOL, row.graduation_fees, LABELS.GRADUATION_FEES);
  dailyRevenue.add(SOL, row.protocol_fees, LABELS.TREASURY);
  dailyRevenue.add(SOL, row.launch_fees, LABELS.TREASURY);
  dailyRevenue.add(SOL, row.graduation_fees, LABELS.TREASURY);
  dailySupplySideRevenue.add(SOL, row.creator_fees, METRIC.CREATOR_FEES);
  dailySupplySideRevenue.add(SOL, row.referrer_fees, LABELS.REFERRERS);
  dailySupplySideRevenue.add(SOL, row.opening_tax, LABELS.RESERVE);

  // Solana fees go to the treasury, FLP buybacks are funded on Ethereum only
  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailyHoldersRevenue: options.createBalances(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Buys and sells on FLIP.WF bonding curves. Excludes trades in Uniswap V2 and Raydium pools, which those exchanges already report.",
  Fees: "Fees paid by traders and token creators: the bonding curve trading fee, the opening tax on early buys, launch fees, the graduation fee (1.5% on Ethereum, 1.25% on Solana), the site fee on Uniswap V2 trades made through FLIP.WF, and the trading tax on tokens launched with one. The site fee on Raydium trades made through FLIP.WF is not counted yet, so Solana fees are understated.",
  UserFees: "Fees paid by traders and token creators: the bonding curve trading fee, the opening tax on early buys, launch fees, the graduation fee (1.5% on Ethereum, 1.25% on Solana), the site fee on Uniswap V2 trades made through FLIP.WF, and the trading tax on tokens launched with one. The site fee on Raydium trades made through FLIP.WF is not counted yet, so Solana fees are understated.",
  Revenue: "The protocol's part of each bonding curve trade (0.8% on Ethereum, 0.75% on Solana) after approved referrers are paid, launch and graduation fees, and its share of site fees and token taxes. Site fees on Raydium trades are not counted yet.",
  ProtocolRevenue: "Revenue sent to the treasury, after the share set aside for FLP buybacks.",
  HoldersRevenue: "Share of Ethereum launchpad and pool launcher revenue (25% as of December 2026) set aside to buy back FLP, which is burned or added to burned liquidity.",
  SupplySideRevenue: "Trading fees and token taxes paid to token creators, the share of the trading fee paid to approved referrers, and the opening tax, which stays in the token's own reserve.",
};

const feesBreakdown = {
  [LABELS.CURVE_FEES]: "Fee on every bonding curve trade: 0.8% to the protocol plus a creator fee (0.2% by default) on Ethereum, 0.75% plus 0.25% on Solana.",
  [LABELS.OPENING_TAX]: "Extra tax on buys in the first minutes after a launch, starting at 10% and falling to zero.",
  [LABELS.LAUNCH_FEES]: "Flat fee paid by creators to launch a token on a bonding curve, when one is set.",
  [LABELS.GRADUATION_FEES]: "Share of the raise (1.5% on Ethereum, 1.25% on Solana), charged when a bonding curve completes and moves to Uniswap V2 or Raydium.",
  [LABELS.POOL_TRADE_FEES]: "Site fee (0.5% as of December 2026) on Uniswap V2 trades made through FLIP.WF. Ethereum only, the site fee on Raydium trades is not counted yet.",
  [LABELS.TOKEN_TAX]: "Tax on buys and sells of tokens launched straight into a pool with a tax set.",
};

const treasuryBreakdown = "Curve, launch, graduation and site fees and token taxes kept by the protocol, after creators and referrers are paid and the buyback share is set aside.";
const buybackBreakdown = "Share of launchpad and pool launcher revenue set aside to buy back FLP.";

const breakdownMethodology = {
  Fees: feesBreakdown,
  UserFees: feesBreakdown,
  Revenue: {
    [LABELS.TREASURY]: treasuryBreakdown,
    [METRIC.TOKEN_BUY_BACK]: buybackBreakdown,
  },
  ProtocolRevenue: {
    [LABELS.TREASURY]: treasuryBreakdown,
  },
  HoldersRevenue: {
    [METRIC.TOKEN_BUY_BACK]: buybackBreakdown,
  },
  SupplySideRevenue: {
    [METRIC.CREATOR_FEES]: "Token creators' share of bonding curve fees, site fees and token taxes.",
    [LABELS.REFERRERS]: "25% of the protocol's part of the curve fee, on trades brought in by an approved referrer.",
    [LABELS.RESERVE]: "Opening tax kept in the token's own reserve, which ends up in its burned liquidity.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.ETHEREUM]: { fetch: fetchEthereum, start: "2026-12-17" },
    [CHAIN.SOLANA]: { fetch: fetchSolana, start: "2027-01-01" },
  },
  dependencies: [Dependencies.ALLIUM],
  methodology,
  breakdownMethodology,
};

export default adapter;
