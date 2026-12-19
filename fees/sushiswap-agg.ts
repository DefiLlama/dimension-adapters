import { zeroPadValue } from 'ethers'
import { CHAIN } from "../helpers/chains"
import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, FetchResultV2, FetchV2 } from "../adapters/types"

const RP8_ADDRESS: any = {
  [CHAIN.ETHEREUM]: '0x2905d7e4D048d29954F81b02171DD313F457a4a4',
  [CHAIN.ARBITRUM]: '0x2905d7e4D048d29954F81b02171DD313F457a4a4',
  [CHAIN.OPTIMISM]: '0x2905d7e4D048d29954F81b02171DD313F457a4a4',
  [CHAIN.BASE]: '0x2905d7e4D048d29954F81b02171DD313F457a4a4',
  [CHAIN.POLYGON]: '0x2905d7e4D048d29954F81b02171DD313F457a4a4',
  [CHAIN.MOONBEAM]: '0x2905d7e4D048d29954F81b02171DD313F457a4a4',
  [CHAIN.POLYGON_ZKEVM]: '0x2905d7e4D048d29954F81b02171DD313F457a4a4',
  [CHAIN.MANTLE]: '0x2905d7e4D048d29954F81b02171DD313F457a4a4',
  [CHAIN.KATANA]: '0x2905d7e4D048d29954F81b02171DD313F457a4a4',
}

const RP9_ADDRESS: any = {
  [CHAIN.ETHEREUM]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.ARBITRUM]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.OPTIMISM]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.BASE]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.POLYGON]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.MOONBEAM]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.POLYGON_ZKEVM]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.MANTLE]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.KATANA]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.BSC]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.XDAI]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
  [CHAIN.HEMI]: '0x81602EF321C46d73f5Ba7f476947AE1a862957dc',
}

const RP9_1_ADDRESS: any = {
  [CHAIN.ETHEREUM]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
  [CHAIN.ARBITRUM]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
  [CHAIN.OPTIMISM]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
  [CHAIN.BASE]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
  [CHAIN.POLYGON]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
  [CHAIN.POLYGON_ZKEVM]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
  [CHAIN.MANTLE]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
  [CHAIN.KATANA]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
  [CHAIN.BSC]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
  [CHAIN.XDAI]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
  [CHAIN.HEMI]: '0x3b0aa7d38bf3c103bf02d1de2e37568cbed3d6e8',
}

const RP9_2_ADDRESS: any = {
  [CHAIN.ETHEREUM]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
  [CHAIN.ARBITRUM]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
  [CHAIN.OPTIMISM]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
  [CHAIN.BASE]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
  [CHAIN.POLYGON]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
  [CHAIN.POLYGON_ZKEVM]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
  [CHAIN.MANTLE]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
  [CHAIN.KATANA]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
  [CHAIN.BSC]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
  [CHAIN.XDAI]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
  [CHAIN.HEMI]: '0xd2b37ade14708bf18904047b1e31f8166d39612b',
}

const RP10_ADDRESS: any = {
  [CHAIN.ETHEREUM]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
  [CHAIN.ARBITRUM]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
  [CHAIN.OPTIMISM]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
  [CHAIN.BASE]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
  [CHAIN.POLYGON]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
  [CHAIN.POLYGON_ZKEVM]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
  [CHAIN.MANTLE]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
  [CHAIN.KATANA]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
  [CHAIN.BSC]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
  [CHAIN.XDAI]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
  [CHAIN.HEMI]: '0xe89aab725a2b2c0656248dcccc894a04661be55a',
}

const RP11_ADDRESS: any = {
  [CHAIN.ETHEREUM]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.ARBITRUM]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.OPTIMISM]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.BASE]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.POLYGON]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.POLYGON_ZKEVM]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.MANTLE]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.KATANA]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.ERA]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.LINEA]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.BSC]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.XDAI]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
  [CHAIN.HEMI]: '0xc10ee9031f2a0b84766a86b55a8d90f357910fb4',
}

const ROUTE_RP7_EVENT = 'event Route(address indexed from, address to, address indexed tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, int256 slippage, uint32 indexed referralCode)'
const ROUTE_RP9_EVENT = 'event Route(address indexed from, address to, address indexed tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, int256 slippage, uint32 indexed referralCode, bytes32 diagnosticsFirst32)'

// https://etherscan.io/tx/0x2124a56218f4b7b1675fab0ece6c2cd6adee55bcc3e2bfb4dc1fc88db6bc91ee
const FLAT_FEE = 0.002;
const LABEL = 'DEX Aggregator Fees';
const RESERVE_LABEL = 'Swap Fees And Positive Slippage Kept';

// Route processor behind RedSnwapper (Ethereum since 2026-10-24, every other chain since 2026-11-25). It keeps the Sushi
// fee and positive slippage as a reserve and the operator withdraws it to the Sushi Safe, e.g.
// https://basescan.org/tx/0x5024f8226b6a0355818cfb7fadbac473eb8eca7dc319ada4d9dd1de64fc63b76
const RP_REDSNWAPPER = '0xb36599414542f6630d411485d968f25592ca9091'
// RP13 route processor, deployed 2026-12-07. Sushi started using it on Ethereum on 2026-12-12 and on Arbitrum,
// Base and BSC by 2026-12-18. It keeps the swap fee and positive slippage as a stablecoin reserve like RP12.
// https://etherscan.io/address/0x82595Fc9B72C0A3e5E0D4d83759cB3E56191BeFb
const RP13_ROUTE_PROCESSOR = '0x82595Fc9B72C0A3e5E0D4d83759cB3E56191BeFb'
const RESERVE_PROCESSORS: Record<string, string[]> = {
  [CHAIN.ETHEREUM]: [RP_REDSNWAPPER, RP13_ROUTE_PROCESSOR],
  [CHAIN.ARBITRUM]: [RP_REDSNWAPPER, RP13_ROUTE_PROCESSOR],
  [CHAIN.BASE]: [RP_REDSNWAPPER, RP13_ROUTE_PROCESSOR],
  [CHAIN.BSC]: [RP_REDSNWAPPER, RP13_ROUTE_PROCESSOR],
}
const SUSHI_SAFE = '0x19b3eb3af5d93b77a5619b047de0eed7115a19e7'
const TRANSFER_EVENT = 'event Transfer(address indexed from, address indexed to, uint256 value)'
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

const RESERVE_STABLECOINS: Record<string, string[]> = {
  [CHAIN.ETHEREUM]: [ADDRESSES.ethereum.USDC, ADDRESSES.ethereum.USDT, ADDRESSES.ethereum.DAI, ADDRESSES.ethereum.USDS, ADDRESSES.ethereum.USDe],
  [CHAIN.ARBITRUM]: [ADDRESSES.arbitrum.USDC_CIRCLE, ADDRESSES.arbitrum.USDC, ADDRESSES.arbitrum.USDT, ADDRESSES.arbitrum.DAI],
  [CHAIN.OPTIMISM]: [ADDRESSES.optimism.USDC_CIRCLE, ADDRESSES.optimism.USDC, ADDRESSES.optimism.USDT, ADDRESSES.optimism.DAI],
  [CHAIN.BASE]: [ADDRESSES.base.USDC, ADDRESSES.base.USDbC, ADDRESSES.base.USDT, ADDRESSES.base.DAI],
  [CHAIN.POLYGON]: [ADDRESSES.polygon.USDC_CIRCLE, ADDRESSES.polygon.USDC, ADDRESSES.polygon.USDT, ADDRESSES.polygon.DAI],
  [CHAIN.MOONBEAM]: [ADDRESSES.moonbeam.USDC, ADDRESSES.moonbeam.USDT],
  [CHAIN.POLYGON_ZKEVM]: [ADDRESSES.polygon_zkevm.USDC_CIRCLE, ADDRESSES.polygon_zkevm.USDC],
  [CHAIN.MANTLE]: [ADDRESSES.mantle.USDC, ADDRESSES.mantle.USDT],
  [CHAIN.KATANA]: [ADDRESSES.katana.VB_USDC, ADDRESSES.katana.VB_USDT, ADDRESSES.katana.AUSD],
  [CHAIN.ERA]: [ADDRESSES.era.USDC_CIRCLE, ADDRESSES.era.USDC, ADDRESSES.era.USDT],
  [CHAIN.LINEA]: [ADDRESSES.linea.USDC, ADDRESSES.linea.USDT],
  [CHAIN.BSC]: [ADDRESSES.bsc.USDT, ADDRESSES.bsc.USDC, ADDRESSES.bsc.USD1],
  [CHAIN.XDAI]: [ADDRESSES.xdai.USDC, ADDRESSES.xdai.USDT, ADDRESSES.xdai.WXDAI],
  [CHAIN.HEMI]: [ADDRESSES.hemi.USDC_e, ADDRESSES.hemi.USDT],
}

// Reserve growth plus withdrawals to the Safe; stablecoins only, so fees kept in other tokens are not counted.
async function addReserveFees(options: FetchOptions, dailyFees: any) {
  const tokens = RESERVE_STABLECOINS[options.chain]
  const processors = RESERVE_PROCESSORS[options.chain] ?? [RP_REDSNWAPPER]
  const calls = processors.flatMap((processor) => tokens.map((target) => ({ target, params: [processor] })))
  const before = await options.fromApi.multiCall({ abi: 'erc20:balanceOf', calls })
  const after = await options.toApi.multiCall({ abi: 'erc20:balanceOf', calls })
  const feesByToken = tokens.map(() => 0n)
  for (let processorIndex = 0; processorIndex < processors.length; processorIndex++) {
    const withdrawals = await options.getLogs({
      targets: tokens,
      flatten: false,
      eventAbi: TRANSFER_EVENT,
      topics: [TRANSFER_TOPIC, zeroPadValue(processors[processorIndex], 32), zeroPadValue(SUSHI_SAFE, 32)] as any,
    })
    for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex++) {
      const callIndex = processorIndex * tokens.length + tokenIndex
      const withdrawn = withdrawals[tokenIndex].reduce((sum: bigint, log: any) => sum + BigInt(log.value), 0n)
      feesByToken[tokenIndex] += BigInt(after[callIndex]) - BigInt(before[callIndex]) + withdrawn
    }
  }
  tokens.forEach((token, tokenIndex) => {
    dailyFees.add(token, feesByToken[tokenIndex].toString(), RESERVE_LABEL)
  })
}

const fetch: FetchV2 = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyFees = options.createBalances()
  const chain = options.chain
  let logs: any[] = []

  if (RP8_ADDRESS[chain]) logs = logs.concat(await options.getLogs({ target: RP8_ADDRESS[chain], eventAbi: ROUTE_RP7_EVENT }))
  if (RP9_ADDRESS[chain]) logs = logs.concat(await options.getLogs({ target: RP9_ADDRESS[chain], eventAbi: ROUTE_RP9_EVENT }))
  if (RP9_1_ADDRESS[chain]) logs = logs.concat(await options.getLogs({ target: RP9_1_ADDRESS[chain], eventAbi: ROUTE_RP9_EVENT }))
  if (RP9_2_ADDRESS[chain]) logs = logs.concat(await options.getLogs({ target: RP9_2_ADDRESS[chain], eventAbi: ROUTE_RP9_EVENT }))
  if (RP10_ADDRESS[chain]) logs = logs.concat(await options.getLogs({ target: RP10_ADDRESS[chain], eventAbi: ROUTE_RP9_EVENT }))
  if (RP11_ADDRESS[chain]) logs = logs.concat(await options.getLogs({ target: RP11_ADDRESS[chain], eventAbi: ROUTE_RP9_EVENT }))

  for (const log of logs) {
    if (Number(log.amountIn) < 0) throw new Error(`Amount cannot be negative. Current value: ${log.amountIn}`)
    if (log.tokenIn.toLowerCase() === ADDRESSES.GAS_TOKEN_2.toLowerCase()) {
      dailyFees.addGasToken(Number(log.amountIn) * FLAT_FEE, LABEL)
    }
    else {
      dailyFees.add(log.tokenIn, Number(log.amountIn) * FLAT_FEE, LABEL)
    }
  }

  await addReserveFees(options, dailyFees)

  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees }
}

const info = {
  methodology: {
    Fees: 'Fees paid by users swapping through the Sushi aggregator: a flat 0.2% of the input amount on route processors RP8-RP11, and on the RedSnwapper route processors (RP12 and RP13) the swap fee and positive slippage kept, counted in stablecoins only.',
    Revenue: 'All aggregator fees and kept positive slippage go to Sushi.',
    ProtocolRevenue: 'All aggregator fees and kept positive slippage go to the Sushi treasury.',
  },
  breakdownMethodology: {
    Fees: {
      [LABEL]: 'A flat 0.2% of the input amount of swaps through route processors RP8-RP11.',
      [RESERVE_LABEL]: 'Swap fee and positive slippage kept by the RedSnwapper route processors (RP12 and RP13), measured in stablecoins as their reserve growth plus withdrawals to the Sushi Safe.',
    },
    Revenue: {
      [LABEL]: 'A flat 0.2% of the input amount of swaps through route processors RP8-RP11, kept by Sushi.',
      [RESERVE_LABEL]: 'Swap fee and positive slippage kept by the RedSnwapper route processors (RP12 and RP13) and withdrawn to the Sushi Safe.',
    },
    ProtocolRevenue: {
      [LABEL]: 'A flat 0.2% of the input amount of swaps through route processors RP8-RP11, kept by the Sushi treasury.',
      [RESERVE_LABEL]: 'Swap fee and positive slippage kept by the RedSnwapper route processors (RP12 and RP13) and withdrawn to the Sushi Safe.',
    },
  },
}

export default {
  fetch,
  version: 2,
  pullHourly: true,
  methodology: info.methodology,
  breakdownMethodology: info.breakdownMethodology,
  adapter: {
    [CHAIN.ETHEREUM]: { start: '2025-07-04', },
    [CHAIN.ARBITRUM]: { start: '2025-07-04', },
    [CHAIN.OPTIMISM]: { start: '2025-07-04', },
    [CHAIN.BASE]: { start: '2025-07-04', },
    [CHAIN.POLYGON]: { start: '2025-07-04', },
    [CHAIN.MOONBEAM]: { start: '2025-07-04', },
    [CHAIN.POLYGON_ZKEVM]: { start: '2025-07-04', },
    [CHAIN.MANTLE]: { start: '2025-07-04', },
    [CHAIN.KATANA]: { start: '2025-07-04', },
    [CHAIN.ERA]: { start: '2026-02-08', },
    [CHAIN.LINEA]: { start: '2026-02-08', },
    [CHAIN.BSC]: { start: '2025-08-23', },
    [CHAIN.XDAI]: { start: '2025-08-23', },
    [CHAIN.HEMI]: { start: '2025-08-23', },
  }
}
