import ADDRESSES from '../../helpers/coreAssets.json';
import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types';
import { CHAIN } from '../../helpers/chains';
import { queryDuneSql } from '../../helpers/dune';
import { SOLANA_FLAT_TRANSFER_LAMPORTS } from '../../helpers/solana';

const TROJAN_BOT_FEE_WALLET = '9yMwSPk9mrXSN7yDHUuZurAh1sjbJsfpUqjZ7SvVtdco';

const TROJAN_TERMINAL_FEE_WALLETS = [
  '92Med3qeK7duC5iiYsHX38H2f2twJfRsSx93oNrza2VH',
  '2jwHNxavSoMZMEDbT1eV9PcPt5dDcayCqM6MkgaPpmWQ',
  '65gDv7pZQCZELsNpNYSFEBtNFpWZAbxmRFB6BGMqFkHH',
  'BWgb8wR1FEGiu1jCDSKuHKf752W27b4iN6SvoNCiK4qp',
  '8jgg7moFJkHyTtAv9M6RBSPMp2oXeXhuiUMKW8YbYCWn',
];

const ALL_FEE_WALLETS = [TROJAN_BOT_FEE_WALLET, ...TROJAN_TERMINAL_FEE_WALLETS];

// Trojan Terminal also collects per-trade fees in USDC and USD1 into SPL token accounts owned by the five Terminal wallets.
const TERMINAL_FEE_MINTS = [
  ADDRESSES.solana.USDC,
  'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB', // USD1
];

// Trojan's gasless relayer signs and pays gas for sponsored USDC swaps, so dex_solana.trades can assign some hops to it instead of the user.
const TROJAN_SPONSOR = 'FLrCUZUg3gCZMDRfVXTWH1aFRVEfwMqB2nV9tHTEx7tt';

const formatAddresses = (addresses: string[]) => addresses.map((a) => `'${a}'`).join(', ');

const fetch = async (options: FetchOptions) => {
  const now = Date.now()
  const tenHoursAgo = now - (10 * 60 * 60 * 1000)
  if ((options.toTimestamp * 1000) > tenHoursAgo) {
    throw new Error("End timestamp is less than 10 hours ago, skipping due to dune indexing delay")
  }

  const allFeeWalletsSql = formatAddresses(ALL_FEE_WALLETS);
  const terminalFeeWalletsSql = formatAddresses(TROJAN_TERMINAL_FEE_WALLETS);
  const terminalFeeMintsSql = formatAddresses(TERMINAL_FEE_MINTS);
  const dateRange = `block_date BETWEEN date(from_unixtime(${options.startTimestamp})) AND date(from_unixtime(${options.endTimestamp} - 1))`;

  const result = await queryDuneSql(options, `
    WITH feeWalletActivity AS (
      SELECT tx_id
      FROM solana.account_activity
      WHERE ${dateRange}
        AND TIME_RANGE
        AND tx_success
        AND address IN (${allFeeWalletsSql})
        AND balance_change > 0
        AND balance_change NOT IN (${SOLANA_FLAT_TRANSFER_LAMPORTS})
      UNION
      SELECT tx_id
      FROM tokens_solana.transfers
      WHERE ${dateRange}
        AND TIME_RANGE
        AND action = 'transfer'
        AND token_mint_address IN (${terminalFeeMintsSql})
        AND to_owner IN (${terminalFeeWalletsSql})
        AND from_owner NOT IN (${allFeeWalletsSql})
        AND amount > 0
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
      WHERE ${dateRange}
        AND TIME_RANGE
        AND t.trader_id NOT IN (${allFeeWalletsSql})
    ),
    swaps AS (
      SELECT
        CASE WHEN COUNT_IF(trader_id = '${TROJAN_SPONSOR}') > 0 THEN MAX(amount_usd) ELSE SUM(amount_usd) END AS amount_usd
      FROM botTrades
      WHERE row_num = 1
      GROUP BY tx_id
    )
    SELECT COALESCE(SUM(amount_usd), 0) AS total_volume
    FROM swaps
  `);

  return { dailyVolume: result[0].total_volume };
};

const adapter: SimpleAdapter = {
  version: 1,
  dependencies: [Dependencies.DUNE],
  fetch,
  chains: [CHAIN.SOLANA],
  start: '2024-01-04',
  isExpensiveAdapter: true,
  doublecounted: true,
  methodology: {
    Volume: 'Total USD trading volume of swaps routed through Trojan that pay a fee in SOL to Trojan fee wallets or in USDC/USD1 to Trojan Terminal fee wallets, counting each multi-hop or gasless sponsored swap once. Swaps made elsewhere that only send its fee wallets a tiny flat SOL amount are excluded.',
  },
};

export default adapter;
