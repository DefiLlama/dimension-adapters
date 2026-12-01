import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { getCheckpointBeforeWindow, graphqlCall } from "../helpers/sui";

// original navi_vault package, types and events keep it across upgrades
const VAULT_PACKAGE = '0x51cecaacaed0bd436f04ebbd8ba0ca1627c9c4d0e54ad28eff095ca78591518c';
const VAULT_TYPE_PREFIX = `${VAULT_PACKAGE}::navi_vault::Vault<`;

// virtual offset of navi_vault::convert_to_assets
const SHARE_PRICE_OFFSET = 1_000_000n;
const EVENTS_PAGE_SIZE = 50;
const MAX_EVENT_PAGES = 20;

interface VaultState {
  coinType: string;
  assets: bigint;
  shares: bigint;
  performanceFeeShares: bigint;
  managementFeeShares: bigint;
}

const EMPTY_STATE = { assets: 0n, shares: 0n, performanceFeeShares: 0n, managementFeeShares: 0n };

async function queryEvents(eventName: string, checkpointFilter: string): Promise<Array<{ timestamp: string, json: any }>> {
  const nodes: Array<{ timestamp: string, json: any }> = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    const { events } = await graphqlCall(`query ($after: String) {
      events(first: ${EVENTS_PAGE_SIZE}, after: $after, filter: { type: "${VAULT_PACKAGE}::events::${eventName}"${checkpointFilter} }) {
        pageInfo { hasNextPage endCursor }
        nodes { timestamp contents { json } }
      }
    }`, { after });
    for (const node of events.nodes) nodes.push({ timestamp: node.timestamp, json: node.contents.json });
    if (!events.pageInfo.hasNextPage) return nodes;
    after = events.pageInfo.endCursor;
  }
  throw new Error(`navi-curator: more than ${MAX_EVENT_PAGES * EVENTS_PAGE_SIZE} ${eventName} events`);
}

function parseState(object: any): VaultState {
  const repr: string = object.asMoveObject.contents.type.repr;
  if (!repr.startsWith(VAULT_TYPE_PREFIX) || !repr.endsWith('>')) throw new Error(`navi-curator: unexpected object type ${repr}`);
  const json = object.asMoveObject.contents.json;
  // as navi_vault::get_total_assets
  const assets = json.markets.contents.reduce((sum: bigint, market: any) => sum + BigInt(market.value.current_balance), BigInt(json.idle_balance));
  const coinType = repr.slice(VAULT_TYPE_PREFIX.length, -1);
  return {
    coinType: /^0x0*2::sui::SUI$/.test(coinType) ? '0x2::sui::SUI' : coinType,
    assets,
    shares: BigInt(json.total_shares),
    performanceFeeShares: BigInt(json.pending_performance_fee_shares),
    managementFeeShares: BigInt(json.pending_management_fee_shares),
  };
}

async function getStates(vaults: Array<string>, checkpoint: number): Promise<Array<VaultState | null>> {
  const { multiGetObjects } = await graphqlCall(`query ($keys: [ObjectKey!]!) {
    multiGetObjects(keys: $keys) { asMoveObject { contents { type { repr } json } } }
  }`, { keys: vaults.map(address => ({ address, atCheckpoint: checkpoint })) });
  if (multiGetObjects.length !== vaults.length) throw new Error(`navi-curator: asked ${vaults.length} vaults, got ${multiGetObjects.length}`);
  return multiGetObjects.map((object: any) => object ? parseState(object) : null);
}

async function getClaimedShares(eventName: string, checkpointFilter: string): Promise<Record<string, bigint>> {
  const claimed: Record<string, bigint> = {};
  for (const { json } of await queryEvents(eventName, checkpointFilter)) claimed[json.vault] = (claimed[json.vault] ?? 0n) + BigInt(json.shares);
  return claimed;
}

const convertToAssets = (state: VaultState, shares: bigint) => shares * (state.assets + SHARE_PRICE_OFFSET) / (state.shares + SHARE_PRICE_OFFSET);

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [from, to] = await Promise.all([getCheckpointBeforeWindow(options.startTimestamp), getCheckpointBeforeWindow(options.endTimestamp)]);
  const created = (await queryEvents('CreateVaultEvent', ''))
    .map(({ timestamp, json }) => ({ vault: json.vault as string, createdAt: Math.floor(Date.parse(timestamp) / 1000) }))
    .filter(({ createdAt }) => createdAt <= to.timestamp);
  if (created.length === 0) return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };

  const vaults = created.map(({ vault }) => vault);
  const [statesBefore, statesAfter] = await Promise.all([getStates(vaults, from.sequenceNumber), getStates(vaults, to.sequenceNumber)]);
  const checkpointFilter = `, afterCheckpoint: ${from.sequenceNumber}, beforeCheckpoint: ${to.sequenceNumber + 1}`;
  const claimedPerformance = await getClaimedShares('ClaimPerformanceFeeEvent', checkpointFilter);
  const claimedManagement = await getClaimedShares('ClaimManagementFeeEvent', checkpointFilter);

  for (let i = 0; i < vaults.length; i++) {
    const after = statesAfter[i];
    if (!after) {
      // created after the closing checkpoint
      if (created[i].createdAt >= to.timestamp) continue;
      throw new Error(`navi-curator: vault ${vaults[i]} missing at checkpoint ${to.sequenceNumber}`);
    }
    if (!statesBefore[i] && created[i].createdAt < from.timestamp) throw new Error(`navi-curator: vault ${vaults[i]} missing at checkpoint ${from.sequenceNumber}`);
    const before = statesBefore[i] ?? { ...EMPTY_STATE, coinType: after.coinType };

    // accrued fee shares = pending counter change plus claims
    const performanceFeeShares = after.performanceFeeShares - before.performanceFeeShares + (claimedPerformance[vaults[i]] ?? 0n);
    const managementFeeShares = after.managementFeeShares - before.managementFeeShares + (claimedManagement[vaults[i]] ?? 0n);
    if (performanceFeeShares < 0n || managementFeeShares < 0n) throw new Error(`navi-curator: fee shares of ${vaults[i]} fell without a claim event`);
    const performanceFee = convertToAssets(after, performanceFeeShares);
    const managementFee = convertToAssets(after, managementFeeShares);

    // value change of the opening shares = depositor interest after fees
    const depositorYield = convertToAssets(after, before.shares) - convertToAssets(before, before.shares);

    dailyFees.add(after.coinType, depositorYield + performanceFee, METRIC.ASSETS_YIELDS);
    dailyFees.add(after.coinType, managementFee, METRIC.MANAGEMENT_FEES);
    dailyRevenue.add(after.coinType, performanceFee, METRIC.PERFORMANCE_FEES);
    dailyRevenue.add(after.coinType, managementFee, METRIC.MANAGEMENT_FEES);
    dailySupplySideRevenue.add(after.coinType, depositorYield, METRIC.ASSETS_YIELDS);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
}

const methodology = {
  Fees: "Interest earned by NAVI vaults on Sui from the NAVI lending markets they supply, booked when the vault accrues it, plus any management fee. Excludes NAVI incentive rewards the vaults pass on to depositors, and the Ethereum Lagoon vault whose deposits are bridged into these vaults.",
  Revenue: "Performance fee (currently 5% of interest) and management fee (currently 0%) accrued to NAVI as vault shares, counted when accrued whether or not claimed.",
  ProtocolRevenue: "Performance fee (currently 5% of interest) and management fee (currently 0%) accrued to NAVI as vault shares, counted when accrued whether or not claimed.",
  SupplySideRevenue: "Interest credited to vault depositors through the share price after fees.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: 'Interest the vaults earn on NAVI lending markets, before the performance fee. Negative when a market loss is booked.',
    [METRIC.MANAGEMENT_FEES]: 'Management fee charged on vault assets over time, minted as vault shares (currently 0%).',
  },
  Revenue: {
    [METRIC.PERFORMANCE_FEES]: 'Performance fee on vault interest (currently 5%), minted as vault shares to NAVI.',
    [METRIC.MANAGEMENT_FEES]: 'Management fee minted as vault shares to NAVI (currently 0%).',
  },
  ProtocolRevenue: {
    [METRIC.PERFORMANCE_FEES]: 'Performance fee on vault interest (currently 5%), minted as vault shares to NAVI.',
    [METRIC.MANAGEMENT_FEES]: 'Management fee minted as vault shares to NAVI (currently 0%).',
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: 'Interest credited to vault depositors through the share price after fees. Negative when a market loss is booked.',
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // a booked market loss is negative yield
  allowNegativeValue: true,
  fetch,
  chains: [CHAIN.SUI],
  start: '2026-06-22',
  methodology,
  breakdownMethodology,
};

export default adapter;
