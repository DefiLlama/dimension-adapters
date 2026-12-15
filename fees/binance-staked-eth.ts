import ADDRESSES from '../helpers/coreAssets.json'
import { CHAIN } from "../helpers/chains";
import { Adapter, FetchOptions, FetchResultV2 } from "../adapters/types";
import { ZeroAddress } from "ethers";
import { METRIC } from '../helpers/metrics';

const WBETH = ADDRESSES.bsc.wBETH
const ETH_ON_BSC = ADDRESSES.bsc.ETH

// rawCommissionFeeRate from
// https://www.binance.com/bapi/earn/v1/public/pos/cftoken/project/getPurchasableProject
// The API only returns the current rate. Each date is the first archived capture showing that value.
const COMMISSION_FROM: [number, number][] = [
  [Date.parse('2026-08-28T00:00:00Z') / 1000, 0.075],
  [Date.parse('2025-10-14T00:00:00Z') / 1000, 0.05],
]

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances()

  const exchangeRateBefore = await options.fromApi.call({
    target: WBETH,
    abi: 'uint256:exchangeRate',
  })
  const exchangeRateAfter = await options.toApi.call({
    target: WBETH,
    abi: 'uint256:exchangeRate',
  })
  const totalSupply = await options.api.call({
    target: WBETH,
    abi: 'uint256:totalSupply',
  })

  // exchangeRate() is Binance's published net rate, so gross it up by the commission at the window start
  const commission = COMMISSION_FROM.find(([from]) => options.startTimestamp >= from)?.[1] ?? 0.1
  const df = totalSupply * (exchangeRateAfter - exchangeRateBefore) / (1 - commission) / 1e18

  let token = options.chain === CHAIN.BSC ? ETH_ON_BSC : ZeroAddress

  dailyFees.add(token, df, METRIC.STAKING_REWARDS)

  const dailyProtocolRevenue = dailyFees.clone(commission, METRIC.PROTOCOL_FEES)
  const dailySupplySideRevenue = dailyFees.clone(1 - commission, METRIC.STAKING_REWARDS)

  return {
    dailyFees,
    dailyRevenue: dailyProtocolRevenue,
    dailyProtocolRevenue,
    dailySupplySideRevenue,
  }
}

// docs from Binance: https://www.binance.com/en/earn/ethereum-staking
// fees data from source: https://defirate.com/staking
const methodology = {
  Fees: "Staking rewards on WBETH before Binance's commission: the WBETH exchange-rate growth paid to holders, grossed up by Binance's published commission rate.",
  Revenue: "Binance's commission on staking rewards: 10% until 2025-10-13, 5% from 2025-10-14, 7.5% from 2026-08-28 (switch dates approximate, from archived copies of Binance's published rate).",
  ProtocolRevenue: "Binance's commission on staking rewards: 10% until 2025-10-13, 5% from 2025-10-14, 7.5% from 2026-08-28 (switch dates approximate, from archived copies of Binance's published rate).",
  SupplySideRevenue: "Staking rewards distributed to WBETH holders: 90% until 2025-10-13, 95% from 2025-10-14, 92.5% from 2026-08-28 (switch dates approximate, from archived copies of Binance's published rate).",
}

const breakdownMethodology = {
  Fees: {
    [METRIC.STAKING_REWARDS]: "Staking rewards on WBETH before Binance's commission, rebuilt from the WBETH exchange-rate growth paid to holders and Binance's published commission rate. Binance's commission on staking rewards: 10% until 2025-10-13, 5% from 2025-10-14, 7.5% from 2026-08-28 (switch dates approximate, from archived copies of Binance's published rate). The rest is distributed to WBETH holders.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "Binance's commission on staking rewards: 10% until 2025-10-13, 5% from 2025-10-14, 7.5% from 2026-08-28 (switch dates approximate, from archived copies of Binance's published rate).",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: "Binance's commission on staking rewards: 10% until 2025-10-13, 5% from 2025-10-14, 7.5% from 2026-08-28 (switch dates approximate, from archived copies of Binance's published rate).",
  },
  SupplySideRevenue: {
    [METRIC.STAKING_REWARDS]: "Staking rewards distributed to WBETH holders: 90% until 2025-10-13, 95% from 2025-10-14, 92.5% from 2026-08-28 (switch dates approximate, from archived copies of Binance's published rate).",
  },
}

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.ETHEREUM, CHAIN.BSC],
  fetch,
  start: '2023-04-20',
  methodology,
  breakdownMethodology,
};

export default adapter;
