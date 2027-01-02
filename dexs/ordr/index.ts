import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { assertDuneSolanaIndexed } from "../../helpers/duneSolanaDex";

// ordr program, see https://docs.ordr.trade
const PROGRAM_ID = "ordrP2Uu1aSDkUYY3gkukTcVRWSth7YaK5nXsdzRNm4";
// first data byte of match_taker_order, the only swap instruction
const MATCH_TAKER_ORDER = "0x07";

const fetch = async (options: FetchOptions) => {
  assertDuneSolanaIndexed(options);

  // match_taker_order data: byte 19 (1-based) is market_count, the number of markets passed in
  // match_taker_order accounts: 7 fixed, then 5 per market (market, order book, vault, vault base account, vault quote account)
  // each market that fills makes two token transfers, taker to vault then vault to taker, so a swap has at most 2 * market_count
  const query = `
    with ordr_instructions as (
      select
        tx_id
        , outer_instruction_index
        , coalesce(inner_instruction_index, 0) as swap_index
        , lead(coalesce(inner_instruction_index, 0)) over (
          partition by tx_id, outer_instruction_index
          order by coalesce(inner_instruction_index, 0)
        ) as next_index
        , data
        , account_arguments
      from solana.instruction_calls
      where executing_account = '${PROGRAM_ID}'
        and tx_success = true
        and TIME_RANGE
    ),
    swaps as (
      select
        tx_id
        , outer_instruction_index
        , swap_index
        , next_index
        , bytearray_to_bigint(bytearray_substring(data, 19, 1)) as market_count
        , slice(account_arguments, 8, cardinality(account_arguments)) as market_accounts
      from ordr_instructions
      where bytearray_substring(data, 1, 1) = ${MATCH_TAKER_ORDER}
    ),
    fills as (
      select
        coalesce(
          sum(t.amount_usd) filter (where contains(s.market_accounts, t.to_token_account))
          , sum(t.amount_usd) filter (where contains(s.market_accounts, t.from_token_account))
        ) as volume_usd
      from tokens_solana.transfers t
        inner join swaps s on t.tx_id = s.tx_id
        and t.outer_instruction_index = s.outer_instruction_index
        and t.inner_instruction_index > s.swap_index
        and t.inner_instruction_index <= s.swap_index + 2 * s.market_count
        and (s.next_index is null or t.inner_instruction_index < s.next_index)
      where TIME_RANGE
      group by s.tx_id, s.outer_instruction_index, s.swap_index
    )
    select coalesce(sum(volume_usd), 0) as daily_volume
    from fills
  `;
  const data = await queryDuneSql(options, query);
  const dailyVolume = data[0]?.daily_volume;
  if (typeof dailyVolume !== "number") throw new Error("ordr: no volume returned by Dune");

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-11-21",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    Volume:
      "Value of the tokens takers pay into ordr market vaults in each swap, whether sent directly or through a router. When the token paid has no price, the token received is used.",
  },
};

export default adapter;
