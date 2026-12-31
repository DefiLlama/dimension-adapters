import ADDRESSES from '../../helpers/coreAssets.json'
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryAllium } from "../../helpers/allium";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { SOLANA_FLAT_TRANSFER_LAMPORTS } from "../../helpers/solana";

// PepeBoost Solana fee wallets. G9PhF9C9 = "Pepe Boost Fees" on Solscan; CeGo4wh5 takes the fee from 2026-03-04 (its USDC account
// was created by the reward relayer). From 2024-03 to 2026-02 each trade's fee went to one wallet of a rotating set, replaced every
// few months; each set shares G9's traders and has wallets that funded the reward relayer.
export const FEE_WALLETS = [
  'G9PhF9C9H83mAjjkdJz4MDqkufiTPMJkx7TnKE1kFyCp', 'CeGo4wh5yi7BWcbLvV77esRkk1f9vdKbFEHycKFb78aE',
  // 2024-03
  'PbQjeh2HCQ4EXm1a5vScZ8dd35vR8FdhsgbxfebZM1c', 'BSoegzmo1U3D9YJSUjnQpmfTPQJi4RFkhYu84dX461Nj', 'F6ns1iBn1xePk1rXJD9tEsFnRopxKmdAkGCbogVDB9uc',
  '8MygFrHikTNF1oVu9inJZPpi3wP5n6mQn2bRJSpJvo4p',
  // 2024-04 to 2024-07 (the reward relayer itself took fees too)
  '9yW2Lukkvcyj8WgQjsxrmsCV7d19zWXWDuCKVQ7zk3tg', '7iJdf8qhEKwDoCnZShfRHij53Wyov4uqqW7TyoGSbfSN', '2f8gAJNKSnExjh4wVgdxKE6svjEsnb8bBmELVrXXJ65L',
  '3EeZs2WdcBU1PzK2RWd6xNCz3UknabChSEMiBpzrgh7q', 'DSHZGpByv7sBDvNnu4wZuwagdMCK3usCCZWX6xio3VVR', '6pfkQWNZUWEkLe72euTPvwsZxqpV6EUnJnBjS5YUN82C',
  'DwsHJk6XHPPAvVxNbrLqoY5obyn5XTUNwSviZoLoRQTt', 'GQQXJGLjwUVr7cEqGNrZdmoy4PDVgiGRb5SNs4ZUhf89', '2ueykkCaYkrcYKZ2PFUqQ2zaUB8YxNX3fBhqoRbKQqEh',
  '61NSRVVbruz4wrHrW5p3uMXTknpmJ1XqpcDT876YQVHz', 'CybSM1VzLKrEiioB8HpP9SExXJQ5w32mRZUj99DXwd5X', 'Cy6em2qCP2baKcfi5RHKT8rfBaYnP7qzdB9g9qUmYrwN',
  'CGd6WTg5XhCfgXeEcNiDBeKgGueBsKnkqtv2h5uVXiUm', '8o4BBZ6PPCLZvVhyK9ReMiDCMuhMjzE1kd8BHZaknywv', 'BXhkDUR2MCA6wPrnmUN1q2PHLqf973E5L3aqXzouojQE',
  // 2024-08 to 2024-11
  'DueK3Rwhoqpstk9ppjm8S1QUHoJ1tiqxc5qNKKbu6xDy', 'CFePFzPLXXthy9sPqf9RUWKF37zmFMd3HwiD7sPv5fpB', '9xCe8u5iTXDAWdnZ4AEaCqUjGKYBpXAvQQjytQT7EsaM',
  'HhHfP4AWbBaNR426gryjKVVoyrSChbWT9x2wTc6efnEL', 'HHp7pbkAqxPmMXpakDaT8xoLeKzz3NGkeBGpvg6GrdWd', 'CM1PozJ5PBpLyCUB6EwqHcc2YULr86ifXdieHzjcmtU5',
  'A35eB9ppMEFSQcGwiKyufkMdjzYRFseH55wohARVEnaJ', 'DaJTUhsHbhJ3Kv1PigJPSA2RLgHLQQanaJSmBDUZBuo1', '7n1s3iCtMVHjtPnbVj53LaYZVAaEnUWyRLyDU2bV2uvn',
  'J7XJJc5BJiz2yWgY8Zzr1HhQikH8n8QgrrY3wd8ikbZk', '55HnPvtQcwKa6jsN7gHYg5Uz7KXuoVs6N8LxHpGsxrxa', 'FHdNSDVejCBaNLg6B8BzEo8p2WkSHskZ29joSBRcJfaW',
  '5EU1qXt5Qyfx4CCT9FT3bCvDrP295h3Yck21ENyA5iXK', 'GzNvyWKYvXDxhk98WDUjL53GFP9EGzkLapcU7LLUBHrt',
  // 2024-12 to 2025-02
  '5Z5VNoHtQwAnx3is2PJbUmMUjEFxcjZz9WQmTdccrBkX', '56RCd1X6js6M356kkgvKBF7rj4jCNphUSefSnFnBfGca', '6ggPoVSC7mi867dnqxMMS3TeiPwnR8J8nxxogYczc2Px',
  'EeUAhj52L1Pcp7KjJVEiF9zwbrbntXNHNvd7yidNJJWX', '9EVQtdWf2TBV4FhGLv1V2wQepq1j9jaKc4xCbdUE2NZA', '34rCZdYypP5wL9yEaifLDZqvC212SaymKaTKrDddJWda',
  '96RvVzgKwhi51a9y1sLAhkqp63m5duwmQGvJDikVcyBQ', 'vgGs2X1fz1BPL3XZmoFpaXqZbkGw6X7HqSUxzweyr6g', 'CkTyTJ8AYYjFoTNgcrGRcJmrACd2ZjCcsw54LaKC2UXY',
  '7V52VbHongAp2fLgjqybQy2eZEBR4FuCtG3YMEFGYPdH', 'GFa4juLxrzDgCP2nj6tLQZBT7jtL4Xqnm2jbQ4P1qLJx', '7CifH4CWTNLJzeZgP271pYHGDqMN6gmqqGC2ha9KZFZn',
  'uTT8Zm99N9Eovn3Lrz2vKpat2uNSAszoxHW4joPZ4st', 'DEUF3q6fynk3VCbPWeRPYHxTSgGWCjkkprJKcY2kU1bt', 'HXceSKYUFKD5PDGS8VYLXzzyJXVCfqys1RLKqvmb73uN',
  // 2025-03 to 2026-02
  '3GyfBtcgtuhnwTHviyoe5mhugAx7NNxzW2NFTbwp9Nmi', 'BtYvTw4vp517yJnsA4H3FG1fKezANhz95pxdCXa3BYSK', 'GhaCLDbcaB3qXphhQjXPxS9MNubkAs4bcqf4degHgrv4',
  'GF74UsMG7iYeGqKJyAsMiwcrfh8y58tH1W8MNBsRLLab', 'HviSb86wUarNoFryWegVMVG115TMbpeTVYLfjhRHQjnh', 'EnVppANi2qXbDdWKKXkBTXBx4h2bTAgJko2bYhmfPvKE',
  'Dd2CoUvcELVPr9X9Ev5iRkJp1vzDLYrZw7hzFakYhY2E', 'BzXdDUvNnitfoAEXefvUUc7ZjqXv7Yv3H5aNeGwYjZMS', 'CPvLKPPmb23MSUnzHZeB1dX47oQFdUwxo9yncAndFri4',
  'GV8unppAUobvPfjrR5kDHpcYG8T19KLLLkXAS3sWzgGn', 'EDN6SYHMg5qnUrD7ytq6MDY7Bjcqcb8XNknsgcCMuS2R', '9ujUdfWLsTY2bohj18p9u3neSQ537dY6LCZR7VzbgkWt',
  '79gUQP8xFnrvZxxnnKRKaVWgKNPtG7mKoThxxznKLxJ2', 'AhZEEmAMVoSyvEoSrL99izp2t5yqFaGkrbZab68aGC8i', 'C4MtffotdnDV47arXo9fQxY4Q2pUBmHgYiw6gfRkgffK',
];
const FEE_WALLET_LIST = FEE_WALLETS.map((w) => `'${w}'`).join(', ');
// Found via on-chain research; this is not an official team-provided address.
// Rewards are distributed daily at 00:00 UTC according to docs.
const REWARD_RELAYER = 'BXhkDUR2MCA6wPrnmUN1q2PHLqf973E5L3aqXzouojQE';

const fetch = async (options: FetchOptions) => {
  const timeRange = (alias: string, from: number, to: number) =>
    `${alias}block_timestamp >= TO_TIMESTAMP_NTZ(${from}) AND ${alias}block_timestamp < TO_TIMESTAMP_NTZ(${to})`;
  const window = (alias = '') => timeRange(alias, options.startTimestamp, options.endTimestamp);
  const afterWindow = timeRange('', options.endTimestamp, options.endTimestamp + 900);

  // Bot fees are SOL (or USDC on USDC-quoted trades) sent to a fee wallet in a transaction that swaps
  const [row] = await queryAllium(`
    WITH fee_txs AS (
      SELECT txn_id,
        SUM(IFF(transfer_type = 'sol_transfer', raw_amount, 0)) AS sol,
        SUM(IFF(mint = '${ADDRESSES.solana.USDC}', raw_amount, 0)) AS usdc
      FROM solana.assets.transfers
      WHERE ${window()}
        AND to_address IN (${FEE_WALLET_LIST})
        AND signer NOT IN (${FEE_WALLET_LIST})
        AND ((transfer_type = 'sol_transfer' AND raw_amount NOT IN (${SOLANA_FLAT_TRANSFER_LAMPORTS})) OR mint = '${ADDRESSES.solana.USDC}')
      GROUP BY 1
    ),
    bot_trades AS (
      SELECT DISTINCT t.txn_id
      FROM solana.dex.trades t
      JOIN fee_txs f ON f.txn_id = t.txn_id
      WHERE ${window('t.')}
        AND t.sender_address NOT IN (${FEE_WALLET_LIST})
    ),
    totals AS (
      SELECT COALESCE(SUM(f.sol), 0) AS fee_sol, COALESCE(SUM(f.usdc), 0) AS fee_usdc
      FROM fee_txs f
      JOIN bot_trades b ON b.txn_id = f.txn_id
    ),
    rewards AS (
      -- Rewards are paid at 00:00 UTC; count the relayer's outbound SOL within 15 minutes of it
      SELECT COALESCE(SUM(raw_amount), 0) AS rewards
      FROM solana.assets.transfers
      WHERE ${timeRange('', options.startOfDay - 900, options.startOfDay + 900)}
        AND from_address = '${REWARD_RELAYER}'
        AND transfer_type = 'sol_transfer'
        AND to_address NOT IN (${FEE_WALLET_LIST})
    )
    -- Allium loads both tables in block order, so rows just past the window end mean the window is complete
    SELECT t.fee_sol, t.fee_usdc, r.rewards,
      EXISTS (SELECT 1 FROM solana.dex.trades WHERE ${afterWindow})
      AND EXISTS (SELECT 1 FROM solana.assets.transfers WHERE ${afterWindow}) AS indexed
    FROM totals t, rewards r
  `);
  if (!row?.indexed) throw new Error(`pepeboost: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);

  const feeSol = Number(row.fee_sol);
  const feeUsdc = Number(row.fee_usdc);
  const rewards = Number(row.rewards);

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  dailyFees.add(ADDRESSES.solana.SOL, feeSol, METRIC.TRADING_FEES);
  dailyFees.add(ADDRESSES.solana.USDC, feeUsdc, METRIC.TRADING_FEES);
  dailyRevenue.add(ADDRESSES.solana.SOL, feeSol - rewards, 'Trading Fees To Protocol');
  dailyRevenue.add(ADDRESSES.solana.USDC, feeUsdc, 'Trading Fees To Protocol');
  dailySupplySideRevenue.add(ADDRESSES.solana.SOL, rewards, 'Referral/Cashback Payouts');

  return { dailyFees, dailyUserFees: dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue }
}

const methodology = {
  Fees: "Trading fees paid by users while using PepeBoost bot.",
  UserFees: "Trading fees paid by users while using PepeBoost bot.",
  Revenue: "Trading fees kept by PepeBoost protocol after referral/cashback payouts.",
  ProtocolRevenue: "Trading fees kept by PepeBoost protocol after referral/cashback payouts.",
  SupplySideRevenue: "Referral/cashback payouts distributed from the PepeBoost reward relayer.",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Trading fees paid by users while using PepeBoost bot.",
  },
  UserFees: {
    [METRIC.TRADING_FEES]: "Trading fees paid by users while using PepeBoost bot.",
  },
  Revenue: {
    'Trading Fees To Protocol': "Trading fees kept by PepeBoost protocol after referral/cashback payouts.",
  },
  ProtocolRevenue: {
    'Trading Fees To Protocol': "Trading fees kept by PepeBoost protocol after referral/cashback payouts.",
  },
  SupplySideRevenue: {
    'Referral/Cashback Payouts': "Referral/cashback payouts distributed from the PepeBoost reward relayer.",
  },
}

const adapter: SimpleAdapter = {
  // v1: one full-day Allium query per day. Allium's dex.trades loads ~1-2.5h behind the chain, so hourly runs would fail the indexing check
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  dependencies: [Dependencies.ALLIUM],
  start: '2024-01-06',
  isExpensiveAdapter: true,
  allowNegativeValue: true, // Referral/cashback payouts can exceed same-day trading fees.
  methodology,
  breakdownMethodology,
};

export default adapter;
