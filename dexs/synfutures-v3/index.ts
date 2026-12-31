import { CHAIN } from "../../helpers/chains";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { EXPLOIT_TXS } from "../../helpers/synfutures";

const GATE = "0x208B443983D8BcC8578e9D86Db23FbA547071270";
const OBSERVER = "0xDb166a6E454d2a273Cd50CCD6420703564B2a830";

const abis = {
  getAllInstruments: "function getAllInstruments() view returns (address[])",
  getSetting: "function getSetting(address instrument) view returns (tuple(string symbol, address config, address gate, address market, address quote, uint8 decimals, uint16 initialMarginRatio, uint16 maintenanceMarginRatio, tuple(uint128 minMarginAmount, uint16 tradingFeeRatio, uint16 protocolFeeRatio, uint64 stabilityFeeRatioParam, uint8 qtype, uint128 tip) param))",
  Trade: "event Trade(uint32 indexed expiry, address indexed trader, int256 size, uint256 amount, int256 takenSize, uint256 takenValue, uint256 entryNotional, uint16 feeRatio, uint160 sqrtPX96, uint256 mark)",
  Sweep: "event Sweep(uint32 indexed expiry, address indexed trader, int256 size, int256 takenSize, uint256 takenValue, uint256 entryNotional, uint16 feeRatio, uint160 sqrtPX96, uint256 mark, address operator)",
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  const instruments: string[] = await options.api.call({ target: GATE, abi: abis.getAllInstruments });
  const settings = await options.api.multiCall({ target: OBSERVER, abi: abis.getSetting, calls: instruments });
  const trades = await options.getLogs({ targets: instruments, eventAbi: abis.Trade, flatten: false, onlyArgs: false });
  const sweeps = await options.getLogs({ targets: instruments, eventAbi: abis.Sweep, flatten: false, onlyArgs: false });

  instruments.forEach((_, i) => {
    let notionalWad = 0n;
    for (const { transactionHash, args } of [...trades[i], ...sweeps[i]]) {
      if (EXPLOIT_TXS.has(transactionHash)) continue;
      notionalWad += BigInt(args.entryNotional);
    }
    if (notionalWad === 0n) return;

    const { quote, decimals } = settings[i];
    dailyVolume.add(quote, notionalWad * 10n ** BigInt(decimals) / 10n ** 18n);
  });

  return { dailyVolume };
};

const methodology = {
  Volume: "Notional value of taker fills (market orders and liquidations) on SynFutures V3 instruments, valued in each instrument's quote token.",
};

const fetchBlast = async (): Promise<any> => {
  throw new Error("Blast has no Observer to read instrument quote tokens; refusing to overwrite stored history");
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  adapter: {
    [CHAIN.BASE]: { fetch, start: "2024-06-27" },
    [CHAIN.BLAST]: { fetch: fetchBlast, start: "2024-02-29", deadFrom: "2025-04-11" }, // sunset 2025-04-11
  },
  methodology,
};

export default adapter;
