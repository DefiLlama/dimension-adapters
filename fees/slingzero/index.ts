import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { queryAllium } from "../../helpers/allium";
import ADDRESSES from "../../helpers/coreAssets.json";
import { getETHReceived, getSolanaReceived } from "../../helpers/token";

// Slingzero: no-code token creator and token tools. Users pay a flat service fee in the native
// currency, sent to the Slingzero treasury. Fee schedule: https://www.slingzero.com/pricing

const LABELS = {
  TOKEN_CREATION: "Token Creation Fees",
  MULTISENDER: "Multisender Fees",
  TOKEN_CREATION_TO_TREASURY: "Token Creation Fees To Treasury",
  MULTISENDER_TO_TREASURY: "Multisender Fees To Treasury",
  SERVICE_TO_TREASURY: "Service Fees To Treasury",
};

// Contract addresses below are the ones the slingzero.com create-token and multisender pages call.
// TaxableTokenFactory, same address on every EVM chain
const FACTORY = "0x711C0f1248173Fd2fd8Ce673e0B1a0CdB11F8575";
// Multisender on Ethereum, BNB Chain and Arbitrum
const MULTISENDER = "0x3E2b3a2c8B51AD5852825d5b9EEB3c6F0A13d512";
// Polygon has its own multisender deployment at a different address
const POLYGON_MULTISENDER = "0x23991edcDb96F1cD9507e438f98E056640A78589";

// Treasuries, provided by the Slingzero team
const EVM_TREASURY = "0x97b8879BF91CBADF3021CE9357a6d33B18593c5F";
const SOLANA_TREASURY = "3qD6LJTChoQPaGDkwS6jSfjv6Wt3b6TgXhVAEJkLGMpU";
const SUI_TREASURY = "0xd28e670f7ed749b99b98a7c26ca8093160c7972c112cd4f10fcf1b48a3a3be60";
// Team wallets and the wallets they funded, nothing they pay is counted as a fee
const EVM_TEAM_WALLETS = [
  "0x915854ac1e00400985dcea5234d90151e39929a4",
  "0x04BA552F4285D45F9fAC68dCF4975d83B35293ac", // deployer
  "0xcaa8a361cff4254fe4cbad30240bcd8531347d3d", // funded by 0x915854ac
];
const SOLANA_TEAM_WALLETS = [
  "8sZ9peMqBJvQVGoritjqZDpL3b5VuXpAi1mafZNVHPXF",
  "E7rpr3SZw5RnjXV8m2A9W425qPCHdb6Rokwn5CnLjiMk",
  "3m5Bzs2V4gp8v95UXP3JoCYFgRPYNjepvM9bxQbyzdWp", // funded by 8sZ9peMq
];
const SUI_TEAM_WALLET = "0x9e8aee3435204d39919dce3dae84054b918d4783cbf7ab519a387c945f563650";

// start: day of the first service fee paid on each chain by a wallet outside the team.
const chainConfig: Record<string, { treasury: string; multisender?: string; start: string }> = {
  [CHAIN.SOLANA]: { treasury: SOLANA_TREASURY, start: "2026-02-07" },
  [CHAIN.ETHEREUM]: { treasury: EVM_TREASURY, multisender: MULTISENDER, start: "2026-09-01" },
  [CHAIN.BSC]: { treasury: EVM_TREASURY, multisender: MULTISENDER, start: "2026-06-13" },
  [CHAIN.POLYGON]: { treasury: EVM_TREASURY, multisender: POLYGON_MULTISENDER, start: "2026-10-27" },
  [CHAIN.ARBITRUM]: { treasury: EVM_TREASURY, multisender: MULTISENDER, start: "2026-10-31" },
  [CHAIN.SUI]: { treasury: SUI_TREASURY, start: "2026-09-20" },
};

// Creation fees are paid inside the publish transaction, tool fees inside the tool's own transaction.
const getSuiReceived = async (options: FetchOptions, treasury: string) => {
  const window = `checkpoint_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
      AND checkpoint_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})`;
  const [row] = await queryAllium(`
    SELECT SUM(amount::DOUBLE) AS amount
    FROM sui.raw.balance_changes
    WHERE owner:AddressOwner::STRING = '${treasury}'
      AND coin_type = '${ADDRESSES.sui.SUI}'
      AND amount > 0
      AND ${window}
      AND transaction_block_digest NOT IN (
        SELECT transaction_block_digest
        FROM sui.raw.balance_changes
        WHERE owner:AddressOwner::STRING = '${SUI_TEAM_WALLET}'
          AND amount < 0
          AND transaction_block_digest IS NOT NULL
          AND ${window}
      )
  `);
  return row?.amount ?? 0;
};

const fetch = async (options: FetchOptions) => {
  const { treasury, multisender } = chainConfig[options.chain];
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();

  if (options.chain === CHAIN.SOLANA) {
    // Creation and tool fees are both plain SOL transfers to the treasury, so they share one label.
    const received = await getSolanaReceived({
      options,
      target: treasury,
      mints: [ADDRESSES.solana.SOL], // fees are only charged in SOL
      blacklists: [treasury, ...SOLANA_TEAM_WALLETS],
      blacklist_tx_senders: [treasury], // skip the treasury's own swaps
    });
    dailyFees.addBalances(received, METRIC.SERVICE_FEES);
    dailyRevenue.addBalances(received, LABELS.SERVICE_TO_TREASURY);
  } else if (options.chain === CHAIN.SUI) {
    const received = await getSuiReceived(options, treasury);
    dailyFees.add(ADDRESSES.sui.SUI, received, METRIC.SERVICE_FEES);
    dailyRevenue.add(ADDRESSES.sui.SUI, received, LABELS.SERVICE_TO_TREASURY);
  } else {
    // The factory and multisender forward their fee to the treasury, other tools pay it directly.
    const creation = await getETHReceived({ options, target: treasury, fromSenders: [FACTORY], notTxFromSenders: EVM_TEAM_WALLETS });
    const multisend = await getETHReceived({ options, target: treasury, fromSenders: [multisender!], notTxFromSenders: EVM_TEAM_WALLETS });
    const tools = await getETHReceived({ options, target: treasury, notFromSenders: [FACTORY, multisender!, ...EVM_TEAM_WALLETS] });
    dailyFees.addBalances(creation, LABELS.TOKEN_CREATION);
    dailyFees.addBalances(multisend, LABELS.MULTISENDER);
    dailyFees.addBalances(tools, METRIC.SERVICE_FEES);
    dailyRevenue.addBalances(creation, LABELS.TOKEN_CREATION_TO_TREASURY);
    dailyRevenue.addBalances(multisend, LABELS.MULTISENDER_TO_TREASURY);
    dailyRevenue.addBalances(tools, LABELS.SERVICE_TO_TREASURY);
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
  };
};

const methodology = {
  Fees: "Flat service fees users pay in the native currency to create tokens, multisend and use token tools. Network gas and payments from team wallets are not included.",
  UserFees: "All service fees are paid by users.",
  Revenue: "Slingzero keeps all service fees.",
  ProtocolRevenue: "All service fees go to the Slingzero treasury.",
};

const feesBreakdown = {
  [LABELS.TOKEN_CREATION]: "Fees paid to deploy a token through the Slingzero factory on EVM chains.",
  [LABELS.MULTISENDER]: "Per-recipient fees paid to the Slingzero multisender contract on EVM chains.",
  [METRIC.SERVICE_FEES]: "Fees paid directly to the treasury: all Solana and Sui services, and the other token tools on EVM chains.",
};

const revenueBreakdown = {
  [LABELS.TOKEN_CREATION_TO_TREASURY]: "Token creation fees on EVM chains, all kept by the Slingzero treasury.",
  [LABELS.MULTISENDER_TO_TREASURY]: "Multisender fees on EVM chains, all kept by the Slingzero treasury.",
  [LABELS.SERVICE_TO_TREASURY]: "Solana and Sui service fees and EVM token tool fees, all kept by the Slingzero treasury.",
};

const breakdownMethodology = {
  Fees: feesBreakdown,
  UserFees: feesBreakdown,
  Revenue: revenueBreakdown,
  ProtocolRevenue: revenueBreakdown,
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  dependencies: [Dependencies.ALLIUM],
  methodology,
  breakdownMethodology,
};

export default adapter;
