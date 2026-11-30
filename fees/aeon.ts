import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { addTokensReceived } from "../helpers/token";
import { httpGet } from "../utils/fetchURL";

// $aeon token: https://www.aeon.fun/transparency
// WETH/AEON Uniswap v4 pool on Base, launched via Bankr using the Doppler v4
// multicurve stack (DecayMulticurveInitializerHook). The pool charges a dynamic
// LP fee (1.2% steady-state, emitted per-swap in the Swap event) that accrues
// to protocol-owned multicurve positions and is split between on-chain
// beneficiaries, there are no third-party LPs.
// Uniswap's v4 protocol fee is 0 on this pool (StateView.getSlot0 protocolFee = 0,
// checked 2026-11-03), so the full swap fee goes to the multicurve positions.
//
// Beneficiary shares (DecayMulticurveInitializer 0xD59cE43E53D69F190E15d9822Fb4540dCcc91178,
// getShares(poolId, beneficiary)):
//   57%   Aeon (initially 0x3735...7A2b, later moved to the deployer wallet
//         0x6797...e3a2 which routes claimed fees to the treasury)
//   38%   Bankr (0x2cdd...0fd1 and 0xf606...163e). Both seats moved to the
//         AeonFeeSplitter 0x3abd...dbaf on 2026-11-24 18:36 UTC
//         (tx 0x4ed8ce5d10d3f7a409e771dbee130e08975bebfa03245f3a3c5c093dcd3f729a).
//         The splitter has no owner and pays every AEON it claims to its AEON payee
//         (the Aeon treasury Safe) and every WETH to Bankr, so from then on Aeon also
//         keeps Bankr's share of the fees paid in AEON.
//   5%    remaining launch platform beneficiary
const UNIV4_POOL_MANAGER = '0x498581ff718922c3f8e6a244956af099b2652b2b';
const AEON_WETH_POOL_ID = '0x4a9b9e13975d26f4e3e17c655593bb82145dd4452aedafb826d856b817c9cfd4';
const WETH = ADDRESSES.optimism.WETH_1;
const WAD = 10n ** 18n;

const MULTICURVE_INITIALIZER = '0xD59cE43E53D69F190E15d9822Fb4540dCcc91178';
// Aeon-controlled beneficiaries over the pool's lifetime: shares are summed,
// so the beneficiary handoff between them doesn't skew historical revenue
const AEON_BENEFICIARIES = [
  '0x373509C3d065aE6049D6FF4e225B9936455d7A2b',
  '0x67976cebb5266b50a08c0dcb676e03baf305e3a2', // deployer wallet
];
// Verified source on Basescan (AeonFeeSplitter): distribute() claims the seat's fees,
// then pays the whole AEON balance to payee(AEON) and the whole WETH balance to payee(WETH)
const AEON_FEE_SPLITTER = '0x3abded827b0bf48edab96c1d9823d7b615f2dbaf';

// Aeon wallets (https://www.aeon.fun/transparency)
const AEON_TOKEN = '0xbf8e8f0e8866a7052f948c16508644347c57aba3';
const DEPLOYER_WALLET = '0x67976cebb5266b50a08c0dcb676e03baf305e3a2';
const TREASURY_SAFE = '0xf1e958db7d1e4c074377946018ad645db4fb158e'; // Safe 3-of-3
// Aeon's hot wallet that runs buybacks paid from the Safe and forwards the bought
// $aeon to the Safe, e.g. tx 0xea43332f7b1625debbb0b6fdb5032578c2d1f5b0028ea498b4a927d4e8ff5f11
// (12,498 USDC in, 435M $aeon out to the hot wallet)
const BUYBACK_WALLET = '0x82c3ed288b20ff6007caf174712a58f22e08afbb';
const AEON_WALLETS = [DEPLOYER_WALLET, TREASURY_SAFE];
// Dedicated wallet that only receives client payments for Aeon's paid
// security work (audits). Every USDC/USDT/WETH transfer into it is client
// revenue, except transfers from Aeon's own wallets.
const CLIENT_PAYMENTS_WALLET = '0xf0c0b943487a895bb2e889c4acb048f3422d5d62';
const CLIENT_PAYMENT_TOKENS = [ADDRESSES.base.USDC, ADDRESSES.base.USDT, WETH];

// The deployer wallet and the Safe also receive swap outputs, fee claims, refunds
// and moves between Aeon wallets, so there only payments from these verified
// outside payers count as revenue (a sender blocklist would count e.g. a refund
// from a counterparty or test payments from Aeon-funded wallets).
const OUTSIDE_PAYERS: Record<string, string> = {
  // client multisig paying for security work into the deployer wallet:
  // 11,990 USDC tx 0x15a712df64f40e9108a59eb988ac2d4e77ef99fb04cb2ee7df628117d86b07d7 (2026-10-30),
  // 12,000 USDC tx 0xdf5e62304ee3140ecafa90c199098a6d60546f5acf77e550ac0f8bd6b9e1f0f4 (2026-11-21)
  '0x632ee0ef9461fe1ea4e802e68c5f761d9c07942c': 'Security Audit Fees',
  // outside wallet paying USDC into the deployer wallet, listed as outside revenue on /transparency:
  // 488.52 USDC tx 0x89a53401b68ce9d8d704d7710a553363caa5a669d357dc1773a1015969bff0df (2026-08-21),
  // 402.93 USDC tx 0x0b5959830930fc1f3a247988afc4b63766307be63e5cbc291b68c663eabcd53e (2026-09-08)
  '0xe755c4568d228267964b85bad6ebedc53e56cfbe': 'Other Revenue',
};

// Aeon's own revenue feed (aeon-website): outside revenue rows with `tx: null` were
// paid off-chain, so no wallet above sees them. Rows with a tx are already counted on-chain.
const AEON_REVENUE_API = 'https://www.aeon.fun/v1/revenue';
const OFFCHAIN_REVENUE_LABELS: Record<string, string> = {
  security: 'Security Audit Fees',
  api: 'API Fees',
  other: 'Other Revenue',
};

// Bankr handing over to the Aeon Safe the $aeon fees its beneficiary seats had claimed before the
// splitter took over (2026-11-24), e.g. tx 0x6b18cbb53f9ec0f036a4ceeabb5d9c70e400093a0cd8b49cce70499e50d3a0ed
// (5.27B $aeon from 0x0a12, which received them from Bankr's seat 0xf606). Aeon keeps this $aeon
// and never sells it, so it is holders revenue, like the $aeon fees the treasury keeps.
const BANKR_HANDOVER_SENDERS = [
  '0x0a12cb732a1aed333d9310ce0028e2a17c867a93',
  '0x2cdd33d6ff2a897180c7f4e5a20f018bf0c16fd1',
  '0xf60633d02690e2a15a54ab919925f3d038df163e',
];

// $aeon arriving in the Aeon wallets from these addresses is not a buyback:
// fee claims (already counted as swap fee revenue), transfers between Aeon's
// own wallets / Safe owners, and Bankr's one-off handover of past fees.
const NOT_BUYBACK_SENDERS = new Set([
  MULTICURVE_INITIALIZER,
  AEON_FEE_SPLITTER,
  ...AEON_BENEFICIARIES,
  ...AEON_WALLETS,
  BUYBACK_WALLET,
  CLIENT_PAYMENTS_WALLET,
  '0x7e0512f8089886003798cdeb60c898b145634bd3', // Safe owner
  '0x0000ce08fa224696a819877070bf378e8b131acf', // Safe owner
  '0xc436834cefcb1bae4dc2988ffc0043beafb61133', // Safe owner
  // Bankr's fee handover, counted on its own line below
  ...BANKR_HANDOVER_SENDERS,
].map((a) => a.toLowerCase()));

const SWAP_EVENT = 'event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)';
const SWAP_TOPIC = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';

const DAY = 86400;

// off-chain outside revenue from Aeon's API. Rows are per UTC day, so a day is
// counted once, in the window that holds its 00:00 UTC.
async function addOffchainRevenue(options: FetchOptions, dailyFees: any, dailyRevenue: any) {
  const midnight = Math.ceil(options.fromTimestamp / DAY) * DAY;
  if (midnight >= options.toTimestamp) return;
  const day = new Date(midnight * 1000).toISOString().slice(0, 10);
  const res = await httpGet(AEON_REVENUE_API, { params: { from: day, to: day } });
  if (!Array.isArray(res?.outsideRevenue)) throw new Error(`aeon revenue API: no outsideRevenue for ${day}`);
  for (const row of res.outsideRevenue) {
    if (row.day !== day || row.tx) continue; // on-chain rows are counted from the wallets above
    // Number(null) and Number('') are 0, so a missing amount is rejected before conversion
    const usd = typeof row.usd === 'number' ? row.usd : NaN;
    const label = OFFCHAIN_REVENUE_LABELS[row.kind];
    if (!Number.isFinite(usd) || !label) throw new Error(`aeon revenue API: bad row ${JSON.stringify(row)}`);
    dailyFees.addUSDValue(usd, label);
    dailyRevenue.addUSDValue(usd, `${label} To Treasury`);
  }
}

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  // the treasury's share of the fees paid in $aeon: Aeon keeps this $aeon and never sells it
  // (no market sale from the deployer wallet or the Safe since launch), so like a buyback it
  // takes $aeon off the market for good
  const aeonFeesKept = options.createBalances();

  // treasury share of swap fees (WAD), read on-chain so beneficiary updates are reflected
  const shares = await options.api.multiCall({
    abi: 'function getShares(bytes32 poolId, address beneficiary) view returns (uint256 shares)',
    calls: [...AEON_BENEFICIARIES, AEON_FEE_SPLITTER].map((beneficiary) => ({
      target: MULTICURVE_INITIALIZER,
      params: [AEON_WETH_POOL_ID, beneficiary],
    })),
  });
  const splitterShareWad = BigInt(shares.pop());
  const treasuryShareWad = shares.reduce((sum: bigint, s: any) => sum + BigInt(s), 0n);
  // fees paid in $aeon: Aeon's own share before the splitter. Once the splitter pays its $aeon to an
  // Aeon wallet (2026-11-24), all of the fees paid in $aeon count as Aeon's, as Aeon reports
  // (https://www.aeon.fun/transparency: "100% of the $AEON pool fees go to the treasury").
  // On-chain the splitter (Bankr's 38%) and Aeon's own seat (57%) cover 95% of the shares.
  let aeonLegTreasuryShareWad = treasuryShareWad;
  if (splitterShareWad > 0n) {
    const aeonPayee = await options.api.call({
      target: AEON_FEE_SPLITTER,
      abi: 'function payee(address token) view returns (address)',
      params: [AEON_TOKEN],
    });
    if (AEON_WALLETS.includes(String(aeonPayee).toLowerCase())) aeonLegTreasuryShareWad = WAD;
  }

  const logs = await options.getLogs({
    target: UNIV4_POOL_MANAGER,
    eventAbi: SWAP_EVENT,
    // filter by indexed poolId (topic1): only swaps on the AEON/WETH pool
    topics: [SWAP_TOPIC, AEON_WETH_POOL_ID],
  });

  for (const log of logs) {
    // currency0 is WETH: measure fees on the WETH side of each swap,
    // same approximation as the canonical uniswap-v4 adapter.
    // BigInt math so large swaps keep full precision.
    const amount0 = BigInt(log.amount0);
    const absAmount0 = amount0 < 0n ? -amount0 : amount0;
    const fee = (absAmount0 * BigInt(log.fee)) / 1_000_000n; // dynamic fee in ppm
    dailyFees.add(WETH, fee, METRIC.SWAP_FEES);
    // The v4 PoolManager emits the swapper's balance delta (the same delta it books to
    // the caller), so a negative amount is the token the swapper paid in, and the LP fee
    // is charged on that input token. amount1 < 0: $aeon sold, fee paid in $aeon.
    if (BigInt(log.amount1) < 0n) {
      const treasuryFee = (fee * aeonLegTreasuryShareWad) / WAD;
      dailyRevenue.add(WETH, treasuryFee, "AEON-Paid Swap Fees to Treasury");
      aeonFeesKept.add(WETH, treasuryFee);
      dailySupplySideRevenue.add(WETH, fee - treasuryFee, "AEON-Paid Swap Fees to Launch Platform");
    } else {
      const treasuryFee = (fee * treasuryShareWad) / WAD;
      dailyRevenue.add(WETH, treasuryFee, "Token Swap Fees to Treasury");
      dailySupplySideRevenue.add(WETH, fee - treasuryFee, "Token Swap Fees to Launch Platform");
    }
  }

  // outside revenue received on-chain: anything paid into the dedicated client wallet
  // by a non-Aeon sender, and payments from the verified outside payers into the
  // deployer wallet or the Safe
  const outsidePaymentFilter = (label: string) => (log: any) => {
    const from = String(log.from).toLowerCase();
    if (OUTSIDE_PAYERS[from]) return OUTSIDE_PAYERS[from] === label;
    return label === 'Security Audit Fees' && String(log.to).toLowerCase() === CLIENT_PAYMENTS_WALLET && !NOT_BUYBACK_SENDERS.has(from);
  };
  for (const label of ['Security Audit Fees', 'Other Revenue']) {
    const received = await addTokensReceived({
      options,
      targets: [...AEON_WALLETS, CLIENT_PAYMENTS_WALLET],
      tokens: CLIENT_PAYMENT_TOKENS,
      logFilter: outsidePaymentFilter(label),
    });
    dailyFees.addBalances(received, label);
    dailyRevenue.addBalances(received, `${label} To Treasury`);
  }

  await addOffchainRevenue(options, dailyFees, dailyRevenue);

  // market buybacks: $aeon bought by the Aeon wallets through swap routers, e.g.
  // tx 0x6dfd84eb5e57240f7cb03026f7c96def9135c5f1574074ad2d686d576eb1bb04 (500 USDC in).
  // The hot wallet's moves to the Safe are excluded, so each buyback counts once.
  const buybacks = await addTokensReceived({
    options,
    targets: [...AEON_WALLETS, BUYBACK_WALLET],
    token: AEON_TOKEN,
    logFilter: (log: any) => !NOT_BUYBACK_SENDERS.has(String(log.from).toLowerCase()),
  });
  dailyHoldersRevenue.addBalances(buybacks, "Token Buy Back");
  dailyHoldersRevenue.addBalances(aeonFeesKept, "AEON Fees Kept By Treasury");

  // Bankr's handover of past $aeon fees to the Safe: kept by the treasury, never sold. It was
  // the launch platform's share when earned, so it is not taken out of Aeon's protocol revenue.
  const bankrHandover = await addTokensReceived({
    options,
    target: TREASURY_SAFE,
    token: AEON_TOKEN,
    fromAdddesses: BANKR_HANDOVER_SENDERS,
  });
  dailyHoldersRevenue.addBalances(bankrHandover, "Bankr Fee Handover");

  // buybacks are paid out of treasury income and the $aeon fees are kept, never sold,
  // so ProtocolRevenue = Revenue - HoldersRevenue
  const dailyProtocolRevenue = dailyRevenue.clone();
  dailyProtocolRevenue.subtract(buybacks, "Token Swap Fees to Treasury");
  dailyProtocolRevenue.subtract(aeonFeesKept, "AEON-Paid Swap Fees to Treasury");

  return {
    dailyFees,
    // every fee here is paid directly by traders or clients
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
  };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BASE],
  start: '2026-03-10',
  // protocol revenue goes negative in a window where a buyback is larger than that window's income
  allowNegativeValue: true,
  methodology: {
    Fees: 'Dynamic swap fee (1.2% steady-state) paid by users trading on the WETH/AEON Uniswap v4 pool on Base, plus outside revenue: client payments for security work and other paid services, received on-chain by Aeon wallets or reported by Aeon for payments made off-chain. Liquidity is protocol-owned multicurve positions, there are no third-party LPs.',
    UserFees: 'Swap fees paid by traders on the WETH/AEON pool, plus payments by Aeon clients for security work and other services.',
    Revenue: '57% of swap fees routed to the Aeon treasury per the on-chain beneficiary split, 100% of the swap fees paid in $aeon since 2026-11-24, when Bankr routed its seat through a splitter that pays all $aeon to Aeon, plus all outside revenue.',
    ProtocolRevenue: 'Aeon treasury share of swap fees paid in WETH (57%) plus all outside revenue, minus what the treasury spends on $aeon buybacks. The $aeon fees Aeon keeps are holders revenue, not protocol revenue.',
    SupplySideRevenue: 'Swap fees going to the launch platform beneficiaries (Bankr/Doppler & interface): 43% before 2026-11-24, then 43% of fees paid in WETH and none of the fees paid in $aeon.',
    HoldersRevenue: '$aeon bought back on the market by the Aeon wallets (deployer wallet, treasury Safe and buyback wallet), plus the treasury share of swap fees paid in $aeon and the past $aeon fees Bankr handed over on 2026-11-24, all kept by Aeon and never sold. Moves between Aeon wallets are not counted.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: 'Dynamic swap fee charged on WETH/AEON Uniswap v4 pool swaps, measured on the WETH side of each swap.',
      "Security Audit Fees": 'USDC, USDT or WETH paid by clients for security audits, into the dedicated client payments wallet or by verified client wallets into the Aeon wallets, plus audit fees Aeon reports as paid off-chain.',
      "API Fees": 'Payments for Aeon API usage that Aeon reports as paid off-chain.',
      "Other Revenue": 'Other outside payments to Aeon: USDC from verified outside wallets into the Aeon wallets, plus other revenue Aeon reports as paid off-chain.',
    },
    UserFees: {
      [METRIC.SWAP_FEES]: 'Dynamic swap fee paid by traders on the WETH/AEON Uniswap v4 pool, measured on the WETH side of each swap.',
      "Security Audit Fees": 'Payments by clients for security audits.',
      "API Fees": 'Payments for Aeon API usage made off-chain.',
      "Other Revenue": 'Other outside payments to Aeon.',
    },
    Revenue: {
      "Token Swap Fees to Treasury": '57% treasury share of swap fees paid in WETH (buys), per the on-chain beneficiary split.',
      "AEON-Paid Swap Fees to Treasury": 'Treasury share of swap fees paid in $aeon (sells): 57% per the on-chain beneficiary split, 100% since 2026-11-24 when the AeonFeeSplitter started paying Bankr\'s $aeon fees to the Aeon Safe.',
      "Security Audit Fees To Treasury": 'Client payments for security audits, kept in full by Aeon.',
      "API Fees To Treasury": 'Off-chain payments for Aeon API usage, kept in full by Aeon.',
      "Other Revenue To Treasury": 'Other outside payments, kept in full by Aeon.',
    },
    ProtocolRevenue: {
      "Token Swap Fees to Treasury": '57% treasury share of swap fees paid in WETH, per the on-chain beneficiary split, minus $aeon buybacks.',
      "AEON-Paid Swap Fees to Treasury": 'Treasury share of swap fees paid in $aeon (57%, 100% since 2026-11-24), minus the same $aeon kept by the treasury as holders revenue, so 0.',
      "Security Audit Fees To Treasury": 'Client payments for security audits, kept in full by Aeon.',
      "API Fees To Treasury": 'Off-chain payments for Aeon API usage, kept in full by Aeon.',
      "Other Revenue To Treasury": 'Other outside payments, kept in full by Aeon.',
    },
    SupplySideRevenue: {
      "Token Swap Fees to Launch Platform": '43% launch platform share of swap fees paid in WETH (Bankr/Doppler & interface beneficiaries).',
      "AEON-Paid Swap Fees to Launch Platform": 'Launch platform share of swap fees paid in $aeon: 43% before 2026-11-24, none since.',
    },
    HoldersRevenue: {
      "Token Buy Back": '$aeon bought on the market by the Aeon wallets through swap routers.',
      "Bankr Fee Handover": 'The $aeon swap fees Bankr\'s beneficiary seats had collected before 2026-11-24, handed over to the Aeon Safe on 2026-11-24 and kept, never sold.',
      "AEON Fees Kept By Treasury": 'Treasury share of swap fees paid in $aeon (57%, 100% since 2026-11-24). Aeon keeps this $aeon and has never sold any on the market, so it leaves the float like a buyback.',
    },
  },
  doublecounted: true, // uniswap
};

export default adapter;
