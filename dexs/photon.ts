import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { queryDuneSql } from "../helpers/dune";
import { SOLANA_FLAT_TRANSFER_LAMPORTS } from "../helpers/solana";

// Photon routes every swap through underlying Solana DEXs, so its volume
// double-counts those DEXs -> doublecounted. The ~1% fee lands in this wallet
// (native SOL) or its SPL token accounts (wSOL, USDC, USDT, USD1); we use
// those credits to identify Photon-routed txs.
const PHOTON_FEE_WALLET = 'AVUCZyuT35YSuj4RH7fwiyPu82Djn2Hfg7y2ND2XcnZH';

const PHOTON_FEE_MINTS = [
    ADDRESSES.solana.SOL,
    ADDRESSES.solana.USDC,
    ADDRESSES.solana.USDT,
    'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB', // USD1
];
const FEE_MINT_LIST = PHOTON_FEE_MINTS.map((m) => `'${m}'`).join(', ');

const fetch = async (options: FetchOptions) => {
    const now = Date.now()
    const tenHoursAgo = now - (10 * 60 * 60 * 1000)
    if ((options.toTimestamp * 1000) > tenHoursAgo) {
        throw new Error("End timestamp is less than 10 hours ago, skipping fetch due to dune indexing delay")
    }

    const result = await queryDuneSql(options, `
    WITH feeWalletActivity AS (
      SELECT DISTINCT tx_id
      FROM solana.account_activity
      WHERE TIME_RANGE
        AND tx_success
        AND (
          (
            address = '${PHOTON_FEE_WALLET}'
            AND balance_change > 0
            AND balance_change NOT IN (${SOLANA_FLAT_TRANSFER_LAMPORTS})
          )
          OR (
            token_balance_owner = '${PHOTON_FEE_WALLET}'
            AND token_balance_change > 0
            AND token_mint_address IN (${FEE_MINT_LIST})
          )
        )
    ),
    botTrades AS (
      SELECT
        t.tx_id,
        t.trader_id,
        t.amount_usd,
        ROW_NUMBER() OVER (
          PARTITION BY t.tx_id, t.trader_id
          ORDER BY t.amount_usd DESC
        ) AS row_num
      FROM dex_solana.trades t
      JOIN feeWalletActivity a ON t.tx_id = a.tx_id
      WHERE TIME_RANGE
        AND t.trader_id != '${PHOTON_FEE_WALLET}'
    )
    SELECT COALESCE(SUM(amount_usd), 0) AS daily_volume
    FROM botTrades
    WHERE row_num = 1
  `);

    const dailyVolume = options.createBalances();
    dailyVolume.addUSDValue(result[0].daily_volume);
    return { dailyVolume };
};

const adapter: SimpleAdapter = {
    version: 1,
    fetch,
    chains: [CHAIN.SOLANA],
    start: "2024-01-08",
    dependencies: [Dependencies.DUNE],
    isExpensiveAdapter: true,
    doublecounted: true,
    methodology: {
        Volume: "Total USD value of spot swaps routed through Photon, taken as one swap per trader per transaction so multi-hop routes aren't counted more than once. Swaps made elsewhere that only send Photon's fee wallet a tiny flat SOL amount are excluded.",
    },
};

export default adapter;
