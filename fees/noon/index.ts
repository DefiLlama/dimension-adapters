import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { queryAllium } from "../../helpers/allium";
import { getCheckpointBeforeWindow, graphqlCall } from "../../helpers/sui";
import { blockAtOrAfter, starknetCall } from "../../helpers/starknet";
import * as sdk from "@defillama/sdk";

// sUSN is an ERC4626 vault over USN on Ethereum. Shares bridged out (Hyperlane, LayerZero) are locked in the sUSN
// contract itself (sUSN.balanceOf(sUSN)) and minted on the destination chain. Each chain counts only the shares it
// hosts: Ethereum counts totalSupply minus the locked shares, each spoke counts its own supply. All chains use the
// Ethereum sUSN:USN rate change.
const SUSN: Record<string, string> = {
  [CHAIN.ETHEREUM]: "0xE24a3DC889621612422A64E6388927901608B91D",
  [CHAIN.BASE]: "0x34a2798D47b238A7CbA9D87D49618DEE6C4D999F",
  [CHAIN.BERACHAIN]: "0xdA67B4284609d2d48e5d10cfAc411572727dc1eD",
  [CHAIN.CITREA]: "0xdA67B4284609d2d48e5d10cfAc411572727dc1eD",
  [CHAIN.HYPERLIQUID]: "0x34a2798D47b238A7CbA9D87D49618DEE6C4D999F",
  // [CHAIN.SOPHON]: "0xb87dbe27db932bacaaa96478443b6519d52c5004", // Sophon chain halted 2026-11-30, no RPC left
  [CHAIN.ERA]: "0xB6a09d426861c63722Aa0b333a9cE5d5a9B04c4f",
  [CHAIN.TAC]: "0x5Ced7F73B76A555CCB372cc0F0137bEc5665F81E"
};

// sUSN on Starknet (Cairo 1 ERC20, 18 decimals, `total_supply` returns a u256 as [low, high])
const SUSN_STARKNET = "0x02411565ef1a14decfbe83d2e987cced918cd752508a3d9c55deb67148d14d17";
const STARKNET_TOTAL_SUPPLY_SELECTOR = "0x1557182e4359a1f0c6301278e8f5b35a776ab58d39892581e357578fb287836";

// sUSN on Sui (6 decimals): LayerZero OFT object OFT<0x0a672389b7b73df60d40666ac9545433d59d3128086b9e3a425a66bbffdf4dc5::susn::SUSN>,
// supply at fields.treasury.treasury_cap.total_supply.value.
const SUSN_SUI_OFT = "0xab496ed0068cba592901b15cf0192ad366c2634fae3a75eb9632cfa5bdaf567e";

// sUSN on Solana: Hyperlane synthetic Token-2022 mint, 9 decimals
const SUSN_SOLANA = "6SSMUrBr9GEBsvQeHGKmC8eNXj4e6BAHBfBrycWi5AzL";
const SUSN_SOLANA_START = "2026-10-30";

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

async function getSolanaSupply(endTimestamp: number): Promise<bigint> {
  const [row] = await queryAllium(`
    WITH latest AS (
      SELECT raw_balance_str FROM solana.assets.balances
      WHERE mint = '${SUSN_SOLANA}'
        AND block_timestamp >= '${SUSN_SOLANA_START}'
        AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp})
      QUALIFY ROW_NUMBER() OVER (PARTITION BY token_account ORDER BY block_slot DESC, txn_index DESC) = 1
    )
    SELECT
      EXISTS (SELECT 1 FROM solana.assets.balances
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp + 900})) AS indexed,
      COALESCE(SUM(raw_balance_str::NUMBER(38, 0)), 0)::VARCHAR AS supply_raw
    FROM latest
  `);
  if (!row?.indexed) throw new Error(`noon: Allium has not indexed Solana past ${new Date(endTimestamp * 1e3).toISOString()} yet`);
  return BigInt(row.supply_raw) * 10n ** 9n; // 9 -> 18 decimals
}

// sUSN shares hosted on the chain at the end of the window, 18 decimals
async function getSupply(options: FetchOptions): Promise<bigint> {
  switch (options.chain) {
    case CHAIN.ETHEREUM: {
      const [totalSupply, lockedForBridging] = await Promise.all([
        options.api.call({ abi: "uint256:totalSupply", target: SUSN[CHAIN.ETHEREUM] }),
        options.api.call({ abi: "erc20:balanceOf", target: SUSN[CHAIN.ETHEREUM], params: [SUSN[CHAIN.ETHEREUM]] }),
      ]);
      return BigInt(totalSupply) - BigInt(lockedForBridging);
    }
    case CHAIN.STARKNET: {
      const block = await blockAtOrAfter(options.endTimestamp) - 1;
      const [low, high] = await starknetCall("starknet_call", [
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
    case CHAIN.SOLANA:
      return getSolanaSupply(options.endTimestamp);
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
  version: 1, // Allium Solana balances lag 10-40 min, so hourly v2 runs would throw most hours
  allowNegativeValue: true, // strategy losses flow through sUSN exchange-rate depreciation
  dependencies: [Dependencies.ALLIUM],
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
    [CHAIN.CITREA]: {
      fetch,
      start: '2026-07-25', // first sUSN minted on Citrea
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
    [CHAIN.SOLANA]: {
      fetch,
      start: SUSN_SOLANA_START, // first sUSN minted on Solana
    },
    // Sophon chain halted 2026-11-30 at block 29687455 and has no RPC left
    // [CHAIN.SOPHON]: {
    //   fetch,
    //   start: '2025-04-16',
    // },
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
