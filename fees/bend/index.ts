import { FetchOptions, FetchV2, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { httpGet } from "../../utils/fetchURL";
import { getConfig } from "../../helpers/cache";

const CONFIG = {
  blue: "0x24147243f9c08d835C218Cda1e135f8dFD0517D0",
  start: "2025-10-16",
};

const methodology = {
  Fees: "Total borrow interest paid by borrowers + liquidation bonuses earned by liquidators.",
  SupplySideRevenue: "Total interests are distributed to suppliers/lenders + liquidation bonuses to liquidators.",
  Revenue: "Total interest paid by borrowers and part of performance fees share for Bend protocol.",
  ProtocolRevenue: "Total interest paid by borrowers and part of performance fees share for Bend protocol.",
}

const abi = {
  morphoBlueFunctions: {
    market: "function market(bytes32 input) returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)",
    idToMarketParams: "function idToMarketParams(bytes32 id) view returns (address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)",
    feeRecipient: "function feeRecipient() returns(address feeRecipient)"
  },
  metaMorphoFunctions: {
    withdrawQueueLength: "function withdrawQueueLength() view returns (uint256)",
    withdrawQueue: "function withdrawQueue(uint256 index) view returns (bytes32)",
    asset: "function asset() view returns (address)",
    convertToAssets: "function convertToAssets(uint256 shares) view returns (uint256)"
  },
  morphoBlueEvents: {
    AccrueInterest: "event AccrueInterest(bytes32 indexed id, uint256 prevBorrowRate, uint256 interest, uint256 feeShares)",
    Liquidate: "event Liquidate(bytes32 indexed id,address indexed caller,address indexed borrower,uint256 repaidAssets,uint256 repaidShares,uint256 seizedAssets,uint256 badDebtAssets,uint256 badDebtShares)"
  },
  metaMorphoEvents: {
    Transfer: "event Transfer(address indexed from, address indexed to, uint256 value)"
  }
}

type MorphoMarket = {
  loanAsset: string;
  collateralAsset: string;
  lif: bigint;
  fee: bigint;
};

type MorphoBlueAccrueInterestEvent = {
  token: string | undefined | null;
  interest: bigint;
  feeAmount: bigint;
};

type MorphoBlueLiquidateEvent = {
  token: string | undefined | null; // collateral asset
  lif: bigint;
  seizedAmount: bigint;
};

type PerformanceFee = {
  token: string,
  amount: bigint
}

type BendVault = {
  address: string
}

const BEEP_BEND_VAULTS = "https://beep.berachain.com/v1/bend/vaults";
const BEEP_CLIENT_ID = "defillama.dimension-adapters";
const VAULT_PAGE_SIZE = 300;


const toLowerKey = (id: string) => id.toLowerCase();

const ONE = 10n ** 18n;

const wMul = (x: bigint, y: bigint): bigint => (x * y / ONE);

const ZERO_ADDRESS = '0x' + '0'.repeat(40);

// https://docs.morpho.org/learn/concepts/liquidation/#liquidation-incentive-factor-lif
function _getLIFFromLLTV(lltv: bigint): bigint {
  const B = BigInt(3e17) // 0.3
  const M = BigInt(115e16) // 1.15
  const LIF = BigInt(1e36) / ((B * BigInt(lltv) / BigInt(1e18)) + (BigInt(1e18) - B))
  return LIF > M ? M : LIF
}

// vault list cached through getConfig so a Beep API outage falls back to the last good list
const _getWhitelistedVaults = async (): Promise<string[]> => getConfig('bend/whitelisted-vaults', undefined, {
  fetcher: async () => {
    const vaults: string[] = [];
    for (let page = 1; page <= 20; page++) {
      const params = new URLSearchParams({
        page: String(page),
        perPage: String(VAULT_PAGE_SIZE),
        status: "whitelisted",
      });
      const data = await httpGet(`${BEEP_BEND_VAULTS}?${params}`, {
        headers: { "X-Client-Id": BEEP_CLIENT_ID },
      });
      const items: BendVault[] = data.items || [];
      vaults.push(...items.map((v) => v.address));
      if (items.length === 0 || vaults.length >= data.total) break;
    }
    return vaults;
  },
})

const fetchMarkets = async (options: FetchOptions, ids: string[]): Promise<Record<string, MorphoMarket>> => {
  const marketIds = [...new Set(ids.map(toLowerKey))];
  const [params, infos] = await Promise.all([
    options.api.multiCall({ target: CONFIG.blue, calls: marketIds, abi: abi.morphoBlueFunctions.idToMarketParams }),
    options.api.multiCall({ target: CONFIG.blue, calls: marketIds, abi: abi.morphoBlueFunctions.market }),
  ]);

  const markets: Record<string, MorphoMarket> = {};
  marketIds.forEach((id, idx) => {
    markets[id] = {
      loanAsset: params[idx].loanToken,
      collateralAsset: params[idx].collateralToken,
      lif: _getLIFFromLLTV(BigInt(params[idx].lltv)),
      fee: BigInt(infos[idx].fee),
    };
  });
  return markets;
}

const fetchEvents = async (
  options: FetchOptions
): Promise<{ interests: Array<MorphoBlueAccrueInterestEvent>, liquidations: Array<MorphoBlueLiquidateEvent> }> => {
  const [interestLogs, liquidationLogs] = await Promise.all([
    options.getLogs({ eventAbi: abi.morphoBlueEvents.AccrueInterest, target: CONFIG.blue }),
    options.getLogs({ eventAbi: abi.morphoBlueEvents.Liquidate, target: CONFIG.blue }),
  ]);
  const markets = await fetchMarkets(options, [...interestLogs, ...liquidationLogs].map((log: any) => String(log.id)));

  const interests: Array<MorphoBlueAccrueInterestEvent> = interestLogs.map((log: any) => {
    const market = markets[toLowerKey(String(log.id))];
    const interest = BigInt(log.interest);
    return {
      token: market.loanAsset,
      interest,
      feeAmount: wMul(interest, market.fee),
    };
  });

  const liquidations: Array<MorphoBlueLiquidateEvent> = liquidationLogs.map((log: any) => {
    const market = markets[toLowerKey(String(log.id))];
    return {
      token: market.collateralAsset,
      lif: market.lif,
      seizedAmount: BigInt(log.seizedAssets),
    };
  });

  return { interests, liquidations }
};


const fetchPerformanceFees = async (options: FetchOptions): Promise<Array<PerformanceFee>> => {
  const vaults = await _getWhitelistedVaults();

  const [feeRecipient, underlyingAssets] = await Promise.all(
    [
      options.api.call({
        abi: abi.morphoBlueFunctions.feeRecipient,
        target: CONFIG.blue,
      }),
      options.api.multiCall({
        abi: abi.metaMorphoFunctions.asset,
        calls: vaults,
        permitFailure: true,
      }
      )
    ])

  const padTopic = (addr: string) => '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const transferLogs = vaults.length
    ? await options.getLogs({
        targets: vaults,
        eventAbi: abi.metaMorphoEvents.Transfer,
        topics: [TRANSFER_TOPIC, padTopic(ZERO_ADDRESS), padTopic(feeRecipient)],
        onlyArgs: false,
      })
    : [];

  const sharesByVault = new Map<string, bigint>();
  for (const log of transferLogs) {
    const vault = String(log.address).toLowerCase();
    sharesByVault.set(vault, (sharesByVault.get(vault) ?? 0n) + BigInt(log.args[2]));
  }

  const activeIndices = vaults
    .map((v: string, idx: number) => ({ v, idx, shares: sharesByVault.get(v.toLowerCase()) ?? 0n }))
    .filter(({ shares }) => shares > 0n);

  if (!activeIndices.length) return [];

  const assetAmounts = await options.api.multiCall({
    abi: abi.metaMorphoFunctions.convertToAssets,
    calls: activeIndices.map(({ v, shares }) => ({ target: v, params: [shares.toString()] })),
    permitFailure: true,
  });

  // a vault whose asset() or convertToAssets() call failed is skipped, the rest are still counted
  return activeIndices
    .map(({ idx }, i) => ({ token: underlyingAssets[idx], amount: assetAmounts[i] } as PerformanceFee))
    .filter(({ token, amount }) => token && amount != null);
}

const fetch: FetchV2 = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const { interests, liquidations } = await fetchEvents(options);
  const performanceFees = await fetchPerformanceFees(options)

  for (const event of interests) {
    if (!event.token) continue;

    dailyFees.add(event.token, event.interest, METRIC.BORROW_INTEREST)
    dailySupplySideRevenue.add(event.token, Number(event.interest) - Number(event.feeAmount), METRIC.BORROW_INTEREST)
    dailyRevenue.add(event.token, event.feeAmount, METRIC.BORROW_INTEREST)
  }

  for (const event of liquidations) {
    if (!event.token) continue;

    const repaid = (BigInt(event.seizedAmount) * ONE) / event.lif;
    const bonus = BigInt(event.seizedAmount) - repaid;

    dailyFees.add(event.token, bonus, METRIC.LIQUIDATION_FEES);
    dailySupplySideRevenue.add(event.token, bonus, METRIC.LIQUIDATION_FEES);
  }

  for (const performanceFee of performanceFees) {
    dailyFees.add(performanceFee.token, performanceFee.amount, METRIC.PERFORMANCE_FEES)
    dailyRevenue.add(performanceFee.token, performanceFee.amount, METRIC.PERFORMANCE_FEES)
  }

  return {
    dailyFees: dailyFees,
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology: methodology,
  breakdownMethodology: {
    Fees: {
      [METRIC.BORROW_INTEREST]: 'All interest paid by borrowers from all markets.',
      [METRIC.PERFORMANCE_FEES]: 'Share of interest for Bend protocol paid by Vault curator.',
      [METRIC.LIQUIDATION_FEES]: 'All bonuses earned by liquidators from liquidations.',
    },
    Revenue: {
      [METRIC.BORROW_INTEREST]: 'Share of interest for Bend protocol.',
      [METRIC.PERFORMANCE_FEES]: 'Share of interest for Bend protocol paid by Vault curator.',
    },
    SupplySideRevenue: {
      [METRIC.BORROW_INTEREST]: 'All interests paid are distributedd to vaults suppliers, lenders.',
      [METRIC.LIQUIDATION_FEES]: 'All bonuses earned by liquidators from liquidations.',
    },
    ProtocolRevenue: {
      [METRIC.BORROW_INTEREST]: 'Share of interest for Bend protocol.',
      [METRIC.PERFORMANCE_FEES]: 'Share of interest for Bend protocol paid by Vault curator.',
    },
  },
  fetch: fetch,
  chains: [CHAIN.BERACHAIN],
  start: CONFIG.start,
};

export default adapter;