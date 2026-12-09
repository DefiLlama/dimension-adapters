import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { addOneToken } from "../helpers/prices";

// Only pool of the PulseX StableSwap factory 0x10E2fa0A0C699c84Fc15ec7d4F6543c4fdF97fA0 (pairLength = 1)
const POOL = '0xE3acFA6C40d53C3faf2aa62D0a715C737071511c'
const COINS = [ADDRESSES.pulse.USDT, ADDRESSES.pulse.USDC, ADDRESSES.pulse.DAI]

// PulseX fee split: 85.61% of the admin fee buys and burns PLSX, the rest goes to the team address
const HOLDERS_SHARE = 0.8561

const abi = {
  fee: 'uint256:fee',
  adminFee: 'uint256:admin_fee',
  feeDenominator: 'uint256:FEE_DENOMINATOR',
  tokenExchange: 'event TokenExchange(address indexed buyer, uint256 sold_id, uint256 tokens_sold, uint256 bought_id, uint256 tokens_bought)',
}

const fetch = async (options: FetchOptions) => {
  const { api, getLogs, createBalances, chain } = options
  const [fee, adminFee, denominator] = await Promise.all([
    api.call({ target: POOL, abi: abi.fee }),
    api.call({ target: POOL, abi: abi.adminFee }),
    api.call({ target: POOL, abi: abi.feeDenominator }),
  ])
  const feeRate = Number(fee) / Number(denominator)
  const adminRate = Number(adminFee) / Number(denominator)

  const dailyVolume = createBalances()
  const dailyFees = createBalances()
  const dailyRevenue = createBalances()
  const dailyProtocolRevenue = createBalances()
  const dailyHoldersRevenue = createBalances()
  const dailySupplySideRevenue = createBalances()

  const logs = await getLogs({ target: POOL, eventAbi: abi.tokenExchange })
  logs.forEach((log: any) => {
    const soldToken = COINS[Number(log.sold_id)]
    const boughtToken = COINS[Number(log.bought_id)]
    addOneToken({ chain, balances: dailyVolume, token0: soldToken, amount0: log.tokens_sold, token1: boughtToken, amount1: log.tokens_bought })

    // the fee is taken out of the bought token, so tokens_bought is already net of it
    const feeAmount = Number(log.tokens_bought) * feeRate / (1 - feeRate)
    const revenue = feeAmount * adminRate
    dailyFees.add(boughtToken, feeAmount, 'Token Swap Fees')
    dailyRevenue.add(boughtToken, revenue, 'Protocol fees')
    dailyHoldersRevenue.add(boughtToken, revenue * HOLDERS_SHARE, 'PLSX buy and burn')
    dailyProtocolRevenue.add(boughtToken, revenue * (1 - HOLDERS_SHARE), 'Protocol fees')
    dailySupplySideRevenue.add(boughtToken, feeAmount - revenue, 'LP fees')
  })

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.PULSECHAIN],
  start: '2024-09-13',
  methodology: {
    Volume: 'Swap volume of the PulseX StableSwap USDT/USDC/DAI pool.',
    Fees: 'Traders pay the pool fee on every swap, read on chain from fee()/FEE_DENOMINATOR() (currently 0.04%).',
    UserFees: 'Traders pay the pool fee on every swap.',
    Revenue: 'The admin fee share of the swap fee, read on chain from admin_fee()/FEE_DENOMINATOR() (currently 50%).',
    ProtocolRevenue: '14.39% of the admin fee share, kept by the protocol.',
    HoldersRevenue: '85.61% of the admin fee share, used to buy and burn PLSX.',
    SupplySideRevenue: 'The rest of the swap fee, kept by the liquidity providers.',
  },
  breakdownMethodology: {
    Fees: { 'Token Swap Fees': 'Swap fees charged at the pool fee rate.' },
    UserFees: { 'Token Swap Fees': 'Swap fees paid by traders.' },
    Revenue: { 'Protocol fees': 'Admin fee share of the swap fee.' },
    ProtocolRevenue: { 'Protocol fees': '14.39% of the admin fee share, kept by the protocol.' },
    HoldersRevenue: { 'PLSX buy and burn': '85.61% of the admin fee share, used to buy and burn PLSX.' },
    SupplySideRevenue: { 'LP fees': 'Swap fees kept by the liquidity providers.' },
  },
};

export default adapter;
