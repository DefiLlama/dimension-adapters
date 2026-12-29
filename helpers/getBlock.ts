import { Chain, ChainBlocks } from "../adapters/types";
import { CHAIN } from "./chains";
import * as sdk from "@defillama/sdk"
import { httpGet, httpPost } from "../utils/fetchURL";
import { getEnv } from "./env";
import { getTonBlock } from "./ton";
const retry = require("async-retry")

const blacklistedChains: string[] = [
  "juno",
  "cardano",
  "litecoin",
  "bitcoin",
  "tezos",
  "solana",
  "elrond",
  "defichain",
  "stacks",
  "karura",
  "eos",
  "icon",
  "stellar",
  "algorand",
  "mixin",
  "thorchain",
  "aptos",
  "polkadex",
  "neo",
  "phantasma",
  "starknet",
  "carbon",
  "wax",
  "injective",
  "obyte",
  "sora",
  "cosmos",
  "hydra",
  "icp",
  "hydradx",
  "osmosis",
  "ergo",
  "radixdlt",
  "near",
  "persistence",
  "sui",
  "neutron",
  "terra2",
  "move",
  "heco",
  "dymension",
  CHAIN.DOGECHAIN,
  // CHAIN.SEI,
  CHAIN.ICP,
];

const cache = {

} as any

// A failed lookup is remembered only briefly. Long enough that an adapter looping over many targets does not repeat a
// slow lookup (RPC + coins.llama.fi with retry) on every call, short enough that a later adapter in the same process
// retries after a transient failure instead of inheriting it and failing with "fromBlock or fromTimestamp is required".
const FAILED_LOOKUP_TTL_MS = 60 * 1000
const failedAt = {} as Record<string, Record<number, number>>

async function getBlock(timestamp: number, chain: Chain, chainBlocks = {} as ChainBlocks): Promise<any> {
  if (blacklistedChains.includes(chain)) return null

  const lastFailure = failedAt[chain]?.[timestamp]
  if (lastFailure && Date.now() - lastFailure < FAILED_LOOKUP_TTL_MS) return null

  if (!cache[chain]) cache[chain] = {}
  if (!cache[chain][timestamp]) cache[chain][timestamp] = _getBlock(timestamp, chain, {})
  const lookup = cache[chain][timestamp]

  let block: number | null = null
  try {
    // "|| null" also covers the NaN that _getBlock returns when coins.llama.fi has no height for the chain
    block = (await lookup) || null
  } catch (e) {
    console.log('error fetching block ' + chain + ' ' + (e as any)?.message)
  }

  if (block) {
    chainBlocks[chain] = block
    return block
  }

  if (cache[chain][timestamp] === lookup) delete cache[chain][timestamp]
  if (!failedAt[chain]) failedAt[chain] = {}
  failedAt[chain][timestamp] = Date.now()
  return null
}

async function _getBlock(timestamp: number, chain: Chain, chainBlocks = {} as ChainBlocks) {
  if (blacklistedChains.includes(chain)) {
    return null
  }
  if (chainBlocks[chain] !== undefined)
    return chainBlocks[chain]

  let block: number | undefined
  try {
    if (chain === CHAIN.TON)
      block = await getTonBlock(timestamp)
    else if (chain === CHAIN.CHIA)
      block = await getChiaBlock(timestamp)
    else if (chain === CHAIN.ASTER)
      block = await getAsterBlock(timestamp)
    else if (chain === CHAIN.WAVES)
      block = await getWavesBlock(timestamp)
    else
      block = await getLastBlockAtOrBefore(timestamp, chain)
  } catch (e) {
    console.log('error fetching block', e)
  }

  if (block) {
    chainBlocks[chain] = block
    return block
  }

  block = Number((await retry(async () => (await httpGet(`https://coins.llama.fi/block/${chain}/${timestamp}`, { timeout: 10000 }).catch((e) => {
    throw new Error(`Error getting block: ${chain} ${timestamp} ${e.message}`)
  }))?.height, { retries: 1 })));

  if (block) chainBlocks[chain] = block
  return block
  // https://base.blockscout.com
  // https://explorer.kava.io
  //return sdk.api.util.lookupBlock(timestamp, { chain }).then(blockData => blockData.block)

}

async function getLastBlockAtOrBefore(timestamp: number, chain: Chain) {
  // allowedTimeRange 0 asks for the last block at or before timestamp, not any block near it
  const exactLookup = () => sdk.blocks.getBlock(chain, timestamp, { allowedTimeRange: 0 })
  try {
    return (await exactLookup()).block
  } catch (e: any) {
    if (!e?.message?.includes('not after the requested timestamp')) throw e
    // the chain has no block after timestamp yet: take the newest one, unless another lookup has just found a later one
    const head = await sdk.blocks.getBlock(chain)
    return (head.timestamp > timestamp ? await exactLookup() : head).block
  }
}

async function getAsterBlock(unixTS: number) {
  const res = await httpGet("https://aster-scan.com/api/public/v1/blocks")
  const blocks: { height: number; timestamp: number }[] = res?.data?.blocks ?? []
  if (blocks.length < 2) throw new Error("AsterScan: no blocks returned")

  const newest = blocks[0]
  const oldest = blocks[blocks.length - 1]
  const heightDelta = newest.height - oldest.height
  const timeDelta = newest.timestamp - oldest.timestamp
  const blockMs = heightDelta > 0 && timeDelta > 0 ? timeDelta / heightDelta : 50

  const targetMs = unixTS * 1000
  const height = Math.round(newest.height - (newest.timestamp - targetMs) / blockMs)
  if (!Number.isFinite(height) || height < 0) throw new Error(`Aster: invalid block for timestamp ${unixTS}`)
  return height
}

async function getWavesBlock(unixTS: number) {
  const res = await httpGet(`https://nodes.wavesnodes.com/blocks/heightByTimestamp/${unixTS * 1000}`, { timeout: 10000 })
  const block = Number(res?.height)
  if (!Number.isFinite(block)) throw new Error(`Waves: invalid block for timestamp ${unixTS}`)
  return block
}

/**
 * Resolves a unix timestamp to the nearest Chia block height via the spacescan API.
 * Retries with backoff to ride out the free-tier rate limit (5 req/min).
 */
async function getChiaBlock(unixTS: number) {
  // spacescan returns the nearest block to the timestamp (number is a string).
  // Retry with backoff as insurance against rate-limit bursts during backfill.
  const res = await retry(
    () => httpGet(`https://api.spacescan.io/block/timestamp/${unixTS}`, {
      headers: { "x-api-key": getEnv("SPACESCAN_API_KEY") },
    }),
    { retries: 3, minTimeout: 6000 }
  )
  const block = Number(res.data.number)
  if (!Number.isFinite(block)) throw new Error(`Chia: invalid block for timestamp ${unixTS}`)
  return block
}

async function getBlocks(chain: Chain, timestamps: number[]) {
  return Promise.all(timestamps.map(t => getBlock(t, chain, {})))
}

const canGetBlock = (chain: string) => Object.keys(sdk.api2.config.providers).includes(chain)

async function getHydrationBlock(unixTs: number) {
  const data = await httpPost('https://hydration.api.subscan.io/api/scan/block', {
    "block_timestamp": unixTs,
    "only_head": true
  })
  return data.data.block_num
}

export {
  getBlock,
  canGetBlock,
  getBlocks,
  getHydrationBlock,
}
