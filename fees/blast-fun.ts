import { Balances } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getCheckpointBeforeWindow, graphqlCall, queryEventNodesInWindow } from "../helpers/sui";

// Launchpad, core and presale packages: https://github.com/interest-protocol/blast-v2-contracts/blob/main/deployments/sui/mainnet/2026-11-06-canonical-launch-stack.json
const LAUNCHPAD = "0x9c2cef371c0e80648136f7ae65378ac9476e3fdb860538d00290e6e4f975b192";
const CORE = "0xd70a8d11582fd1997380bc59bfd56a2f9028ebe11da74514ea3d386258d932fc";
const PRESALE_WITNESS = "1f44a8e9fab4380228fe9c1bcc27d99b7f6ea76a8e18b5c178ca18cd46fb33c4::blast_presale_package::PackageWitness";
const CETUS_SWAP_EVENT = "0xffd4058af7d6f6d66c335930cced8c91e38ec943e2392232aee27e8127e684e9::router::ConfirmSwapEventV3";
// Blast treasury (deployment manifest above), the fee_recipient of Cetus route frontend fees
const TREASURY = "0x818d6d7026632f82367a9ca2413a5bb28aeec2a1b8dedca919ef812577b4d0a2";

const LABELS = {
  creation: "Launch creation fees",
  curve: "Bonding curve swap fees",
  migration: "Launch migration fees",
  presale: "Presale raise fees",
  cetus: "Cetus route frontend fees",
};
const CREATOR_LABEL = "Bonding curve swap fees to creators";
const PARTNER_LABEL = "Launchpad fees to partners";
const toBlast = (label: string) => `${label} to Blast`;

const coinTypes = (eventType: string) => eventType.slice(eventType.indexOf("<") + 1, -1).split(",");

async function getObjectsJson(ids: string[]): Promise<any[]> {
  const objects: any[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const keys = ids.slice(i, i + 50).map((address) => ({ address }));
    const { multiGetObjects } = await graphqlCall(`query ($keys: [ObjectKey!]!) { multiGetObjects(keys: $keys) { asMoveObject { contents { json } } } }`, { keys });
    multiGetObjects.forEach((object: any, j: number) => {
      const json = object?.asMoveObject?.contents?.json;
      if (!json) throw new Error(`blast-fun: object ${keys[j].address} not found`);
      objects.push(json);
    });
  }
  return objects;
}

// Partner share of a launch's protocol fees, read from the launch's Partner object (share changes apply after a 7-day delay)
async function getPartnerShares(launchIds: string[]): Promise<Record<string, number>> {
  const ids = [...new Set(launchIds)];
  const launches = await getObjectsJson(ids);
  const partnerIds = [...new Set(launches.map((launch) => launch.partner_id).filter(Boolean))] as string[];
  const partners = await getObjectsJson(partnerIds);
  const shareByPartner = Object.fromEntries(partnerIds.map((id, i) => [id, Number(partners[i].share_bps.value) / 1e4]));
  return Object.fromEntries(ids.map((id, i) => [id, shareByPartner[launches[i].partner_id] ?? 0]));
}

async function addFrontendFees(options: FetchOptions, dailyFees: Balances, dailyRevenue: Balances) {
  const { sequenceNumber } = await getCheckpointBeforeWindow(options.startTimestamp);
  let after: string | null = null;
  while (true) {
    const { transactions } = await graphqlCall(`query ($filter: TransactionFilter!, $after: String) {
      transactions(first: 20, after: $after, filter: $filter) {
        pageInfo { hasNextPage endCursor }
        nodes { effects { status timestamp events(first: 50) { nodes { contents { type { repr } json } } } } }
      }
    }`, { filter: { affectedAddress: TREASURY, afterCheckpoint: sequenceNumber }, after });
    for (const { effects } of transactions.nodes) {
      const timestamp = Date.parse(effects.timestamp) / 1e3;
      if (timestamp >= options.endTimestamp) return;
      if (timestamp < options.startTimestamp || effects.status !== "SUCCESS") continue;
      for (const { contents } of effects.events.nodes) {
        if (contents.type.repr !== CETUS_SWAP_EVENT || contents.json.fee_recipient !== TREASURY) continue;
        const coin = "0x" + contents.json.target.replace(/^0x/, "");
        dailyFees.add(coin, contents.json.fee_amount, LABELS.cetus);
        dailyRevenue.add(coin, contents.json.fee_amount, toBlast(LABELS.cetus));
      }
    }
    if (!transactions.pageInfo.hasNextPage) return;
    after = transactions.pageInfo.endCursor;
  }
}

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [created, bought, sold, migrated, payments] = await Promise.all([
    `${LAUNCHPAD}::events::LaunchCreated`,
    `${LAUNCHPAD}::events::Bought`,
    `${LAUNCHPAD}::events::Sold`,
    `${LAUNCHPAD}::events::ProtocolFeesAccrued`,
    `${CORE}::blast_core_events::ProtocolFeesPaid`,
  ].map((eventType) => queryEventNodesInWindow(eventType, options)));

  const partnerShares = await getPartnerShares([...created, ...bought, ...sold, ...migrated].map((e) => e.json.launch_id));

  const addLaunchFees = (launchId: string, coin: string, protocolFee: string, creatorFee: string, label: string) => {
    const protocol = Number(protocolFee);
    const creator = Number(creatorFee);
    const partner = protocol * partnerShares[launchId];
    dailyFees.add(coin, protocol + creator, label);
    dailyRevenue.add(coin, protocol - partner, toBlast(label));
    dailySupplySideRevenue.add(coin, partner, PARTNER_LABEL);
    dailySupplySideRevenue.add(coin, creator, CREATOR_LABEL);
  };

  for (const { json } of created)
    addLaunchFees(json.launch_id, "0x2::sui::SUI", json.creation_fee, "0", LABELS.creation);

  for (const { json, type } of [...bought, ...sold]) {
    const [meme, quote] = coinTypes(type);
    addLaunchFees(json.launch_id, meme, json.protocol_meme_fee, json.creator_meme_fee, LABELS.curve);
    addLaunchFees(json.launch_id, quote, json.protocol_quote_fee, json.creator_quote_fee, LABELS.curve);
  }

  // the meme leg of the migration fee is newly issued supply, not paid by users
  for (const { json, type } of migrated)
    addLaunchFees(json.launch_id, coinTypes(type)[1], json.quote_amount, "0", LABELS.migration);

  for (const { json, type } of payments) {
    if (json.package_witness !== PRESALE_WITNESS) continue;
    const quote = coinTypes(type)[1];
    dailyFees.add(quote, Number(json.quote_amount) + Number(json.partner_quote_amount), LABELS.presale);
    dailyRevenue.add(quote, json.quote_amount, toBlast(LABELS.presale));
    dailySupplySideRevenue.add(quote, json.partner_quote_amount, PARTNER_LABEL);
  }

  await addFrontendFees(options, dailyFees, dailyRevenue);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
}

const feesMethodology = {
  [LABELS.creation]: "Fees paid to create a Blast launch.",
  [LABELS.curve]: "Protocol and creator fees paid on Blast bonding curve buys and sells.",
  [LABELS.migration]: "Quote-token fee charged when a launch graduates to a DEX pool.",
  [LABELS.presale]: "Fees charged on Blast presale proceeds.",
  [LABELS.cetus]: "Frontend fees Blast charges on swaps routed through Cetus, excluding Cetus pool fees.",
};

const revenueMethodology = {
  [toBlast(LABELS.creation)]: "Launch creation fees kept by Blast after the partner share.",
  [toBlast(LABELS.curve)]: "Protocol share of bonding curve swap fees kept by Blast after the partner share.",
  [toBlast(LABELS.migration)]: "Launch migration fees kept by Blast after the partner share.",
  [toBlast(LABELS.presale)]: "Presale raise fees kept by Blast after the partner share.",
  [toBlast(LABELS.cetus)]: "All Cetus route frontend fees, paid to the Blast treasury.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.SUI],
  start: "2026-11-19",
  fetch,
  methodology: {
    Fees: "Launch creation, bonding curve swap, launch migration and presale raise fees, plus frontend fees on Cetus routes. Excludes DEX pool fees and vault LP yield.",
    UserFees: "Launch creation, bonding curve swap, launch migration and presale raise fees, plus Cetus route frontend fees, all paid by Blast users.",
    Revenue: "Blast's share of launchpad and presale fees after creator and partner shares, plus all Cetus route frontend fees.",
    ProtocolRevenue: "Blast's share of launchpad and presale fees after creator and partner shares, plus all Cetus route frontend fees, paid to the Blast treasury.",
    SupplySideRevenue: "Creator share of bonding curve swap fees, and the partner share (the partner's share_bps) of protocol fees on partner launches and presales.",
  },
  breakdownMethodology: {
    Fees: feesMethodology,
    UserFees: feesMethodology,
    Revenue: revenueMethodology,
    ProtocolRevenue: revenueMethodology,
    SupplySideRevenue: {
      [CREATOR_LABEL]: "Creator share of bonding curve swap fees.",
      [PARTNER_LABEL]: "Partner share of protocol fees on partner launches and presales, at the partner's share_bps.",
    },
  },
};

export default adapter;
