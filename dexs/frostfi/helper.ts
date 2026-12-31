import * as sdk from "@defillama/sdk";
import { FetchOptions } from "../../adapters/types";
import { getCheckpointAtTimestamp, graphqlCall } from "../../helpers/sui";

// The clmm_pool package as first published: event and object types keep that id across upgrades.
const CLMM_PACKAGE = '0x912756b2f0799eb5a2a403d2966693d0ed39845a312444e11813ab197a380e05';
const SWAP_EVENT = `${CLMM_PACKAGE}::pool::SwapEvent`;

export interface FrostFiSwap {
  coinIn: string
  amountIn: bigint // gross of the swap fee
  fee: bigint
  protocolFee: bigint // protocol_fee_amount, net of the partner's share
  refFee: bigint // ref_fee_amount, the partner's share, taken out of the protocol fee
}

// one binary search per window, shared by the volume and fee adapters
const checkpointBeforeWindow: Record<number, Promise<{ sequenceNumber: number }>> = {};

// Events in [startTimestamp, endTimestamp), walking forward from the checkpoint before the window
async function getEvents(options: FetchOptions, eventType: string): Promise<any[]> {
  const events: any[] = [];
  checkpointBeforeWindow[options.startTimestamp] ??= getCheckpointAtTimestamp(options.startTimestamp - 1);
  const { sequenceNumber } = await checkpointBeforeWindow[options.startTimestamp];
  let after: string | null = null;
  while (true) {
    const { events: page } = await graphqlCall(`query ($after: String) {
      events(first: 50, after: $after, filter: { type: "${eventType}", afterCheckpoint: ${sequenceNumber} }) {
        pageInfo { hasNextPage endCursor }
        nodes { timestamp contents { json } }
      }
    }`, { after });
    const inWindow = page.nodes.filter((node: any) => Date.parse(node.timestamp) / 1e3 < options.endTimestamp);
    for (const node of inWindow) {
      if (Date.parse(node.timestamp) / 1e3 >= options.startTimestamp) events.push(node.contents.json);
    }
    if (inWindow.length < page.nodes.length || !page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }
  return events;
}

export async function getSwaps(options: FetchOptions): Promise<FrostFiSwap[]> {
  const events = await getEvents(options, SWAP_EVENT);

  const poolIds = [...new Set(events.map((e) => e.pool))];
  const pools = await sdk.chains.sui.getObjects({ objectIds: poolIds, skipLayout: true });
  const poolCoins: Record<string, string[]> = {};
  poolIds.forEach((id, i) => {
    if (!pools[i]) throw new Error(`FrostFi pool ${id} not found`);
    poolCoins[id] = sdk.chains.sui.parseStructTag(pools[i]!.type).typeParams;
  });

  return events.map((e) => {
    const [coinA, coinB] = poolCoins[e.pool];
    return {
      coinIn: e.atob ? coinA : coinB,
      amountIn: BigInt(e.amount_in),
      fee: BigInt(e.fee_amount),
      protocolFee: BigInt(e.protocol_fee_amount),
      refFee: BigInt(e.ref_fee_amount),
    };
  });
}
