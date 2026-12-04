import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { getEnv } from "../../helpers/env";
import { getCheckpointBeforeWindow, graphqlCall } from "../../helpers/sui";
import { httpPost } from "../../utils/fetchURL";
import * as sdk from "@defillama/sdk";

// sUSN is an ERC4626 vault over USN on Ethereum. Shares bridged out are locked in the sUSN contract itself
// (sUSN.balanceOf(sUSN) is the lockbox) and minted on the destination chain. Each chain counts only the shares it
// hosts: Ethereum counts totalSupply minus the lockbox, each spoke counts its own supply. All chains use the
// Ethereum sUSN:USN rate change.
// sUSN EVM token addresses
const SUSN: Record<string, string> = {
  [CHAIN.ETHEREUM]: "0xE24a3DC889621612422A64E6388927901608B91D",
  [CHAIN.BASE]: "0x34a2798D47b238A7CbA9D87D49618DEE6C4D999F",
  [CHAIN.BERACHAIN]: "0xdA67B4284609d2d48e5d10cfAc411572727dc1eD",
  [CHAIN.HYPERLIQUID]: "0x34a2798D47b238A7CbA9D87D49618DEE6C4D999F",
  [CHAIN.SOPHON]: "0xb87dbe27db932bacaaa96478443b6519d52c5004",
  [CHAIN.ERA]: "0xB6a09d426861c63722Aa0b333a9cE5d5a9B04c4f",
  [CHAIN.TAC]: "0x5Ced7F73B76A555CCB372cc0F0137bEc5665F81E"
};

// sUSN on Starknet (Cairo 1 ERC20, 18 decimals, `total_supply` returns a u256 as [low, high])
const SUSN_STARKNET = "0x02411565ef1a14decfbe83d2e987cced918cd752508a3d9c55deb67148d14d17";
const STARKNET_TOTAL_SUPPLY_SELECTOR = "0x1557182e4359a1f0c6301278e8f5b35a776ab58d39892581e357578fb287836";

// sUSN on Sui (6 decimals): LayerZero OFT object OFT<0x0a672389b7b73df60d40666ac9545433d59d3128086b9e3a425a66bbffdf4dc5::susn::SUSN>,
// supply at fields.treasury.treasury_cap.total_supply.value. Object created 2026-06-15.
const SUSN_SUI_OFT = "0xab496ed0068cba592901b15cf0192ad366c2634fae3a75eb9632cfa5bdaf567e";

// Underlying USN stablecoin token on Ethereum (18 decimals, USD pegged)
const USN_ETHEREUM = "0xdA67B4284609d2d48e5d10cfAc411572727dc1eD";

// Official Beethoven/Balancer-style rate provider returning sUSN:USN exchange rate (18 decimals)
const SUSN_RATE_PROVIDER = "0x3A89f87EA1D5B9fd0FEde73b5098678190D2EEaa";

// Every chain reads the same Ethereum rate at the same window edges, so share one read per timestamp.
const rateCache = new Map<number, Promise<bigint>>();
function getRateAt(timestamp: number): Promise<bigint> {
  if (!rateCache.has(timestamp)) {
    const rate = (async () => {
      const api = new sdk.ChainApi({ chain: CHAIN.ETHEREUM, timestamp });
      await api.getBlock();
      return BigInt(await api.call({ abi: "uint256:getRate", target: SUSN_RATE_PROVIDER }));
    })();
    rate.catch(() => rateCache.delete(timestamp)); // do not cache a failed read
    rateCache.set(timestamp, rate);
  }
  return rateCache.get(timestamp)!;
}

async function starknetRpc(method: string, params: any) {
  const payload = { jsonrpc: "2.0", id: 1, method, params };
  let lastError: unknown;
  for (const endpoint of [getEnv("STARKNET_RPC"), "https://starknet-rpc.publicnode.com"]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await httpPost(endpoint, payload);
        if (response.error) throw new Error(JSON.stringify(response.error));
        return response.result;
      } catch (error) { lastError = error; }
    }
  }
  throw new Error(`noon: Starknet ${method} failed: ${lastError}`);
}

const starknetBlockTimestamps = new Map<number, number>();
async function starknetBlockTimestamp(height: number): Promise<number> {
  if (!starknetBlockTimestamps.has(height)) {
    const block = await starknetRpc("starknet_getBlockWithTxHashes", [{ block_number: height }]);
    starknetBlockTimestamps.set(height, block.timestamp);
  }
  return starknetBlockTimestamps.get(height)!;
}

// Last Starknet block strictly before `timestamp` (Starknet has no timestamp-to-block RPC and getBlock excludes it).
async function starknetBlockBefore(timestamp: number): Promise<number> {
  let low = 0;
  let high = Number(await starknetRpc("starknet_blockNumber", [])) + 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (await starknetBlockTimestamp(mid) < timestamp) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

// sUSN shares hosted on the chain at the end of the window, 18 decimals
async function getSupply(options: FetchOptions): Promise<bigint> {
  switch (options.chain) {
    case CHAIN.ETHEREUM: {
      const [totalSupply, lockbox] = await Promise.all([
        options.api.call({ abi: "uint256:totalSupply", target: SUSN[CHAIN.ETHEREUM] }),
        options.api.call({ abi: "erc20:balanceOf", target: SUSN[CHAIN.ETHEREUM], params: [SUSN[CHAIN.ETHEREUM]] }),
      ]);
      // shares locked for bridging are counted on the chain where they were minted
      return BigInt(totalSupply) - BigInt(lockbox);
    }
    case CHAIN.STARKNET: {
      const block = await starknetBlockBefore(options.endTimestamp);
      const [low, high] = await starknetRpc("starknet_call", [
        { contract_address: SUSN_STARKNET, entry_point_selector: STARKNET_TOTAL_SUPPLY_SELECTOR, calldata: [] },
        { block_number: block },
      ]);
      return BigInt(low) + (BigInt(high) << 128n);
    }
    case CHAIN.SUI: {
      const { sequenceNumber } = await getCheckpointBeforeWindow(options.endTimestamp);
      const { object } = await graphqlCall(`{ object(address: "${SUSN_SUI_OFT}", atCheckpoint: ${sequenceNumber}) { asMoveObject { contents { json } } } }`);
      const supply = object?.asMoveObject?.contents?.json?.treasury?.treasury_cap?.total_supply?.value;
      if (supply === undefined) throw new Error(`noon: no sUSN OFT supply on Sui at checkpoint ${sequenceNumber}`);
      return BigInt(supply) * 10n ** 12n; // 6 -> 18 decimals
    }
    default: {
      const totalSupply = await options.api.call({ abi: "uint256:totalSupply", target: SUSN[options.chain] });
      return BigInt(totalSupply);
    }
  }
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [rateTodayBn, rateYesterdayBn, totalSupplyBn] = await Promise.all([
    getRateAt(options.toTimestamp),
    getRateAt(options.fromTimestamp),
    getSupply(options),
  ]);

  const rateDelta = rateTodayBn - rateYesterdayBn;

  if (rateDelta !== 0n) {
    // Protocol return distribution (docs.noon.capital/noon-the-details/return-distribution):
    // - 80% of net returns accrue to sUSN depositors via exchange rate appreciation (Supply-Side Revenue)
    // - 20% protocol performance fee is retained: 10% Insurance Fund + 10% Operations Fund (Protocol Revenue)
    //
    // netYield = (totalSupply * rateDelta) / 10^18
    // grossYield = netYield / 0.80 = (netYield * 5) / 4
    // protocolRevenue = grossYield - netYield = grossYield * 0.20
    const netYield = (totalSupplyBn * rateDelta) / 10n ** 18n;
    const grossYield = (netYield * 5n) / 4n;
    const protocolRevenue = grossYield - netYield;

    // USN is USD-pegged (token: USN_ETHEREUM); addUSDValue works on all chains where ethereum: pricing does not
    const netYieldUsd = Number(netYield) / 1e18;
    const protocolRevenueUsd = Number(protocolRevenue) / 1e18;

    dailySupplySideRevenue.addUSDValue(netYieldUsd, METRIC.ASSETS_YIELDS);
    dailyRevenue.addUSDValue(protocolRevenueUsd, METRIC.PERFORMANCE_FEES);
    dailyFees.addUSDValue(netYieldUsd, METRIC.ASSETS_YIELDS);
    dailyFees.addUSDValue(protocolRevenueUsd, METRIC.PERFORMANCE_FEES);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
    // Explicit 0: Protocol revenue is retained in Insurance & Operations funds.
    // Surplus insurance funds buy back $NOON only after a 12-month seasoning period.
    dailyHoldersRevenue: 0,
  };
};

const methodology = {
  Fees: "Total gross returns generated across Noon investment strategies (T-Bills, Private Credit, DeFi lending, funding rate arbitrage).",
  SupplySideRevenue: "80% of protocol returns distributed to sUSN holders through daily exchange rate appreciation.",
  Revenue: "20% performance fee retained by the protocol (split between 10% Insurance Fund and 10% Operations Fund).",
  ProtocolRevenue: "All protocol revenue is retained by the Operations and Insurance funds.",
  HoldersRevenue: "No direct distributions to NOON token holders (insurance surplus buybacks occur after 12-month seasoning).",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.ASSETS_YIELDS]: "Net returns generated across Noon investment strategies distributed to sUSN depositors.",
    [METRIC.PERFORMANCE_FEES]: "20% protocol performance fee allocated to Operations Fund and Insurance Fund.",
  },
  Revenue: {
    [METRIC.PERFORMANCE_FEES]: "20% protocol performance fee allocated to Operations Fund and Insurance Fund.",
  },
  ProtocolRevenue: {
    [METRIC.PERFORMANCE_FEES]: "20% protocol performance fee allocated to Operations Fund and Insurance Fund.",
  },
  SupplySideRevenue: {
    [METRIC.ASSETS_YIELDS]: "80% of returns accruing to sUSN stakers via share price appreciation.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  allowNegativeValue: true, // strategy losses flow through sUSN exchange-rate depreciation
  methodology,
  breakdownMethodology,
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch,
      start: '2025-04-16', // Noon protocol mainnet launch
    },
    [CHAIN.BASE]: {
      fetch,
      start: '2026-05-28', // first sUSN minted on Base
    },
    [CHAIN.BERACHAIN]: {
      fetch,
      start: '2026-06-04', // first sUSN minted on Berachain
    },
    [CHAIN.HYPERLIQUID]: {
      fetch,
      start: '2026-04-03', // first sUSN minted on HyperEVM
    },
    [CHAIN.STARKNET]: {
      fetch,
      start: '2025-09-23', // first sUSN minted on Starknet (block 2375290)
    },
    [CHAIN.SUI]: {
      fetch,
      start: '2026-07-03', // first sUSN minted on Sui
    },
    [CHAIN.SOPHON]: {
      fetch,
      start: '2025-04-16', // Sophon deployment
      deadFrom: '2026-11-30', // Sophon chain halted at block 29687455
    },
    [CHAIN.ERA]: {
      fetch,
      start: '2025-04-16', // ZKsync Era deployment
      deadFrom: '2026-12-04', // Noon ZKsync Era deployment no longer active
    },
    [CHAIN.TAC]: {
      fetch,
      start: '2025-07-12', // TAC deployment
      deadFrom: '2026-12-04', // Noon TAC deployment deprecated
    },
  },
};

export default adapter;
