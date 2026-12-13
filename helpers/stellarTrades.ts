import * as sdk from "@defillama/sdk";
import { Balances } from "@defillama/sdk";
import { FetchOptions } from "../adapters/types";
import coreAssets from "./coreAssets.json";
import { queryDuneSql } from "./dune";

// trade_type in stellar.history_trades, set by the Stellar ledger: 1 = an offer on the order book, 2 = a protocol
// liquidity pool. Soroban AMMs (Soroswap, Aquarius, Sushi...) are contracts and have no rows here.
export enum StellarTradeType {
  ORDER_BOOK = 1,
  LIQUIDITY_POOL = 2,
}

// Only these assets price a fill. Anyone can issue an asset called USDC or BTC, so each is matched by code and issuer
// (the issuer is listed in the stellar.toml of its own domain). A fill with none of them on either side is left out:
// its price would come from whoever traded it. Order = which side prices the fill when both are listed.
const PRICED_ASSETS: [code: string, issuer: string][] = [
  ["USDC", "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"], // Circle, circle.com
  ["XLM", "native"],
  ["EURC", "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2"], // Circle, circle.com
  ["PYUSD", "GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5"], // Paxos, paxos.com
  ["yUSDC", "GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF"], // Ultra Capital, ultracapital.xyz
  ["yXLM", "GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55"], // Ultra Capital, ultracapital.xyz
  ["BTC", "GDPJALI4AZKUU2W426U5WKMAT6CN3AJRPIIRYR2YM54TL2GDWO5O2MZM"], // Ultra Capital, ultracapital.xyz
  ["AQUA", "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA"], // Aquarius, aqua.network
  ["XRP", "GBXRPL45NPHCVMFFAYZVUVFFVKSIZ362ZXFP7I2ETNQ3QKZMFLPRDTD5"], // Fchain, fchain.io
  ["SHX", "GDSTRSHXHGJ7ZIVRBXEYE5Q74XUVCUSEKEBR7UCHEUUEK72N7I7KJ6JH"], // Stronghold, stronghold.co
];

const contractId = ([code, issuer]: [string, string]) =>
  issuer === "native" ? (coreAssets as any).stellar.XLM : sdk.chains.stellar.getSacContractId({ asset: `${code}:${issuer}` });

/**
 * One side of every fill of the given kind in the day, as balances of the priced assets above.
 *
 * A fill of an offer made by the issuer of one of the two assets is issuance or redemption, not trading, and is left
 * out. Circle's issuing account, for example, converts USDCAllow to USDC one to one through an offer, which would
 * otherwise swamp the real volume.
 */
export async function getStellarTrades(options: FetchOptions, tradeType: StellarTradeType): Promise<{ volume: Balances; fees: Balances }> {
  const isAsset = (side: string, [code, issuer]: [string, string]) =>
    issuer === "native" ? `${side}_asset_type = 'native'` : `${side}_asset_code = '${code}' AND ${side}_asset_issuer = '${issuer}'`;
  // first listed asset wins; within an asset the sold side is taken, the two sides are the same fill
  const pick = (value: (side: string) => string) =>
    PRICED_ASSETS.flatMap((asset) => ["selling", "buying"].map((side) => `WHEN ${isAsset(side, asset)} THEN ${value(side)}`)).join("\n          ");

  const rows: { asset: string; amount: string | null; fee_amount: string | null }[] = await queryDuneSql(options, `
    WITH fills AS (
      SELECT
        CASE
          ${pick((side) => `'${side}'`)}
        END AS side,
        CASE
          ${PRICED_ASSETS.flatMap((asset, i) => ["selling", "buying"].map((side) => `WHEN ${isAsset(side, asset)} THEN ${i}`)).join("\n          ")}
        END AS asset_index,
        selling_amount, buying_amount, liquidity_pool_fee
      FROM stellar.history_trades
      WHERE closed_at_date = DATE '${options.dateString}'
        AND trade_type = ${tradeType}
        AND NOT COALESCE(trade_type = 1 AND (selling_account_address = selling_asset_issuer OR selling_account_address = buying_asset_issuer), false)
    ),
    priced AS (
      SELECT asset_index, IF(side = 'selling', selling_amount, buying_amount) AS amount, COALESCE(liquidity_pool_fee, 0) AS pool_fee_bps
      FROM fills
      WHERE side IS NOT NULL
    )
    SELECT
      CAST(asset_index AS VARCHAR) AS asset,
      CAST(CAST(SUM(amount) * 1e7 AS DECIMAL(38,0)) AS VARCHAR) AS amount,
      CAST(CAST(SUM(amount * pool_fee_bps / 1e4) * 1e7 AS DECIMAL(38,0)) AS VARCHAR) AS fee_amount
    FROM priced
    GROUP BY 1
  `);
  // the ledger has trades every day, so no rows means the Dune table is behind
  if (!rows.length) throw new Error(`stellar trades: no fills of type ${tradeType} on Dune for ${options.dateString}`);

  const volume = options.createBalances();
  const fees = options.createBalances();
  rows.forEach(({ asset, amount, fee_amount }) => {
    const token = contractId(PRICED_ASSETS[Number(asset)]);
    if (!amount || !fee_amount) throw new Error(`stellar trades: incomplete row for ${asset}`);
    volume.add(token, amount);
    fees.add(token, fee_amount);
  });
  return { volume, fees };
}
