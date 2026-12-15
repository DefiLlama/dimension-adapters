// Changes to this adapter's revenue methodology require further approval before merging:
// a Trueo market depends on this data.

import ADDRESSES from '../../helpers/coreAssets.json'
import { SimpleAdapter, FetchOptions, Dependencies } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import { httpGet } from "../../utils/fetchURL";
import PromisePool from "@supercharge/promise-pool";

const USDC_MINT = ADDRESSES.solana.USDC;

// On-chain crypto gacha sinks. All non-team USDC inflows are pack purchases, so there is no
// price-tier filter: CC keeps launching new tiers (150/151/420/5000 in Jul-2026) and a hardcoded
// tier list silently drops their revenue until someone notices. Same rule as the fiat rail below.
const GACHA_ONCHAIN_ADDRESSES = [
  'GachazZscHZ5bn3vnq1yEC4zpYdhAYJBzuKJwSJksc9z', // decommissioned pre-Dec-2025, kept for history
  'GachaNgyXTU3zFogQ8Z5jR2BLXs8215X2AtEH18VxJq3', // primary on-chain sink
];

// CC fiat/credit-card rail. Card-pack purchases settle off-chain (card/Coinbase) and then
// top this wallet up in BUNDLED amounts (e.g. $200 = 2 packs, $750 = 3 packs).
const GACHA_FIAT_ADDRESS = '96DULv1BqYfe5wyMr6pVUNC6Uyrtj6yr3tNi6VtfwW9s';

const CARDS_MINT = 'CARDSccUMFKoPRZxt5vt3ksUbxEFEcnZ3H2pd3dKxYjp';

// CARDS flows:
// - buyback bot: funded with USDC from the gacha sink, buys CARDS on the Raydium CARDS/USDC pool
//   and later burns them. Holders revenue, counted at purchase (CARDS received from the pool).
// - LP fees: the treasury is an LP of the same pool and claims fees in both tokens. The USDC side
//   goes to fees, revenue and protocol revenue; the CARDS side (burned by the team) goes to fees,
//   revenue and holders revenue. Only fee-only claims are counted (Raydium decrease_liquidity
//   with liquidity = 0), so liquidity withdrawals are excluded.
const BUYBACK_BOTS = [
  '3nGNwiz1qevPjhEoQi1dLj16oTkjmbevTnpV9piWY7Kq', // active 2026-04-19..2026-11-23, kept for history
  'ECASD6kih8qMvZS9D75SUUEUcj2zsosTYcFrN4WPUc87', // funded by the gacha sink from 2026-11-24, buys from 2026-12-02
];
const TREASURY = '3PnVBrb4wPLFLW38oaYR7dA6HSfKpawxHGESPj5kF1QB'; // Squads multisig
const CARDS_USDC_POOL = 'HnhpJPJgBG2KwniMTNW8cVBHvk1hFog3RC3kjnyc23tD'; // Raydium CLMM pool state (owner of the vaults)
const RAYDIUM_CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
// Anchor discriminators of decrease_liquidity_v2 and decrease_liquidity; the u128 liquidity
// argument follows the discriminator, 16 zero bytes means a fee-only claim.
const DECREASE_LIQUIDITY_DISCRIMINATORS = ['3a7fbc3e4f52c460', 'a026d06f685b2c01'];

// Card cost (COGS): a pulled card the user does not sell back within the 72h instant-buyback
// window leaves CC's inventory. Its cost is 85% of the card's insured value, CC's approximate
// procurement cost (not observable onchain). Recognized when the window closes, so a run covers
// pulls made 72h before its own window.
// - pulls and sell-backs are the card moves (Core assets and legacy pNFTs) in txs signed by a
//   gacha sink; a sell-back tx also pays the user USDC from the sink, a pull does not
// - pulls bought on the EVM storefronts go to the custody wallet below and are burned and bridged
//   right after, so they are not Solana pulls
// - the insured value comes from CC's card API, which also serves burned (redeemed) cards
const BUYBACK_WINDOW = 72 * 3600;
const CARD_COST_RATE = 0.85;
const EVM_CUSTODY = 'EVMDhjXdFJsA9GFDP6PXAtPHxvhtD9JUiLTxAhLNTiLw';
const MPL_CORE = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d';
const CORE_TRANSFER_DISCRIMINATOR = '0e'; // TransferV1, accounts: asset, collection, payer, authority, new owner
const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'; // every gacha card move carries a pull-id memo
const CARD_API = 'https://api.collectorcrypt.com/cards/publicNft';

const TEAM_ADDRESSES = [
  'BAxTk97HsaJqbnbFmTiQTaL4KSRvJ8Y65ArZCsP6vA5M',
  '21KhtC7y2JGYvwc8dcGqTdbrudbM8fgMPJsVwxRQqdY8',
  'DFEstpYN3fsz93AC9v2ujzPPngPgodqH2xxopuyfSsAE',
  'HW2HRqN1pXQGH9GfP9xet4XwqtLqFyYGDNRKjUAVgh9u',
  'HighJBfnAaqH9cKkeMErQFJZ4ATxQJwxqFupX6zaKTns',
  'LGNDXqcm6U57QQ6Ad7icZ6oizkAVKRWrw97KwZy5nVf',
  'EpicWWZspT1trKndbDDr29ULViN56rN5vofWSKZp8ePF',
  'Mid9NeCpPNxP59fAdsLgMLy7BYexxXFw52ZP58Jrney',
  'Lowq9dkpY43VpjfYeRjtKfGA6JtB7HaMmwQgXkjHLvN',
  'Low6UekJP3QrFVMfNRTL8CPK2SiGFhvp57sgF2pkmVu',
  'miDtj3vgdxVykHzRyFwyG8MXpvK8eQqamSLVdBr7WPt',
  'HiGHqwYddP5N2waqUmXPdaASpMpUEvfqPr2fSawctEb',
  'epiC3zkqa1RfcPMMM1Kc8m3GZGDwF2RmjbfA3g1BBjn',
  'LGNDfXQFMiRMz3qqTNAREmRFQutMvazqqRrzn5i98uj',
  'SPrT7eFrCM9UJ4j7Xf9iktKCoBwJjfykFbiNbRsKQm8',
  'Cc4pHGnoaRWL1WnHsV517T3YvQn5gLDBMiuVXkF9rZhK',
  '8373hLiAEXxaJ3oV7SRzx4KHwurEg9rEG98tUPj1sdtX',
  'onePMfirJs2Rx3eixoPnjY6NHiaC74pkQ2k313K2Lxs',
  'SportGmqffp9zC3VZV7Wwz6s2nCkEB5Q3nVwKGU4esD',
  'DQPERZ9e86pNJ4mhUnCEP8V75yxZofsipoVrRWT5Wdxd',
  'cc3novbXuNSe292qKH2gGhxToaWjuBvJbA7zQf8NVxi',
  'GachaNgyXTU3zFogQ8Z5jR2BLXs8215X2AtEH18VxJq3',
  'GachazZscHZ5bn3vnq1yEC4zpYdhAYJBzuKJwSJksc9z',
  '96DULv1BqYfe5wyMr6pVUNC6Uyrtj6yr3tNi6VtfwW9s',
  'jrS7Pbn38wKiPsXbyNhGCr3icfXuJxdytZr1N4TwdFu', // CC bot wallet, sends USDC into the gacha sink
  ...BUYBACK_BOTS, // buyback bots: their USDC funding from the gacha sink is not a pack buyback spend
  TREASURY,
  'DwMFE83LZM8AsHyyPTPncp2BD7uqHFmc4Q4CV6Yejqwa', // CC ops wallet, forwards USDC to DFEstp
]

const EVM_GACHA_CONTRACTS = [
  '0x4d56B148624e17FD53c08D1C4998e8e3945bDE28',
  '0xcAf560ff1Df73ab51FdB5eEDB834581cbc82611f', // https://gacha.collectorcrypt.com/api/evm/chains
];
const PAID_EVENT = 'event Paid(address indexed payer, address indexed token, uint256 amount, string memo)';
const PAID_WITH_SIGNATURE_EVENT = 'event PaidWithSignature(address indexed payer, address indexed token, uint256 amount, string memo, uint8 v, bytes32 r, bytes32 s)';
const SOLD_BACK_EVENT = 'event SoldBack(address indexed seller, uint256 indexed tokenId, uint256 amount, uint256 nonce)';

const EVM_TEAM_ADDRESSES = new Set([
  '0x712b45b8a65a17888105e20a110101791fd102a5', // treasury, tops up the contract with plain transfers
  '0x9794b4215a437d4468b7d1a1b4da1d3cf607feec', // minting wallet (smart-contract wallet)
  '0x934edb099ff7d5b861dd65b64dc735ac986c0956', // minting contract, calls the card NFT mint
  '0x6903e3e3621d9fce7acfb9714da61bc03a60aa00', // test buyer, funded by the minting wallet
  '0x1f4b1a9f43fb7be7923a9f48b12ac23cb377702b', // gacha contract deployer
]);

const chainConfig: Record<string, { start: string, paymentToken?: string }> = {
  [CHAIN.SOLANA]: { start: '2025-06-04' },
  [CHAIN.BASE]: { start: '2026-08-30', paymentToken: ADDRESSES.base.USDC },
  [CHAIN.ROBINHOOD]: { start: '2026-09-25', paymentToken: ADDRESSES.robinhood.USDG },
  [CHAIN.ARBITRUM]: { start: '2026-11-03', paymentToken: ADDRESSES.arbitrum.USDC_CIRCLE },
};

const timeRange = (options: FetchOptions) =>
  `block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})`;

const teamAddresses = TEAM_ADDRESSES.map(addr => `'${addr}'`).join(', ');
const decreaseLiquidityDiscriminators = DECREASE_LIQUIDITY_DISCRIMINATORS.map(d => `'${d}'`).join(', ');
const gachaOnchainAddresses = GACHA_ONCHAIN_ADDRESSES.map(addr => `'${addr}'`).join(', ');
const buybackBots = BUYBACK_BOTS.map(addr => `'${addr}'`).join(', ');

// Cards pulled in [start - 72h, end - 72h) that were not sold back within 72h of the pull.
const getKeptCards = async (options: FetchOptions): Promise<string[]> => {
  const pullsFrom = options.startTimestamp - BUYBACK_WINDOW;
  const pullsTo = options.endTimestamp - BUYBACK_WINDOW;
  const scan = `block_timestamp >= TO_TIMESTAMP_NTZ(${pullsFrom}) AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})`;
  const sinks = GACHA_ONCHAIN_ADDRESSES.map(addr => `'${addr}'`).join(', ');
  const rows = await queryAllium(`
    WITH gacha_txs AS (
      SELECT DISTINCT txn_id FROM solana.raw.instructions
      WHERE program_id = '${MEMO_PROGRAM}' AND parent_tx_signer IN (${sinks}) AND ${scan}
    ),
    sell_back_txs AS (
      SELECT DISTINCT txn_id FROM solana.assets.transfers
      WHERE from_address IN (${sinks}) AND mint = '${USDC_MINT}' AND ${scan}
    ),
    card_moves AS (
      SELECT txn_id, block_timestamp, accounts[0]::string AS card, accounts[4]::string AS new_owner
      FROM solana.raw.instructions
      WHERE program_id = '${MPL_CORE}' AND data_hex_first2 = '${CORE_TRANSFER_DISCRIMINATOR}'
        AND parent_tx_signer IN (${sinks}) AND ${scan}
      UNION ALL
      SELECT txn_id, block_timestamp, mint, to_address
      FROM solana.assets.transfers
      WHERE raw_amount = 1 AND mint <> '${USDC_MINT}' AND ${scan}
        AND txn_id IN (SELECT txn_id FROM gacha_txs)
    ),
    sell_backs AS (
      SELECT card, block_timestamp, new_owner FROM card_moves
      WHERE txn_id IN (SELECT txn_id FROM sell_back_txs)
    ),
    pulls AS (
      SELECT card, block_timestamp FROM card_moves
      WHERE txn_id NOT IN (SELECT txn_id FROM sell_back_txs)
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${pullsFrom}) AND block_timestamp < TO_TIMESTAMP_NTZ(${pullsTo})
        AND new_owner <> '${EVM_CUSTODY}'
        AND new_owner NOT IN (SELECT new_owner FROM sell_backs) -- inventory moves between machine vaults
    )
    SELECT p.card FROM pulls p
    WHERE NOT EXISTS (
      SELECT 1 FROM sell_backs s
      WHERE s.card = p.card AND s.block_timestamp > p.block_timestamp
        AND s.block_timestamp <= DATEADD(second, ${BUYBACK_WINDOW}, p.block_timestamp)
    )
  `);
  return rows.map((row: any) => row.card);
}

const getInsuredValue = async (cards: string[]) => {
  let total = 0;
  // the API throttles bursts, keep concurrency low
  const { errors } = await PromisePool.withConcurrency(3).for(cards).process(async (card) => {
    const { insuredValue } = await httpGet(`${CARD_API}/${card}`);
    const value = Number(insuredValue);
    if (insuredValue == null || !Number.isFinite(value)) throw new Error(`collector-crypt: no insured value for card ${card}`);
    total += value;
  });
  if (errors.length) throw errors[0];
  return total;
}

const fetchEvm = async (options: FetchOptions) => {
  const paymentToken = chainConfig[options.chain].paymentToken!;
  const isUser = (address: string) => !EVM_TEAM_ADDRESSES.has(address.toLowerCase());

  const [paid, paidWithSignature, soldBack] = await Promise.all([PAID_EVENT, PAID_WITH_SIGNATURE_EVENT, SOLD_BACK_EVENT]
    .map(eventAbi => options.getLogs({ targets: EVM_GACHA_CONTRACTS, eventAbi })));

  const dailyVolume = options.createBalances();
  const dailyUserFees = options.createBalances();
  for (const log of [...paid, ...paidWithSignature]) {
    if (log.token.toLowerCase() !== paymentToken.toLowerCase() || !isUser(log.payer)) continue;
    dailyVolume.add(paymentToken, log.amount);
    dailyUserFees.add(paymentToken, log.amount, 'Gacha Pack Sales');
  }
  for (const log of soldBack) {
    if (isUser(log.seller)) dailyUserFees.subtractToken(paymentToken, log.amount, 'Pack Buyback Spends');
  }

  return {
    dailyVolume,
    dailyFees: dailyUserFees,
    dailyRevenue: dailyUserFees,
    dailyUserFees,
    dailyProtocolRevenue: dailyUserFees,
  }
}

const fetchSolana = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  const query = `
    WITH gacha_in AS (
      SELECT
        COALESCE(SUM(amount), 0) AS onchain_spend
      FROM solana.assets.transfers
      WHERE to_address IN (${gachaOnchainAddresses})
        AND from_address NOT IN (${teamAddresses})
        AND mint = '${USDC_MINT}'
        AND ${timeRange(options)}
    ),
    gacha_fiat AS (
      SELECT
        COALESCE(SUM(amount), 0) AS fiat_spend
      FROM solana.assets.transfers
      WHERE to_address = '${GACHA_FIAT_ADDRESS}'
        AND from_address NOT IN (${teamAddresses})
        AND mint = '${USDC_MINT}'
        AND ${timeRange(options)}
    ),
    fees AS (
      SELECT
        COALESCE(SUM(amount), 0) AS inflow
      FROM solana.assets.transfers
      WHERE to_address = 'DQPERZ9e86pNJ4mhUnCEP8V75yxZofsipoVrRWT5Wdxd'
        AND mint = '${USDC_MINT}'
        AND ${timeRange(options)}
    ),
    partner_payout_txs AS (
      SELECT DISTINCT txn_id
      FROM solana.raw.instructions
      WHERE program_id = '${MEMO_PROGRAM}'
        AND parent_tx_signer IN (${gachaOnchainAddresses})
        AND parsed::string LIKE 'Partner payout%'
        AND ${timeRange(options)}
    ),
    sink_out AS (
      SELECT
        COALESCE(SUM(IFF(txn_id IN (SELECT txn_id FROM partner_payout_txs), 0, amount)), 0) AS buyback,
        COALESCE(SUM(IFF(txn_id IN (SELECT txn_id FROM partner_payout_txs), amount, 0)), 0) AS partner_payout
      FROM solana.assets.transfers
      WHERE from_address IN (${gachaOnchainAddresses})
        AND to_address NOT IN (${teamAddresses})
        AND mint = '${USDC_MINT}'
        AND ${timeRange(options)}
    ),
    cards_buyback AS (
      SELECT COALESCE(SUM(raw_amount), 0) AS cards_bought
      FROM solana.assets.transfers
      WHERE to_address IN (${buybackBots})
        AND from_address = '${CARDS_USDC_POOL}'
        AND mint = '${CARDS_MINT}'
        AND ${timeRange(options)}
    ),
    lp_claim_txs AS (
      SELECT txn_id
      FROM (
        SELECT txn_id, data_hex FROM solana.raw.inner_instructions
        WHERE program_id = '${RAYDIUM_CLMM}'
          AND data_hex_first16 IN (${decreaseLiquidityDiscriminators})
          AND accounts[0]::string = '${TREASURY}'
          AND ${timeRange(options)}
        UNION ALL
        SELECT txn_id, data_hex FROM solana.raw.instructions
        WHERE program_id = '${RAYDIUM_CLMM}'
          AND data_hex_first16 IN (${decreaseLiquidityDiscriminators})
          AND accounts[0]::string = '${TREASURY}'
          AND ${timeRange(options)}
      )
      GROUP BY txn_id
      HAVING MAX(CASE WHEN SUBSTR(data_hex, 17, 32) = REPEAT('0', 32) THEN 0 ELSE 1 END) = 0
    ),
    lp_fees AS (
      SELECT
        COALESCE(SUM(CASE WHEN t.mint = '${USDC_MINT}' THEN t.amount END), 0) AS usdc,
        COALESCE(SUM(CASE WHEN t.mint = '${CARDS_MINT}' THEN t.raw_amount END), 0) AS cards_raw
      FROM solana.assets.transfers t
      JOIN lp_claim_txs c ON t.txn_id = c.txn_id
      WHERE t.from_address = '${CARDS_USDC_POOL}'
        AND t.to_address = '${TREASURY}'
        AND t.mint IN ('${USDC_MINT}', '${CARDS_MINT}')
        AND ${timeRange(options)}
    )
    SELECT
      COALESCE(g.onchain_spend, 0) AS gacha_spend_onchain,
      COALESCE(gf.fiat_spend, 0) AS gacha_spend_fiat,
      COALESCE(f.inflow, 0) AS fees_royalty,
      COALESCE(b.buyback, 0) AS buyback,
      COALESCE(b.partner_payout, 0) AS partner_payout,
      COALESCE(cb.cards_bought, 0) AS cards_buyback,
      COALESCE(lf.usdc, 0) AS lp_fees_usdc,
      COALESCE(lf.cards_raw, 0) AS lp_fees_cards
    FROM gacha_in g
      CROSS JOIN gacha_fiat gf
      CROSS JOIN fees f
      CROSS JOIN sink_out b
      CROSS JOIN cards_buyback cb
      CROSS JOIN lp_fees lf
  `;

  const [data, keptCards] = await Promise.all([queryAllium(query), getKeptCards(options)]);
  const cardCost = (await getInsuredValue(keptCards)) * CARD_COST_RATE;

  if (!data || data.length === 0) throw new Error('collector-crypt: empty Allium result');
  const result = data[0];

  // User fees: the gacha business (what users pay, net of pack buybacks).
  const dailyUserFees = options.createBalances();
  const onchainSpend = Number(result.gacha_spend_onchain || 0);
  if (onchainSpend) {
    dailyVolume.addUSDValue(onchainSpend);
    dailyUserFees.addUSDValue(onchainSpend, 'Gacha Pack Sales');
  }
  const fiatSpend = Number(result.gacha_spend_fiat || 0);
  if (fiatSpend) {
    dailyVolume.addUSDValue(fiatSpend);
    dailyUserFees.addUSDValue(fiatSpend, 'Gacha Fiat Pack Sales');
  }
  dailyUserFees.addUSDValue(result.fees_royalty, 'Royalty Fees');
  dailyUserFees.addUSDValue(-result.buyback, 'Pack Buyback Spends');

  const cardsBought = Number(result.cards_buyback || 0);
  const lpFeesCards = Number(result.lp_fees_cards || 0);

  // Fees = user fees + both sides of the claimed LP fees.
  const dailyFees = dailyUserFees.clone();
  dailyFees.addUSDValue(result.lp_fees_usdc, 'LP Fees');
  dailyFees.add(CARDS_MINT, lpFeesCards, 'LP Fees');

  // Protocol revenue = user fees + USDC side of the LP fees, minus the gacha revenue spent on the
  // buyback. The CARDS side of the LP fees goes straight to holders and never enters protocol revenue.
  const dailyProtocolRevenue = dailyUserFees.clone();
  dailyProtocolRevenue.addUSDValue(result.lp_fees_usdc, 'LP Fees');
  if (cardsBought > 0) {
    dailyHoldersRevenue.add(CARDS_MINT, cardsBought, 'Token Buyback');
    dailyProtocolRevenue.add(CARDS_MINT, -cardsBought, 'Token Buyback');
  }
  if (lpFeesCards > 0) dailyHoldersRevenue.add(CARDS_MINT, lpFeesCards, 'LP Fees');

  // Builders who adopt a CC machine earn a per-pack fee out of the pack price (capped at 10%), accrued
  // offchain and paid in USDC from the gacha sink in admin-released batches with a "Partner payout <code>"
  // memo (https://docs.collectorcrypt.com/gacha/api, "How fees accrue and pay out"). The accrual is not
  // visible onchain, so the payout is booked on the day it is paid.
  const partnerPayout = Number(result.partner_payout || 0);

  // Revenue = fees minus the cost of the cards users kept and the builder payouts, netted under the pack sales label.
  const dailySupplySideRevenue = options.createBalances();
  dailySupplySideRevenue.addUSDValue(cardCost, 'Cost Of Cards Kept By Users');
  dailySupplySideRevenue.addUSDValue(partnerPayout, 'Gacha Pack Sales To Partners');
  const dailyRevenue = dailyFees.clone();
  dailyRevenue.addUSDValue(-cardCost - partnerPayout, 'Gacha Pack Sales');
  dailyProtocolRevenue.addUSDValue(-cardCost - partnerPayout, 'Gacha Pack Sales');

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue,
    dailySupplySideRevenue,
    dailyUserFees,
    dailyHoldersRevenue,
    dailyProtocolRevenue,
  }
}

const fetch = (options: FetchOptions) =>
  options.chain === CHAIN.SOLANA ? fetchSolana(options) : fetchEvm(options);

const methodology = {
  Volume: "Gacha pack sales across Collector Crypt and integrated storefronts, including Jupiter Gacha, settled onchain on Solana, Base, Robinhood Chain and Arbitrum or through the CC fiat/credit-card rail.",
  Fees: "Gacha card pack sales (on-chain on Solana, Base, Robinhood Chain and Arbitrum, and fiat/credit-card) and marketplace royalties, net of gacha pack buybacks, plus the LP fees the treasury claims from the CARDS/USDC pool.",
  Revenue: "Gacha card pack sales and marketplace royalties net of gacha pack buybacks, plus the LP fees the treasury claims from the CARDS/USDC pool, minus the cost of the cards users keep (Solana) and the pack fees paid out to partner storefronts.",
  SupplySideRevenue: "Cost of the cards users pull on Solana and keep past the 72h instant-buyback window (85% of each card's insured value, CC's approximate procurement cost), plus the per-pack fees CC pays out onchain to partner storefronts that run its machines.",
  UserFees: "Gacha pack sales and marketplace royalties paid by users, net of gacha pack buybacks (LP fees excluded).",
  HoldersRevenue: "CARDS bought back with gacha revenue (since April 2026) and the CARDS side of the treasury's claimed LP fees, which the team burns.",
  ProtocolRevenue: "User fees plus the USDC side of the claimed LP fees, minus the cost of the cards users keep, the pack fees paid out to partner storefronts and the gacha revenue spent on CARDS buybacks. The CARDS side of LP fees goes to holders, not to the protocol."
}

const gachaBreakdown = {
  "Gacha Pack Sales": "Gacha pack sales settled onchain: all non-team USDC inflows to the Solana gacha sink wallets across every price tier, and non-team pack payments to the Base (USDC), Robinhood Chain (USDG) and Arbitrum (USDC) gacha contracts.",
  "Gacha Fiat Pack Sales": "Gacha pack sales settled via the CC fiat/credit-card rail: all non-team inflows to the fiat-rail wallet, which arrive bundled across packs.",
  "Royalty Fees": "Royalty fees from marketplace transactions.",
  "Pack Buyback Spends": "Expenditures on gacha pack buybacks: USDC paid out by the Solana gacha sinks (partner fee payouts excluded) and card sell-back payouts of the Base, Robinhood Chain and Arbitrum gacha contracts.",
  "LP Fees": "USDC and CARDS LP fees claimed by the treasury from the CARDS/USDC pool (fee-only claims, liquidity withdrawals excluded).",
}

const { "LP Fees": _lpFees, ...userFeesBreakdown } = gachaBreakdown;

const netOfCardCost = {
  ...gachaBreakdown,
  "Gacha Pack Sales": `${gachaBreakdown["Gacha Pack Sales"]} Net of the cost of the cards users keep (85% of insured value) and the pack fees paid out to partner storefronts.`,
}

const breakdownMethodology = {
  Fees: gachaBreakdown,
  Revenue: netOfCardCost,
  SupplySideRevenue: {
    "Cost Of Cards Kept By Users": "Cards pulled on Solana and not sold back within the 72h instant-buyback window, at 85% of their insured value (CC's approximate procurement cost), counted when the window closes.",
    "Gacha Pack Sales To Partners": "Per-pack fees earned by partner storefronts that run CC machines (capped at 10% of the pack price), paid in USDC from the gacha sink with a 'Partner payout' memo, counted on the payout day.",
  },
  UserFees: userFeesBreakdown,
  ProtocolRevenue: {
    ...netOfCardCost,
    "LP Fees": "USDC side of the claimed LP fees.",
    "Token Buyback": "CARDS bought back with gacha revenue, moved from protocol revenue to holders.",
  },
  HoldersRevenue: {
    "Token Buyback": "CARDS bought back with gacha revenue, counted at purchase.",
    "LP Fees": "CARDS side of the claimed LP fees, burned by the team, counted at claim.",
  },
}

const adapter: SimpleAdapter = {
  note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology,
  breakdownMethodology,
  unknownBreakdownMethodology: {
    SupplySideRevenue: {
      "Grading, Vaulting & EVM Card Costs": "Grading, shipping and vaulting costs are paid offchain and not disclosed. The cost of cards kept from the Base, Robinhood Chain and Arbitrum storefronts is not tracked yet.",
      "Partner Shares Paid From Treasury": "Revenue shares settled outside the gacha sink (e.g. Jupiter Gacha's monthly share, paid from CC's bank wallets) are not tracked yet.",
    },
  },
  allowNegativeValue: true, // fees from marketplace transactions can be lower than gacha buyback expenses
}

export default adapter;
