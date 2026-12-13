import ADDRESSES from "../../helpers/coreAssets.json";
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";

// FeeSplitter and its deploy block, from the iDos registry: https://api.idosgames.com/api/StaticData/EvmChainConfigs/4
const feeSplitters: Record<string, { address: string; fromBlock: number }> = {
  [CHAIN.BASE]: { address: "0xa3b47b60094c9c41d46cf92b8339ba889a55a4c0", fromBlock: 66803625 },
  [CHAIN.ROBINHOOD]: { address: "0x1900a8fba734aeecf57b3e221f26fba19f4b88de", fromBlock: 132430393 },
};

const DBC_PROGRAM = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
const DAMM_V2_PROGRAM = "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG";
// fee_claimer of every iDos DBC config (the registry's SolanaConfig/1-4 configs, e.g. EwDKFvKJUJ7WFA7RdkYyuDEmtoumsq5mYS547L26psEZ)
const FEE_CLAIMER = "5mtbcAmCtBEW5E2DPo9AGRCTdS4nNuwGZQS84qJaAYXK";

const FEE_TAKEN = "event FeeTaken(bytes32 indexed poolId, address indexed token, address currency, uint256 amount)";
const REGISTERED =
  "event Registered(address indexed token, address indexed creator, address quote, address hook, uint32 creatorNum, uint32 creatorDen, uint16 holdersBps, uint16 rewardBps)";

const LABEL = {
  SWAP_FEES: "Token Swap Fees",
  CURVE_FEES: "Bonding Curve Fees",
  METEORA_FEES: "Meteora Protocol Fees",
  POSITION_FEES: "Graduated Pool Position Fees",
  TO_PLATFORM: "Trading Fees To Platform",
  POSITION_TO_PLATFORM: "Graduated Pool Fees To Platform",
  TO_CREATORS: "Trading Fees To Creators",
  POSITION_TO_CREATORS: "Graduated Pool Fees To Creators",
  TO_STAKERS: "Trading Fees To Token Stakers",
  TO_GAME_POOLS: "Trading Fees To Game Reward Pools",
  TO_METEORA: "Trading Fees To Meteora",
};

async function fetchEvm(options: FetchOptions) {
  const { address, fromBlock } = feeSplitters[options.chain];
  // every launch registers its token, hook and fee shares with the FeeSplitter; the shares never change after that
  const launches = await options.getLogs({ target: address, eventAbi: REGISTERED, fromBlock, cacheInCloud: true });
  const launchOf = Object.fromEntries(launches.map((l) => [l.token.toLowerCase(), l]));
  const hooks = [...new Set(launches.map((l) => l.hook))];
  const feeLogs = hooks.length ? await options.getLogs({ targets: hooks, eventAbi: FEE_TAKEN }) : [];

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // FeeSplitter._split: holdersBps and rewardBps are shares of the creator part
  for (const { token, currency, amount } of feeLogs) {
    const { creatorNum, creatorDen, holdersBps, rewardBps } = launchOf[token.toLowerCase()];
    const asset = currency === ADDRESSES.null ? ADDRESSES[options.chain].WETH : currency;
    const fee = BigInt(amount);
    const creatorPart = (fee * BigInt(creatorNum)) / BigInt(creatorDen);
    const toStakers = (creatorPart * BigInt(holdersBps)) / 10_000n;
    const toGamePool = (creatorPart * BigInt(rewardBps)) / 10_000n;
    dailyFees.add(asset, fee, LABEL.SWAP_FEES);
    dailyRevenue.add(asset, fee - creatorPart, LABEL.TO_PLATFORM);
    dailySupplySideRevenue.add(asset, creatorPart - toStakers - toGamePool, LABEL.TO_CREATORS);
    dailySupplySideRevenue.add(asset, toStakers, LABEL.TO_STAKERS);
    dailySupplySideRevenue.add(asset, toGamePool, LABEL.TO_GAME_POOLS);
  }

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
}

async function fetchSolana(options: FetchOptions) {
  assertDuneSolanaIndexed(options);
  const { startTimestamp: start, endTimestamp: end } = options;
  const window = (column: string) => {
    const dateColumn = column.replace(/_block_time$/, "_block_date");
    return `${dateColumn} >= CAST(from_unixtime(${start}) AS DATE) AND ${dateColumn} <= CAST(from_unixtime(${end}) AS DATE)
      AND ${column} >= from_unixtime(${start}) AND ${column} < from_unixtime(${end})`;
  };
  const rows = await queryDuneSql(options, `
    WITH
      -- configs are created by either instruction version; the decoders nest config_parameters differently
      cfg_events AS (
        SELECT config, quote_mint, config_parameters
        FROM meteora_solana.dynamic_bonding_curve_evt_evtcreateconfigv2
        WHERE evt_executing_account = '${DBC_PROGRAM}' AND fee_claimer = '${FEE_CLAIMER}'
        UNION ALL
        SELECT account_config, account_quote_mint, config_parameters
        FROM meteora_solana.dynamic_bonding_curve_call_create_config
        WHERE call_executing_account = '${DBC_PROGRAM}' AND account_fee_claimer = '${FEE_CLAIMER}'
      ),
      cfg AS (
        SELECT config, MAX(quote_mint) AS quote_mint,
          MAX(CAST(COALESCE(JSON_EXTRACT_SCALAR(config_parameters, '$.ConfigParameters.collect_fee_mode'), JSON_EXTRACT_SCALAR(config_parameters, '$.collect_fee_mode')) AS INT)) AS collect_fee_mode,
          MAX(CAST(COALESCE(JSON_EXTRACT_SCALAR(config_parameters, '$.ConfigParameters.creator_trading_fee_percentage'), JSON_EXTRACT_SCALAR(config_parameters, '$.creator_trading_fee_percentage')) AS INT)) AS creator_fee_pct
        FROM cfg_events
        GROUP BY 1
      ),
      -- EvtSwap2 holds every DBC trade exactly once; fees charged in the launched token (collect_fee_mode 1 on buys) are left out
      curve AS (
        SELECT c.quote_mint, c.creator_fee_pct,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.trading_fee') AS DECIMAL(38,0)) AS trading_fee,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.protocol_fee') AS DECIMAL(38,0)) AS protocol_fee,
          CAST(JSON_EXTRACT_SCALAR(s.swap_result, '$.SwapResult2.referral_fee') AS DECIMAL(38,0)) AS referral_fee
        FROM meteora_solana.dynamic_bonding_curve_evt_evtswap2 s
        JOIN cfg c ON c.config = s.config
        WHERE s.evt_executing_account = '${DBC_PROGRAM}' AND ${window("s.evt_block_time")}
          AND NOT (c.collect_fee_mode = 1 AND s.trade_direction = 1)
      ),
      -- token B of a DAMM v2 pool migrated from DBC is the quote mint
      graduated AS (
        SELECT DISTINCT m.account_pool AS pool, c.quote_mint, p.creator
        FROM meteora_solana.dynamic_bonding_curve_call_migration_damm_v2 m
        JOIN cfg c ON c.config = m.account_config
        JOIN meteora_solana.dynamic_bonding_curve_evt_evtinitializepool p ON p.pool = m.account_virtual_pool AND p.config = m.account_config
      ),
      positions AS (
        SELECT g.quote_mint, e.owner = '${FEE_CLAIMER}' AS to_platform, CAST(e.fee_b_claimed AS DECIMAL(38,0)) AS fee
        FROM meteora_solana.cp_amm_evt_evtclaimpositionfee e
        JOIN graduated g ON g.pool = e.pool
        WHERE e.evt_executing_account = '${DAMM_V2_PROGRAM}' AND e.owner IN ('${FEE_CLAIMER}', g.creator)
          AND ${window("e.evt_block_time")}
      )
    SELECT quote_mint, SUM(trading_fee) AS trading_fee, SUM(creator_fee) AS creator_fee, SUM(meteora_fee) AS meteora_fee,
      SUM(position_platform) AS position_platform, SUM(position_creator) AS position_creator
    FROM (
      SELECT quote_mint, trading_fee, FLOOR(trading_fee * creator_fee_pct / 100) AS creator_fee, protocol_fee + referral_fee AS meteora_fee,
        0 AS position_platform, 0 AS position_creator
      FROM curve
      UNION ALL
      SELECT quote_mint, 0, 0, 0, IF(to_platform, fee, 0), IF(to_platform, 0, fee)
      FROM positions
    )
    GROUP BY 1
  `);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  for (const row of rows) {
    const [trading, creator, meteora, positionPlatform, positionCreator] = [row.trading_fee, row.creator_fee, row.meteora_fee, row.position_platform, row.position_creator].map((v) => Math.floor(Number(v ?? 0)));
    dailyFees.add(row.quote_mint, trading, LABEL.CURVE_FEES);
    dailyFees.add(row.quote_mint, meteora, LABEL.METEORA_FEES);
    dailyFees.add(row.quote_mint, positionPlatform + positionCreator, LABEL.POSITION_FEES);
    dailyRevenue.add(row.quote_mint, trading - creator, LABEL.TO_PLATFORM);
    dailyRevenue.add(row.quote_mint, positionPlatform, LABEL.POSITION_TO_PLATFORM);
    dailySupplySideRevenue.add(row.quote_mint, creator, LABEL.TO_CREATORS);
    dailySupplySideRevenue.add(row.quote_mint, meteora, LABEL.TO_METEORA);
    dailySupplySideRevenue.add(row.quote_mint, positionCreator, LABEL.POSITION_TO_CREATORS);
  }
  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
}

const methodology = {
  Fees: "Fees traders pay on tokens launched on iDos Games. EVM: the hook fee on every swap in a launched token's Uniswap v4 pool, 1% plus the creator tax chosen at launch (0-10%), taken in the pool's quote currency. Solana: the Meteora DBC bonding-curve fee, including Meteora's protocol and referral fees, plus the fees of the platform's and creators' locked DAMM v2 positions in graduated pools, when claimed. Tokens launched through pump.fun are not counted.",
  UserFees: "Swap fees traders pay on launched tokens: the EVM hook fee (1% plus the creator tax), the Solana DBC bonding-curve fee, and the graduated-pool LP fees the platform and creators claim.",
  Revenue: "iDos Games' share: on EVM the hook fee minus the creator share fixed per token at launch (the platform keeps 0.7% of volume plus 30% of the creator tax), on Solana the DBC trading fee minus the config's creator share (25-50%), plus the platform's DAMM v2 position fees.",
  ProtocolRevenue: "iDos Games' share of EVM hook fees and Solana DBC trading fees after creator shares, plus its DAMM v2 position fees; all of it goes to the platform.",
  SupplySideRevenue: "Token creators' share of swap fees (on EVM 0.3% of volume plus 70% of the creator tax, part of which the creator may route to the token's stakers and the game's reward pool; on Solana 25-50% of the DBC trading fee), creators' DAMM v2 position fees, and Meteora's protocol and referral fees on DBC swaps.",
};

const breakdownMethodology = {
  Fees: {
    [LABEL.SWAP_FEES]: "The hook fee on every swap in a launched token's Uniswap v4 pool on Base and Robinhood Chain: 1% plus the creator tax chosen at launch, taken in the pool's quote currency.",
    [LABEL.CURVE_FEES]: "The Meteora DBC trading fee on bonding-curve swaps of tokens launched under iDos Games' Solana configs, excluding Meteora's protocol and referral fees.",
    [LABEL.METEORA_FEES]: "Meteora's protocol fee and the referral fee on those DBC swaps.",
    [LABEL.POSITION_FEES]: "Quote-token fees of the platform's and the creator's permanently locked DAMM v2 positions in graduated Solana pools, when claimed.",
  },
  Revenue: {
    [LABEL.TO_PLATFORM]: "The platform's share of swap fees: on EVM the fee minus the creator share fixed at launch, on Solana the DBC trading fee minus the config's creator share.",
    [LABEL.POSITION_TO_PLATFORM]: "Fees of the platform's locked DAMM v2 positions in graduated Solana pools.",
  },
  ProtocolRevenue: {
    [LABEL.TO_PLATFORM]: "The platform's share of swap fees: on EVM the fee minus the creator share fixed at launch, on Solana the DBC trading fee minus the config's creator share.",
    [LABEL.POSITION_TO_PLATFORM]: "Fees of the platform's locked DAMM v2 positions in graduated Solana pools.",
  },
  SupplySideRevenue: {
    [LABEL.TO_CREATORS]: "The token creator's share of swap fees, after the parts routed to stakers and the game's reward pool.",
    [LABEL.TO_STAKERS]: "The part of the creator's share the creator gave to the token's stakers at launch (EVM HolderStaking).",
    [LABEL.TO_GAME_POOLS]: "The part of the creator's share the creator gave to the game's player reward pool at launch (EVM RewardPool).",
    [LABEL.POSITION_TO_CREATORS]: "Fees of the creator's locked DAMM v2 positions in graduated Solana pools.",
    [LABEL.TO_METEORA]: "Meteora's protocol fee and the referral fee on Solana DBC swaps.",
  },
};

const adapter: SimpleAdapter = {
  version: 1, // the Solana leg is a Dune query, which must run daily
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  adapter: {
    [CHAIN.SOLANA]: { fetch: fetchSolana, start: "2025-08-15" },
    [CHAIN.BASE]: { fetch: fetchEvm, start: "2026-12-06" },
    [CHAIN.ROBINHOOD]: { fetch: fetchEvm, start: "2026-12-07" },
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
