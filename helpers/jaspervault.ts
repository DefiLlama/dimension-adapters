import { FetchOptions } from "../adapters/types"

// Jasper Vault's settlement token on the Jasper chain (55531); demo markets settle in a different token.
export const JVUSD = "0x9f0d236f71a093737070c4c0ebf05f5809ed14b8"

// rpc.jaspervault.io caps eth_getLogs at 10,000 blocks per request.
export function getJasperLogs(options: FetchOptions, target: string, eventAbi: string) {
  return options.getLogs({ target, eventAbi, maxBlockRange: 9000 })
}
