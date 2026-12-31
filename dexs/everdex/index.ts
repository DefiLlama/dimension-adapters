import ADDRESSES from '../../helpers/coreAssets.json'
import { Balances } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { addOneToken } from "../../helpers/prices";

const EVERDEX_V2_FACTORY = "0x19f21b0AB98EC10d734E314356Ad562ae349177d";
const abis = {
  allPairsLength: "uint256:allPairsLength",
  allPairs: "function allPairs(uint256) view returns (address)",
  v2SwapEvent: "event Swap(address indexed sender, uint amount0In, uint amount1In, uint amount0Out, uint amount1Out, address indexed to)",
  tokenExchangeEvent: "event TokenExchange(address indexed buyer, int128 sold_id, uint256 tokens_sold, int128 bought_id, uint256 tokens_bought)",
  getFeeRateNumerator: "function getFeeRateNumerator(address) view returns (uint256)",
  getFeeRateDenominator: "function getFeeRateDenominator(address) view returns (uint256)",
  getProtocolFeeRate: "function getProtocolFeeRate(address) view returns (uint256)",
  stableFee: "uint256:fee",
  stableAdminFee: "uint256:admin_fee",
};

// The bfc: prices of these tokens are missing on many days, their coingecko prices are not.
const COINGECKO_PRICED_TOKENS = [
  { address: ADDRESSES.bfc.WBFC, cgId: "bifrost", decimals: 18 },
  { address: ADDRESSES.bfc.UnifiedUSDC, cgId: "usd-coin", decimals: 6 },
];

// Source: Everdex official pool API marks these direct deployments as CURVE_STABLE_SWAP.
const STABLE_SWAP_POOLS = {
  BTC_USD_USDC: {
    address: "0x840cf4522ed96cbbeb0924672ea170456eea3a4c",
    tokens: [
      ADDRESSES.bfc.BitcoinUSD, // BTCUSD
      ADDRESSES.bfc.UnifiedUSDC, // USDC
    ],
  },
  ST_BFC_WBFC: {
    address: "0x7fd303fca8c485955700ca7b5f71068878e8edba",
    tokens: [
      "0xeff8378c6419b50c9d87f749f6852d96d4cc5ae4", // stBFC
      ADDRESSES.bfc.WBFC, // WBFC
    ],
  },
  DAI_USDC_USDT: {
    address: "0xa455434802d8b530c77d2b7547ef93c798896581",
    tokens: [
      ADDRESSES.bfc.UnifiedDAI, // DAI
      ADDRESSES.bfc.UnifiedUSDC, // USDC
      ADDRESSES.bfc.UnifiedUSDT, // USDT
    ],
  },
};

type Swap = { tokens: string[], amounts: number[], feeRate: number, protocolFeeRate: number };

const addSwapValue = (balances: Balances, { tokens, amounts }: Swap, ratio: number, label?: string) => {
  for (const { address, cgId, decimals } of COINGECKO_PRICED_TOKENS) {
    const index = tokens.findIndex((token) => token.toLowerCase() === address.toLowerCase());
    if (index > -1) return balances.addCGToken(cgId, amounts[index] * ratio / 10 ** decimals, label);
  }
  addOneToken({ balances, token0: tokens[0], token1: tokens[1], amount0: amounts[0] * ratio, amount1: amounts[1] * ratio, label });
};

const getSwapLogsByPool = async ({ getLogs }: FetchOptions, eventAbi: string, pools: string[]) => {
  const logs = await getLogs({ noTarget: true, eventAbi, onlyArgs: false });
  return pools
    .map((pool) => ({ pool, logs: logs.filter((log: any) => log.address.toLowerCase() === pool.toLowerCase()) }))
    .filter(({ logs }) => logs.length);
};

const getV2Swaps = async (options: FetchOptions): Promise<Swap[]> => {
  const { api } = options;
  const pairs = await api.fetchList({ target: EVERDEX_V2_FACTORY, lengthAbi: abis.allPairsLength, itemAbi: abis.allPairs });
  const activePairs = await getSwapLogsByPool(options, abis.v2SwapEvent, pairs);
  const calls = activePairs.map(({ pool }) => pool);

  const [token0s, token1s, feeNumerators, feeDenominators, protocolFeeRates] = await Promise.all([
    api.multiCall({ abi: "address:token0", calls }),
    api.multiCall({ abi: "address:token1", calls }),
    api.multiCall({ target: EVERDEX_V2_FACTORY, abi: abis.getFeeRateNumerator, calls }),
    api.multiCall({ target: EVERDEX_V2_FACTORY, abi: abis.getFeeRateDenominator, calls }),
    api.multiCall({ target: EVERDEX_V2_FACTORY, abi: abis.getProtocolFeeRate, calls }),
  ]);

  return activePairs.flatMap(({ logs }, i) => logs.map(({ args }: any) => ({
    tokens: [token0s[i], token1s[i]],
    amounts: [Number(args.amount0In) + Number(args.amount0Out), Number(args.amount1In) + Number(args.amount1Out)],
    feeRate: Number(feeNumerators[i]) / Number(feeDenominators[i]),
    protocolFeeRate: Number(protocolFeeRates[i]) / Number(feeDenominators[i]),
  })));
};

const getStableSwaps = async (options: FetchOptions): Promise<Swap[]> => {
  const { api } = options;
  const pools = Object.values(STABLE_SWAP_POOLS);
  const activePools = await getSwapLogsByPool(options, abis.tokenExchangeEvent, pools.map(({ address }) => address));
  const calls = activePools.map(({ pool }) => pool);

  const [fees, adminFees] = await Promise.all([
    api.multiCall({ abi: abis.stableFee, calls }),
    api.multiCall({ abi: abis.stableAdminFee, calls }),
  ]);

  return activePools.flatMap(({ pool, logs }, i) => {
    const { tokens } = pools.find(({ address }) => address === pool)!;
    const feeRate = Number(fees[i]) / 1e10;
    return logs.map(({ args }: any) => ({
      tokens: [tokens[Number(args.sold_id)], tokens[Number(args.bought_id)]],
      amounts: [Number(args.tokens_sold), Number(args.tokens_bought)],
      feeRate,
      protocolFeeRate: feeRate * Number(adminFees[i]) / 1e10,
    }));
  });
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const swaps = (await Promise.all([getV2Swaps(options), getStableSwaps(options)])).flat();

  swaps.forEach((swap) => {
    addSwapValue(dailyVolume, swap, 1);
    addSwapValue(dailyFees, swap, swap.feeRate, "Swap Fees");
    addSwapValue(dailyProtocolRevenue, swap, swap.protocolFeeRate, "Swap Fees to Protocol");
    addSwapValue(dailySupplySideRevenue, swap, swap.feeRate - swap.protocolFeeRate, "Swap Fees to LPs");
  });

  return { dailyVolume, dailyFees, dailyRevenue: dailyProtocolRevenue, dailyProtocolRevenue, dailySupplySideRevenue };
};

const methodology = {
  Volume: "All swaps through Everdex V2 pairs and stable swap pools.",
  Fees: "Total swap fees paid by traders.",
  Revenue: "Protocol share of swap fees.",
  ProtocolRevenue: "Protocol share of swap fees.",
  SupplySideRevenue: "Swap fees earned by liquidity providers.",
};

const breakdownMethodology = {
  Fees: {
    "Swap Fees": "Total fees paid on swaps.",
  },
  Revenue: {
    "Swap Fees to Protocol": "Fees kept by the protocol.",
  },
  ProtocolRevenue: {
    "Swap Fees to Protocol": "Fees kept by the protocol.",
  },
  SupplySideRevenue: {
    "Swap Fees to LPs": "Fees paid to liquidity providers.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  start: "2024-04-17",
  chains: [CHAIN.BFC],
  methodology,
  breakdownMethodology,
};

export default adapter;
