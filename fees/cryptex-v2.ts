import { Adapter, FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

const products: string[] = [
  '0x4243b34374cfb0a12f184b92f52035d03d4f7056', // TCAP
  '0x1cd33f4e6edeee8263aa07924c2760cf2ec8aad0', // TCAP
];


const make_closed_event = 'event MakeClosed(address indexed account,uint256 version,uint256 amount)'
const make_opened_event = 'event MakeOpened(address indexed account,uint256 version,uint256 amount)'

const take_closed_event = 'event TakeClosed(address indexed account,uint256 version,uint256 amount)'
const take_opened_event = 'event TakeOpened(address indexed account,uint256 version,uint256 amount)'


const abis: any = {
  "makerFee": "uint256:makerFee",
  "takerFee": "uint256:takerFee",
  "atVersion": "function atVersion(uint256 oracleVersion) view returns ((uint256 version, uint256 timestamp, int256 price))"
}
type IPrice = {
  [s: string]: number;
}

const fetch = async ({ getLogs, api, createBalances }: FetchOptions) => {
  const dailyFees = createBalances();

  const [makeClosed, makeOpened, takeClosed, takeOpened, makerFees, takerFees] = await Promise.all([
    getLogs({ targets: products, eventAbi: make_closed_event, flatten: false }),
    getLogs({ targets: products, eventAbi: make_opened_event, flatten: false }),
    getLogs({ targets: products, eventAbi: take_closed_event, flatten: false }),
    getLogs({ targets: products, eventAbi: take_opened_event, flatten: false }),
    api.multiCall({ abi: abis.makerFee, calls: products, permitFailure: true }),
    api.multiCall({ abi: abis.takerFee, calls: products, permitFailure: true }),
  ]);

  const allLogs = [...makeClosed.flat(), ...makeOpened.flat(), ...takeClosed.flat(), ...takeOpened.flat()];
  if (!allLogs.length) return { dailyFees, dailyRevenue: dailyFees.clone() };

  const versions = [...new Set(allLogs.map((e: any) => Number(e.version)))];
  const price_ = await api.multiCall({ abi: abis.atVersion, target: products[0], calls: versions, permitFailure: true });
  const _prices: IPrice = {};
  price_.forEach((e: any, i: number) => {
    // a failed read leaves that version unpriced, so only its logs are skipped below
    if (!e) return;
    _prices[String(versions[i])] = Number(e.price.toString().replace('-', '')) / 10 ** 18;
  });

  products.forEach((_, idx) => {
    // a failed fee read skips only this product
    if (makerFees[idx] == null || takerFees[idx] == null) return;
    const maker_logs = [...makeClosed[idx], ...makeOpened[idx]];
    const taker_logs = [...takeClosed[idx], ...takeOpened[idx]];
    const makerFee = makerFees[idx].toString();
    const takerFee = takerFees[idx].toString();

    maker_logs.forEach((value: any) => {
      const price = _prices[String(value!.version)];
      if (price === undefined) return;
      dailyFees.addUSDValue(value.amount.toString() * price * makerFee / 1e36, METRIC.TRADING_FEES);
    });

    taker_logs.forEach((value: any) => {
      const price = _prices[String(value!.version)];
      if (price === undefined) return;
      dailyFees.addUSDValue(value.amount.toString() * price * takerFee / 1e36, METRIC.TRADING_FEES);
    });
  });

  return { dailyFees, dailyRevenue: dailyFees.clone() };
}

const adapter: Adapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: '2023-05-20',
  breakdownMethodology: {
    Fees: {
      [METRIC.TRADING_FEES]: 'Fees charged on maker and taker orders when opening or closing TCAP perpetual product contracts, calculated as position size multiplied by the oracle price and the maker/taker fee rate.',
    },
  },
}

export default adapter;
