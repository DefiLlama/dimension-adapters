// Aptos helpers on top of `sdk.chains.aptos`. Every call honours `APTOS_RPC` (comma separated
// fallbacks), retries transient failures and falls back to the archival node when the primary
// answers 410 (pruned). Timestamp -> version lookups are a REST search over block heights
// instead of the aptoslabs indexer GraphQL API.
import * as sdk from "@defillama/sdk";
import "./env"; // copies the repo's default endpoints (APTOS_RPC, ...) into process.env for the sdk

const aptos = sdk.chains.aptos

export const APTOS_RPC = aptos.getEndpoint()

// Takes an amount in Octas as input and returns the same amount in APT.
const octasToApt = (octas: number | bigint) => aptos.octasToApt(octas)

const getBlock = async (height: number) => {
    const block = await aptos.getBlockByHeight({ height })
    if (!block) throw new Error(`Aptos block ${height} not found`)
    return { number: block.number, time: Number(block.raw.block_timestamp) / 1e6, lastVersion: block.lastVersion }
}

const MAX_BLOCKS_PER_SECOND = 50 // about 27 in 2026-12

// Blocks are produced at a steady rate, so guessing the height from the timestamps takes fewer requests than the binary
// search of sdk.chains.aptos.getVersionAtTimestamp, which hits the public nodes' rate limits on hourly runs.
const findVersion = async (timestamp: number, minBlock: number): Promise<number> => {
    const latest = await aptos.getLatestBlock()
    if (latest.timestamp <= timestamp) return latest.version

    const end = timestamp + 1 // blocks within the second of the timestamp count, as in the sdk
    let low = await getBlock(Math.max(minBlock, latest.number - (latest.timestamp - timestamp) * MAX_BLOCKS_PER_SECOND))
    if (low.time >= end) low = await getBlock(minBlock)
    if (low.time >= end) throw new Error(`Aptos timestamp ${timestamp} is before block ${minBlock}`)
    let high = { number: latest.number, time: latest.timestamp }

    for (let step = 1; high.number - low.number > 1; step++) {
        const share = step % 3 === 0 ? 0.5 : (end - low.time) / (high.time - low.time)
        const height = low.number + Math.floor(share * (high.number - low.number))
        const block = await getBlock(Math.min(Math.max(height, low.number + 1), high.number - 1))
        if (block.time < end) low = block
        else high = block
    }
    return low.lastVersion
}

const versionLookups: Record<number, Promise<number>> = {}

// Given a timestamp, returns the last transaction version at or before it.
const getVersionFromTimestamp = async (timestamp: Date, minBlock = 0): Promise<number> => {
    const seconds = Math.floor(timestamp.getTime() / 1000)
    versionLookups[seconds] ??= findVersion(seconds, minBlock).catch((error) => {
        delete versionLookups[seconds]
        throw error
    })
    return versionLookups[seconds]
}

// Every resource of `account` (`{ type, data }[]`), following `x-aptos-cursor` pagination.
const getResources = async (account: string, ledgerVersion?: number | string): Promise<any[]> => {
    return aptos.getResources({ account, ledgerVersion })
}

async function view<T extends any[]>(functionStr: string, type_arguments: string[] = [], args: (string | boolean | number)[] = [], ledgerVersion?: bigint | number): Promise<T> {
    return aptos.view<T>({ function: functionStr, typeArguments: type_arguments, args, ledgerVersion: ledgerVersion === undefined ? undefined : ledgerVersion.toString() })
}

// return raw supply (in base units) and decimals of the given coin type
async function getCoinSupply(coin: string): Promise<{
    decimals: number;
    supply: number;
}> {
    // getCoinSupply resolves the full supply (legacy CoinInfo + paired fungible asset); the
    // CoinInfo.supply field alone undercounts coins that migrated to the FA standard (e.g. USDY)
    const supply = await aptos.getCoinSupply({ coinType: coin })
    let decimals: number
    try {
        decimals = (await aptos.getCoinInfo({ coinType: coin })).decimals
    } catch (e) {
        // some nodes answer 404 for the CoinInfo resource path; the view function is served everywhere
        const [viewDecimals] = await aptos.view<[number | string]>({ function: '0x1::coin::decimals', typeArguments: [coin] })
        decimals = Number(viewDecimals)
    }
    return {
        decimals,
        supply: Number(supply),
    }
}

export {
    getResources,
    getVersionFromTimestamp,
    octasToApt,
    view,
    getCoinSupply,
}
