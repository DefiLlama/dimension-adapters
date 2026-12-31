import ADDRESSES from '../../helpers/coreAssets.json'
import { Adapter, FetchOptions, FetchResultV2 } from '../../adapters/types'
import { CHAIN } from '../../helpers/chains'
import { METRIC } from '../../helpers/metrics'

interface config {
  token: string
  start: string
}

/**
 * Performance Fee: Finality Providers take 8% commission on all staking rewards
 * From 2026-08-17: 20% of covered-call gains above the previous high (high-water mark), taken before getRate
 * https://docs.lombard.finance/use/lbtc/fees
 * Fixed Network Security Fee: using getRedeemFee
 */
const STAKING_PERFORMANCE_FEE_RATE = 0.08 // 8%, Babylon staking until 2026-08-13 (docs.lombard.finance/learn/products/assets)
const COVERED_CALL_START = Date.UTC(2026, 7, 17) / 1000 // Bitwise covered-call yield from 17 Aug 2026
const COVERED_CALL_PERFORMANCE_FEE_RATE = 0.2 // 20%, only on gains above the previous high (high-water mark)
const LBTC_ORACLE = '0x1De9fcfeDF3E51266c188ee422fbA1c7860DA0eF' // AssetRouter.oracle(LBTC), source of getRate
const ORACLE_FROM_BLOCK = 25724906 // last ratio update before COVERED_CALL_START, so the first log is the starting rate
const RATIO_CHANGED = 'event Oracle_RatioChanged(uint256 prevVal, uint256 newVal, uint256 switchTime)'

const chainConfig: Record<string, config> = {
  [CHAIN.ETHEREUM]: {
    token: ADDRESSES.ethereum.LBTC,
    start: '2024-05-18',
  },
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances()
  const dailyUserFees = options.createBalances()
  const dailySupplySideRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()

  const config = chainConfig[options.chain]

  // Fetch all UnstakeRequest events
  const unstakeLogs = await options.getLogs({
    target: config.token,
    eventAbi: 'event UnstakeRequest(address indexed user, bytes scriptPubkey, uint256 amount)',
  })

  const redeemFee = await options.fromApi.call({
    target: config.token,
    abi: 'uint256:getRedeemFee',
    permitFailure: true
  })
  const fixedRedeemFeeLBTC = redeemFee ? Number(redeemFee) : 10000

  // Apply fixed fee for each unstake
  for (const _ of unstakeLogs) {
    dailyFees.add(config.token, fixedRedeemFeeLBTC, METRIC.MINT_REDEEM_FEES)
    dailyUserFees.add(config.token, fixedRedeemFeeLBTC, METRIC.MINT_REDEEM_FEES)
    dailyProtocolRevenue.add(config.token, fixedRedeemFeeLBTC, METRIC.MINT_REDEEM_FEES)
  }

  const [exchangeRateBefore, exchangeRateAfter, totalSupply] = await Promise.all([
    options.fromApi.call({
      target: config.token,
      abi: 'uint256:getRate',
      permitFailure: true,
    }),
    options.toApi.call({
      target: config.token,
      abi: 'uint256:getRate',
      permitFailure: true,
    }),
    options.fromApi.call({
      target: config.token,
      abi: 'uint256:totalSupply',
      permitFailure: true,
    }),
  ])
  
  if (exchangeRateBefore && exchangeRateAfter && totalSupply) {
    const totalDeposited = (BigInt(totalSupply) * BigInt(exchangeRateBefore)) / BigInt(1e18)
    const rateChange = Number(BigInt(exchangeRateAfter) - BigInt(exchangeRateBefore))

    let performanceFeeRate = STAKING_PERFORMANCE_FEE_RATE
    let yieldLabel = METRIC.STAKING_REWARDS
    let feeBearingGain = rateChange
    if (options.startTimestamp >= COVERED_CALL_START) {
      performanceFeeRate = COVERED_CALL_PERFORMANCE_FEE_RATE
      yieldLabel = METRIC.ASSETS_YIELDS
      // getRate only changes on oracle updates; the fee is charged only when it passes its previous high
      const [fromBlock, toBlock, updates] = await Promise.all([
        options.getFromBlock(),
        options.getToBlock(),
        options.getLogs({ target: LBTC_ORACLE, eventAbi: RATIO_CHANGED, fromBlock: ORACLE_FROM_BLOCK, entireLog: true, parseLog: true, cacheInCloud: true }),
      ])
      if (!updates.length) throw new Error('No LBTC oracle ratio updates found')
      // getRate keeps the previous ratio until switchTime, so compare switchTime with the blocks getRate is read at
      const [startBlock, endBlock] = await Promise.all([fromBlock - 1, toBlock].map((block) => options.api.provider.getBlock(block)))
      if (!startBlock || !endBlock) throw new Error('LBTC window blocks not found')
      let highBefore = 0n
      let highAfter = 0n
      let lastRate = 0n
      for (const [i, log] of updates.entries()) {
        // an update replaced before its switchTime never takes effect, and the next event's prevVal skips it
        if (i + 1 < updates.length && BigInt(updates[i + 1].args.prevVal) !== BigInt(log.args.newVal)) continue
        const switchTime = Number(log.args.switchTime)
        if (switchTime > endBlock.timestamp) continue
        const ratio = BigInt(log.args.newVal)
        const rate = (10n ** 36n + ratio - 1n) / ratio // same rounding as the oracle's getRate
        lastRate = rate
        if (rate > highAfter) highAfter = rate
        if (Number(log.blockNumber) < fromBlock && switchTime <= startBlock.timestamp && rate > highBefore) highBefore = rate
      }
      // a new oracle behind AssetRouter would stop these logs and silently zero the fee
      if (lastRate !== BigInt(exchangeRateAfter)) throw new Error('LBTC oracle rate does not match getRate')
      feeBearingGain = Number(highAfter - highBefore)
    }

    // holders get the actual rate change; the performance fee was taken before the rate moved
    const supplySideRewards = (Number(totalDeposited) * rateChange) / 1e18
    const performanceFees = (Number(totalDeposited) * feeBearingGain * performanceFeeRate) / (1 - performanceFeeRate) / 1e18

    dailyFees.add(config.token, supplySideRewards, yieldLabel)
    dailySupplySideRevenue.add(config.token, supplySideRewards, yieldLabel)

    // performance fees to protocol
    dailyFees.add(config.token, performanceFees, METRIC.PERFORMANCE_FEES)
    dailyProtocolRevenue.add(config.token, performanceFees, METRIC.PERFORMANCE_FEES)
  }

  return {
    dailyFees,
    dailyUserFees,
    dailyRevenue: dailyProtocolRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  }
}

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  fetch,
  allowNegativeValue: true, // strategy losses lower getRate, so holder yield can be negative
  adapter: chainConfig,
  methodology: {
    Fees:
      'Yield earned on the BTC backing LBTC before the performance fee (Bitcoin staking via Babylon until 13 August 2026, a covered-call options strategy managed by Bitwise from 17 August 2026), plus a fixed 0.0001 LBTC Network Security Fee per BTC withdrawal.',
    UserFees:
      'Users pay a fixed LBTC Network Security Fee per BTC withdrawal.',
    Revenue:
      'Network Security Fees plus a performance fee on yield: 8% of Babylon staking rewards until 13 August 2026, then 20% of strategy gains above the previous high of the LBTC/BTC rate (no fee while below it) from 17 August 2026.',
    ProtocolRevenue:
      'Network Security Fees plus a performance fee on yield: 8% of Babylon staking rewards until 13 August 2026, then 20% of strategy gains above the previous high of the LBTC/BTC rate (no fee while below it) from 17 August 2026.',
    SupplySideRevenue:
      'Yield distributed to LBTC holders through exchange rate appreciation, after the performance fee: 92% of Babylon staking rewards until 13 August 2026; from 17 August 2026, the change in the LBTC/BTC exchange rate from the covered-call strategy, which is 80% of gains above the previous high and all of any recovery below it. Strategy losses show as negative yield.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.STAKING_REWARDS]: 'Yield accruing to LBTC holders via exchange rate appreciation from Bitcoin staking via Babylon protocol, minus performance fee, until 13 August 2026.',
      [METRIC.ASSETS_YIELDS]: 'Yield accruing to LBTC holders via exchange rate appreciation from the Bitwise covered-call options strategy, minus performance fee, from 17 August 2026. Negative when the strategy loses value.',
      [METRIC.PERFORMANCE_FEES]: 'Performance fee on yield: 8% of Babylon staking rewards until 13 August 2026, then 20% of strategy gains above the previous high of the LBTC/BTC rate (no fee while below it) from 17 August 2026.',
      [METRIC.MINT_REDEEM_FEES]: 'Fixed Network Security Fee (0.0001 LBTC) charged for each BTC withdrawal/unstaking.',
    },
    Revenue: {
      [METRIC.PERFORMANCE_FEES]: 'Performance fee on yield: 8% of Babylon staking rewards until 13 August 2026, then 20% of strategy gains above the previous high of the LBTC/BTC rate (no fee while below it) from 17 August 2026.',
      [METRIC.MINT_REDEEM_FEES]: 'Fixed Network Security Fee (0.0001 LBTC) charged for each BTC withdrawal/unstaking.',
    },
    ProtocolRevenue: {
      [METRIC.PERFORMANCE_FEES]: 'Performance fee on yield: 8% of Babylon staking rewards until 13 August 2026, then 20% of strategy gains above the previous high of the LBTC/BTC rate (no fee while below it) from 17 August 2026.',
      [METRIC.MINT_REDEEM_FEES]: 'Fixed Network Security Fee (0.0001 LBTC) charged for each BTC withdrawal/unstaking.',
    },
    SupplySideRevenue: {
      [METRIC.STAKING_REWARDS]: 'Yield accruing to LBTC holders via exchange rate appreciation from Bitcoin staking via Babylon protocol, minus performance fee, until 13 August 2026.',
      [METRIC.ASSETS_YIELDS]: 'Yield accruing to LBTC holders via exchange rate appreciation from the Bitwise covered-call options strategy, minus performance fee, from 17 August 2026. Negative when the strategy loses value.',
    },
  },
}

export default adapter
