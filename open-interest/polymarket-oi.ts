import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter, Dependencies } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Polymarket Protocol V2 burns pUSD when positions are opened and mints it back on redemption, while the USDC behind it
// stays in the pUSD vault: open interest is the vault balance not backing any pUSD.
const PUSD_VAULT = '0xC417fD8E9661c0d2120B64a04Bb3278C17E99DB1' // VAULT() on the pUSD token
const PROTOCOL_V2_START = '2026-05-26'

// idea from https://dune.com/queries/3343122/5601864
const fetch = async (options: FetchOptions) => {
  const openInterestAtEnd = options.createBalances();

  // USDC balance in these wallets
  const token = ADDRESSES.polygon.USDC; // USDC token
  const wallets: Array<string> = [
    '0x4D97DCd97eC945f40cF65F87097ACe5EA0476045',
    '0x3A3BD7bb9528E159577F7C2e685CC81A765002E2',
  ]
  const balances = await options.api.multiCall({
    abi: 'function balanceOf(address) view returns (uint256)',
    target: token,
    calls: wallets.map(i => ({ params: [i] }))
  })

  for (const balance of balances) {
    openInterestAtEnd.add(token, balance)
  }

  if (options.dateString >= PROTOCOL_V2_START) {
    const vaultBalances = await options.api.multiCall({
      abi: 'erc20:balanceOf',
      calls: [token, ADDRESSES.polygon.USDC_CIRCLE].map(target => ({ target, params: [PUSD_VAULT] })),
    })
    const pusdSupply = await options.api.call({ abi: 'erc20:totalSupply', target: ADDRESSES.polygon.PUSD })
    openInterestAtEnd.add(token, vaultBalances.reduce((sum: bigint, balance: string) => sum + BigInt(balance), 0n) - BigInt(pusdSupply))
  }

  return { openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.POLYGON],
  start: "2022-01-01",
  dependencies: [Dependencies.DUNE],
};

export default adapter;