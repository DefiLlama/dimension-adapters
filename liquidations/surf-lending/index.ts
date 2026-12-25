import * as sdk from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { orderedReads } from "../../fees/surf-lending/history";
import livePools from "../../fees/surf-lending/pools.json";
import { decodePlutusData } from "../../helpers/cardano";
import { CHAIN } from "../../helpers/chains";
import retiredPools from "./retired.json";

const cardano = sdk.chains.cardano;

type Pool = { vault: string; auth: string; unit: string; from: number; to?: number };
type Tx = Awaited<ReturnType<typeof cardano.getTxUtxos>>;

// `auth` is the token locked with every open loan, `unit` the loan asset, `from` / `to` block heights.
// Retired pools closed in the August 2026 migration; each vault holds loan datums naming its pool id.
const pools: Pool[] = [...livePools, ...retiredPools];
const poolByVault = new Map(pools.map(pool => [pool.vault, pool]));

const ADA = "lovelace";
const POLICY_ID_LENGTH = 56;
const ORACLE_SUFFIX = Buffer.from("_ORACLE").toString("hex");

const datumFields = (datum: string | null) => (decodePlutusData(datum!) as { fields: any[] }).fields;

async function getVaultTransactions({ startTimestamp, endTimestamp }: FetchOptions) {
  const from = (await cardano.getBlockAtTimestamp({ timestamp: startTimestamp })).number;
  const to = (await cardano.getBlockAtTimestamp({ timestamp: endTimestamp })).number;
  const activePools = pools.filter(pool => pool.from <= to && (!pool.to || pool.to >= from));

  const transactions = await orderedReads(activePools, ({ vault }) =>
    cardano.getAddressTransactions({ address: vault, from, to }).catch(error => {
      if (String(error).includes("failed [404]")) return []; // Blockfrost returns 404 for a vault that never held a loan
      throw error;
    }));
  const inWindow = transactions.flat().filter(tx => tx.block_time >= startTimestamp && tx.block_time < endTimestamp);
  return [...new Set(inWindow.map(tx => tx.tx_hash))];
}

function getClosedLoans(tx: Tx) {
  return tx.inputs.filter(input => !input.reference && !input.collateral &&
    input.amount.some(asset => asset.unit === poolByVault.get(input.address)?.auth));
}

// A seized loan moves to a processor wallet under a "Surf - Liquidate" (formerly "Flow - Liquidate") message.
async function isLiquidation(tx: Tx, loans: Tx["inputs"]) {
  const authTokens = loans.map(loan => poolByVault.get(loan.address)!.auth);
  const movedToWallet = tx.outputs.some(output => /^addr1[qv]/.test(output.address) &&
    output.amount.some(asset => authTokens.includes(asset.unit)));
  if (!movedToWallet) return false;
  const metadata = await cardano.getTxMetadata({ txHash: tx.hash });
  return metadata.some(({ label, json_metadata }) =>
    label === "674" && /"(Flow|Surf) - Liquidate - /.test(JSON.stringify(json_metadata)));
}

// Surf's "<TOKEN>_ORACLE" NFT datum holds [price, scale, time] in the loan asset. Liquidations reference it since November 2025.
function getOraclePrice(tx: Tx, collateral: string) {
  const oracleName = collateral.slice(POLICY_ID_LENGTH) + ORACLE_SUFFIX;
  const oracle = tx.inputs.find(input => input.reference &&
    input.amount.some(asset => asset.unit.slice(POLICY_ID_LENGTH) === oracleName));
  if (!oracle) return;
  const [price, scale] = datumFields(oracle.inline_datum);
  return { price, scale };
}

const fetch = async (options: FetchOptions) => {
  const dailyCollateralLiquidated = options.createBalances();

  await orderedReads(await getVaultTransactions(options), async txHash => {
    const tx = await cardano.getTxUtxos({ txHash });
    const loans = getClosedLoans(tx);
    if (!loans.length || !(await isLiquidation(tx, loans))) return;

    for (const loan of loans) {
      const [, , , , quantity, asset] = datumFields(loan.inline_datum);
      const collateral = asset.fields.join("") || ADA;
      // Many collateral tokens have no market price, so ADA loans use Surf's own ADA quote when there is one.
      const oracle = poolByVault.get(loan.address)!.unit === ADA && getOraclePrice(tx, collateral);
      if (oracle) dailyCollateralLiquidated.add(ADA, quantity * oracle.price / oracle.scale);
      else dailyCollateralLiquidated.add(collateral, quantity);
    }
  });

  return { dailyCollateralLiquidated };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.CARDANO],
  start: "2025-07-15",
  methodology: {
    CollateralLiquidated: "Value of the collateral taken from borrowers when Surf Lending force-closes their loan, counted on the day the loan is seized. Collateral behind ADA loans is valued at the ADA price Surf used for the liquidation, or at market price before November 2025. Excludes loans borrowers repaid themselves, including repayments made by selling their collateral.",
  },
};

export default adapter;
