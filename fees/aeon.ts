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
//   38%   Bankr, held by the AeonFeeSplitter since 2026-11-24 (tx 0x4ed8ce5d10d3f7a409e771dbee130e08975bebfa03245f3a3c5c093dcd3f729a)
//   5%    other launch platform beneficiary
const UNIV4_POOL_MANAGER = '0x498581ff718922c3f8e6a244956af099b2652b2b';
const AEON_WETH_POOL_ID = '0x4a9b9e13975d26f4e3e17c655593bb82145dd4452aedafb826d856b817c9cfd4';
const WETH = ADDRESSES.base.WETH;
const WAD = 10n ** 18n;

const MULTICURVE_INITIALIZER = '0xD59cE43E53D69F190E15d9822Fb4540dCcc91178';
// Aeon-controlled beneficiaries over the pool's lifetime: shares are summed,
// so the beneficiary handoff between them doesn't skew historical revenue
const AEON_BENEFICIARIES = [
  '0x373509C3d065aE6049D6FF4e225B9936455d7A2b',
  '0x67976cebb5266b50a08c0dcb676e03baf305e3a2', // deployer wallet
];
// AeonFeeSplitter (verified on Basescan): pays the $aeon it claims to payee(AEON) and the WETH to Bankr
const AEON_FEE_SPLITTER = '0x3abded827b0bf48edab96c1d9823d7b615f2dbaf';

// Aeon wallets (https://www.aeon.fun/transparency)
const AEON_TOKEN = '0xbf8e8f0e8866a7052f948c16508644347c57aba3';
const DEPLOYER_WALLET = '0x67976cebb5266b50a08c0dcb676e03baf305e3a2';
const TREASURY_SAFE = '0xf1e958db7d1e4c074377946018ad645db4fb158e'; // Safe 3-of-3
// buyback hot wallet, forwards the bought $aeon to the Safe, e.g. tx 0xea43332f7b1625debbb0b6fdb5032578c2d1f5b0028ea498b4a927d4e8ff5f11
const BUYBACK_WALLET = '0x82c3ed288b20ff6007caf174712a58f22e08afbb';
const AEON_WALLETS = [DEPLOYER_WALLET, TREASURY_SAFE];
// Dedicated wallet that only receives client payments for Aeon's paid
// security work (audits). Every USDC/USDT/WETH transfer into it is client
// revenue, except transfers from Aeon's own wallets.
const CLIENT_PAYMENTS_WALLET = '0xf0c0b943487a895bb2e889c4acb048f3422d5d62';

// The Aeon wallets also receive swap outputs, fee claims and refunds, so only these verified outside payers count as revenue
const PAYMENT_TOKENS = [ADDRESSES.base.USDC, ADDRESSES.base.USDT, WETH];
const OUTSIDE_PAYERS: Record<string, string> = {
  '0x632ee0ef9461fe1ea4e802e68c5f761d9c07942c': 'Security Audit Fees', // client multisig, e.g. tx 0x15a712df64f40e9108a59eb988ac2d4e77ef99fb04cb2ee7df628117d86b07d7
  '0xe755c4568d228267964b85bad6ebedc53e56cfbe': 'Other Revenue', // listed on /transparency, e.g. tx 0x89a53401b68ce9d8d704d7710a553363caa5a669d357dc1773a1015969bff0df
};

// Aeon's revenue feed: rows with `tx: null` were paid off-chain, rows with a tx are counted on Base
const AEON_REVENUE_API = 'https://www.aeon.fun/v1/revenue';
const OFFCHAIN_REVENUE_LABELS: Record<string, string> = {
  security: 'Security Audit Fees',
  api: 'API Fees',
  other: 'Other Revenue',
};

// Bankr's one-off handover (2026-11-24) of $aeon fees its seats had claimed, e.g. tx 0x6b18cbb53f9ec0f036a4ceeabb5d9c70e400093a0cd8b49cce70499e50d3a0ed
const BANKR_HANDOVER_SENDERS = [
  '0x0a12cb732a1aed333d9310ce0028e2a17c867a93',
  '0x2cdd33d6ff2a897180c7f4e5a20f018bf0c16fd1', // Bankr beneficiary seat
  '0xf60633d02690e2a15a54ab919925f3d038df163e', // Bankr beneficiary seat
];

// $aeon arriving in the Aeon wallets from these addresses is not a buyback:
// fee claims (already counted as swap fee revenue), transfers between Aeon's
// own wallets / Safe owners, and Bankr handing over $aeon its seats had claimed.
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
  ...BANKR_HANDOVER_SENDERS,
].map((a) => a.toLowerCase()));

const SWAP_EVENT = 'event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)';
const SWAP_TOPIC = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  // treasury share of the fees paid in $aeon, taken into the treasury as $aeon instead of being sold for WETH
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
  // the splitter's seat counts for fees paid in $aeon once it pays its $aeon to an Aeon wallet
  let aeonPaidTreasuryShareWad = treasuryShareWad;
  if (splitterShareWad > 0n) {
    const aeonPayee = await options.api.call({
      target: AEON_FEE_SPLITTER,
      abi: 'function payee(address token) view returns (address)',
      params: [AEON_TOKEN],
    });
    if (AEON_WALLETS.includes(aeonPayee.toLowerCase())) aeonPaidTreasuryShareWad += splitterShareWad;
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
    // Swap emits the swapper's balance delta: amount1 < 0 means $aeon was paid in, so the fee is paid in $aeon
    if (BigInt(log.amount1) < 0n) {
      const treasuryFee = (fee * aeonPaidTreasuryShareWad) / WAD;
      dailyRevenue.add(WETH, treasuryFee, "AEON-Paid Swap Fees to Treasury");
      aeonFeesKept.add(WETH, treasuryFee);
      dailySupplySideRevenue.add(WETH, fee - treasuryFee, "AEON-Paid Swap Fees to Launch Platform");
    } else {
      const treasuryFee = (fee * treasuryShareWad) / WAD;
      dailyRevenue.add(WETH, treasuryFee, "Token Swap Fees to Treasury");
      dailySupplySideRevenue.add(WETH, fee - treasuryFee, "Token Swap Fees to Launch Platform");
    }
  }

  for (const [payer, label] of Object.entries(OUTSIDE_PAYERS)) {
    const received = await addTokensReceived({
      options,
      targets: AEON_WALLETS,
      tokens: PAYMENT_TOKENS,
      fromAddressFilter: payer,
    });
    dailyFees.addBalances(received, label);
    dailyRevenue.addBalances(received, `${label} To Treasury`);
  }

  const clientPayments = await addTokensReceived({
    options,
    target: CLIENT_PAYMENTS_WALLET,
    tokens: PAYMENT_TOKENS,
    logFilter: (log: any) => !NOT_BUYBACK_SENDERS.has(String(log.from).toLowerCase()),
  });
  dailyFees.addBalances(clientPayments, "Security Audit Fees");
  dailyRevenue.addBalances(clientPayments, "Security Audit Fees To Treasury");

  // market buybacks: $aeon bought by the Aeon wallets through swap routers,
  // e.g. tx 0x6dfd84eb5e57240f7cb03026f7c96def9135c5f1574074ad2d686d576eb1bb04 (500 USDC in)
  const buybacks = await addTokensReceived({
    options,
    targets: [...AEON_WALLETS, BUYBACK_WALLET],
    token: AEON_TOKEN,
    logFilter: (log: any) => !NOT_BUYBACK_SENDERS.has(String(log.from).toLowerCase()),
  });
  dailyHoldersRevenue.addBalances(buybacks, "Token Buy Back");
  dailyHoldersRevenue.addBalances(aeonFeesKept, "AEON Fees Kept By Treasury");

  // buybacks and kept $aeon fees come out of treasury income, so both leave ProtocolRevenue
  const dailyProtocolRevenue = dailyRevenue.clone();
  dailyProtocolRevenue.subtract(buybacks, "Token Swap Fees to Treasury");
  dailyProtocolRevenue.subtract(aeonFeesKept, "AEON-Paid Swap Fees to Treasury");

  // was Bankr's supply side share when earned, never Aeon revenue, so it is not taken out of ProtocolRevenue
  const bankrHandover = await addTokensReceived({
    options,
    target: TREASURY_SAFE,
    token: AEON_TOKEN,
    logFilter: (log: any) => BANKR_HANDOVER_SENDERS.includes(String(log.from).toLowerCase()),
  });
  dailyHoldersRevenue.addBalances(bankrHandover, "Bankr Fee Handover");

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue,
  };
}

async function fetchOffchain(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  const day = options.dateString;
  const res = await httpGet(AEON_REVENUE_API, { params: { from: day, to: day } });
  if (!Array.isArray(res?.outsideRevenue)) throw new Error(`aeon revenue API: no outsideRevenue for ${day}`);
  for (const row of res.outsideRevenue) {
    if (row.day !== day || row.tx !== null) continue;
    const label = OFFCHAIN_REVENUE_LABELS[row.kind];
    if (!Number.isFinite(row.usd) || !label) throw new Error(`aeon revenue API: bad row ${JSON.stringify(row)}`);
    dailyFees.addUSDValue(row.usd, label);
    dailyRevenue.addUSDValue(row.usd, `${label} To Treasury`);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
}

const adapter: SimpleAdapter = {
  version: 1, // the off-chain revenue API only has per-day rows
  adapter: {
    [CHAIN.BASE]: { fetch, start: '2026-03-10' },
    [CHAIN.OFF_CHAIN]: { fetch: fetchOffchain, start: '2026-03-10' },
  },
  // protocol revenue goes negative in a window where a buyback is larger than that window's income
  allowNegativeValue: true,
  methodology: {
    Fees: 'Dynamic swap fee (1.2% steady-state) paid by users trading on the WETH/AEON Uniswap v4 pool on Base, plus USDC, USDT or WETH paid by clients into the dedicated client payments wallet or by verified outside payers into the Aeon wallets (security audits and other services), and payments Aeon reports as made off-chain. Liquidity is protocol-owned multicurve positions, there are no third-party LPs.',
    UserFees: 'Swap fees paid by traders on the WETH/AEON pool, plus payments by Aeon clients for security audits, API usage and other services, on-chain or off-chain.',
    Revenue: 'Aeon treasury share of swap fees per the on-chain beneficiary split: 57% of fees paid in WETH, and 57% of fees paid in $aeon before 2026-11-24, 95% since, when Bankr\'s 38% seat moved to a splitter that pays its $aeon to Aeon. Plus all client and outside payments, on-chain or off-chain.',
    ProtocolRevenue: 'Aeon treasury share of swap fees paid in WETH (57%) plus all client and outside payments, on-chain or off-chain, minus what the treasury spends on $aeon buybacks. Swap fees paid in $aeon are kept as $aeon and counted as holders revenue instead.',
    SupplySideRevenue: 'Swap fees going to the launch platform beneficiaries (Bankr/Doppler & interface): 43% of fees paid in WETH, and 43% of fees paid in $aeon before 2026-11-24, 5% since.',
    HoldersRevenue: '$aeon bought back on the market by the Aeon wallets (deployer wallet, treasury Safe and buyback wallet), plus the treasury share of swap fees paid in $aeon, which the treasury takes in as $aeon (57% before 2026-11-24, 95% since), plus the past $aeon fees Bankr handed to the treasury on 2026-11-24. Moves between Aeon wallets are not counted.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.SWAP_FEES]: 'Dynamic swap fee charged on WETH/AEON Uniswap v4 pool swaps, measured on the WETH side of each swap.',
      "Security Audit Fees": 'USDC, USDT or WETH paid for security audits into the dedicated client payments wallet, or by a verified client wallet into the Aeon wallets, plus audit fees Aeon reports as paid off-chain.',
      "API Fees": 'Payments for Aeon API usage that Aeon reports as paid off-chain.',
      "Other Revenue": 'USDC, USDT or WETH paid into the Aeon wallets by a verified outside wallet for other services, plus other revenue Aeon reports as paid off-chain.',
    },
    UserFees: {
      [METRIC.SWAP_FEES]: 'Dynamic swap fee paid by traders on the WETH/AEON Uniswap v4 pool, measured on the WETH side of each swap.',
      "Security Audit Fees": 'Payments by clients for security audits.',
      "API Fees": 'Payments for Aeon API usage made off-chain.',
      "Other Revenue": 'Payments by outside wallets for other services.',
    },
    Revenue: {
      "Token Swap Fees to Treasury": '57% treasury share of swap fees paid in WETH (buys), per the on-chain beneficiary split.',
      "AEON-Paid Swap Fees to Treasury": 'Treasury share of swap fees paid in $aeon (sells): 57% before 2026-11-24, 95% since, when Bankr\'s 38% seat moved to a splitter that pays its $aeon to the Aeon Safe.',
      "Security Audit Fees To Treasury": 'Client payments for security audits, kept in full by Aeon.',
      "API Fees To Treasury": 'Off-chain payments for Aeon API usage, kept in full by Aeon.',
      "Other Revenue To Treasury": 'Other outside payments, kept in full by Aeon.',
    },
    ProtocolRevenue: {
      "Token Swap Fees to Treasury": '57% treasury share of swap fees paid in WETH, per the on-chain beneficiary split, minus $aeon buybacks.',
      "AEON-Paid Swap Fees to Treasury": 'Treasury share of swap fees paid in $aeon, minus the same amount counted as holders revenue because it is kept as $aeon.',
      "Security Audit Fees To Treasury": 'Client payments for security audits, kept in full by Aeon.',
      "API Fees To Treasury": 'Off-chain payments for Aeon API usage, kept in full by Aeon.',
      "Other Revenue To Treasury": 'Other outside payments, kept in full by Aeon.',
    },
    SupplySideRevenue: {
      "Token Swap Fees to Launch Platform": '43% launch platform share of swap fees paid in WETH (Bankr/Doppler & interface beneficiaries).',
      "AEON-Paid Swap Fees to Launch Platform": 'Launch platform share of swap fees paid in $aeon: 43% before 2026-11-24, 5% since.',
    },
    HoldersRevenue: {
      "Token Buy Back": '$aeon bought on the market by the Aeon wallets through swap routers.',
      "AEON Fees Kept By Treasury": 'Treasury share of swap fees paid in $aeon, taken in as $aeon: 57% before 2026-11-24, 95% since.',
      "Bankr Fee Handover": 'Past $aeon swap fees of the launch platform that Bankr handed to the Aeon treasury on 2026-11-24.',
    },
  },
  doublecounted: true, // uniswap
};

export default adapter;
