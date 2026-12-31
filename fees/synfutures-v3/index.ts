import { CHAIN } from "../../helpers/chains";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { EXPLOIT_TXS } from "../../helpers/synfutures";
import { METRIC } from "../../helpers/metrics";

const GATE = "0x208B443983D8BcC8578e9D86Db23FbA547071270";
const OBSERVER = "0xDb166a6E454d2a273Cd50CCD6420703564B2a830";

const abis = {
  getAllInstruments: "function getAllInstruments() view returns (address[])",
  getSetting: "function getSetting(address instrument) view returns (tuple(string symbol, address config, address gate, address market, address quote, uint8 decimals, uint16 initialMarginRatio, uint16 maintenanceMarginRatio, tuple(uint128 minMarginAmount, uint16 tradingFeeRatio, uint16 protocolFeeRatio, uint64 stabilityFeeRatioParam, uint8 qtype, uint128 tip) param))",
  Trade: "event Trade(uint32 indexed expiry, address indexed trader, int256 size, uint256 amount, int256 takenSize, uint256 takenValue, uint256 entryNotional, uint16 feeRatio, uint160 sqrtPX96, uint256 mark)",
  Sweep: "event Sweep(uint32 indexed expiry, address indexed trader, int256 size, int256 takenSize, uint256 takenValue, uint256 entryNotional, uint16 feeRatio, uint160 sqrtPX96, uint256 mark, address operator)",
};

const MAKER_REBATES = "Maker Rebates";

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();

  const instruments: string[] = await options.api.call({ target: GATE, abi: abis.getAllInstruments });
  const settings = await options.api.multiCall({ target: OBSERVER, abi: abis.getSetting, calls: instruments });
  const trades = await options.getLogs({ targets: instruments, eventAbi: abis.Trade, flatten: false, onlyArgs: false });
  const sweeps = await options.getLogs({ targets: instruments, eventAbi: abis.Sweep, flatten: false, onlyArgs: false });

  instruments.forEach((_, i) => {
    let notional = 0n;
    let filledByOrders = 0n;
    for (const { transactionHash, args } of [...trades[i], ...sweeps[i]]) {
      if (EXPLOIT_TXS.has(transactionHash)) continue;
      notional += BigInt(args.entryNotional);
      filledByOrders += BigInt(args.takenValue);
    }
    if (notional === 0n) return;

    const { quote, decimals, param } = settings[i];
    const wadToQuoteFee = (wad: bigint, feeRatioBps: string) => wad * BigInt(feeRatioBps) * 10n ** BigInt(decimals) / 10n ** 22n;
    const tradingFee = wadToQuoteFee(notional, param.tradingFeeRatio);
    const lpFee = wadToQuoteFee(notional - filledByOrders, param.tradingFeeRatio);
    const protocolFee = wadToQuoteFee(notional, param.protocolFeeRatio);

    dailyFees.add(quote, tradingFee, METRIC.TRADING_FEES);
    dailyFees.add(quote, protocolFee, METRIC.PROTOCOL_FEES);
    dailySupplySideRevenue.add(quote, lpFee, METRIC.LP_FEES);
    dailySupplySideRevenue.add(quote, tradingFee - lpFee, MAKER_REBATES);
    dailyRevenue.add(quote, protocolFee, METRIC.PROTOCOL_FEES);
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const methodology = {
  Fees: "Trading fees and protocol fees paid by takers on market orders and liquidation fills.",
  Revenue: "Protocol fees paid by takers, kept by the protocol.",
  ProtocolRevenue: "Protocol fees paid by takers, kept by the protocol.",
  SupplySideRevenue: "Trading fees paid by takers, earned by AMM liquidity providers and by limit order makers whose orders were filled.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Trading fee charged on taker fill notional at the instrument's tradingFeeRatio.",
    [METRIC.PROTOCOL_FEES]: "Protocol fee charged on taker fill notional at the instrument's protocolFeeRatio, on top of the trading fee.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "Protocol fee charged on taker fill notional at the instrument's protocolFeeRatio.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: "Protocol fee charged on taker fill notional at the instrument's protocolFeeRatio.",
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "Trading fee on the part of each fill matched against the AMM, earned by its liquidity providers.",
    [MAKER_REBATES]: "Trading fee on the part of each fill matched against resting limit orders, earned by those makers.",
  },
};

const fetchBlast = async (): Promise<any> => {
  throw new Error("Blast has no Observer to read instrument settings; refusing to overwrite stored history");
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.BASE]: { fetch, start: "2024-06-27" },
    [CHAIN.BLAST]: { fetch: fetchBlast, start: "2024-02-27", deadFrom: "2025-04-11" }, // sunset 2025-04-11
  },
  methodology,
  breakdownMethodology,
};

export default adapter;
