import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// current clearinghouse and the one it replaced on 2026-12-12, both in stratos.cash's app config
const CLEARINGHOUSES = ["0xa03F9BC9Dc818d80470cD7683E7E83fA05D2B3Ae", "0x36ed60Df0D038fbE54De9aFaaB29C91CA3a9c9Ab"];

const OPENED = "event Opened(uint256 indexed id, address indexed account, uint32 indexed market, bool long, uint256 notional, uint256 collateral, uint256 price, uint256 subaccount, bool knockOut)";
const CLOSED = "event Closed(uint256 indexed id, address indexed account, uint32 indexed market, int256 pnl, uint256 fee, uint256 price, uint256 notional, uint256 fraction, uint256 paid)";
const ACCOUNT_LIQUIDATED = "event AccountLiquidated(address indexed account, uint256 indexed sub, address indexed liquidator, uint256 fraction, int256 equity, uint256 maintenance, uint256 fee)";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const [opened, closed, accountLiquidations] = await Promise.all([
    options.getLogs({ targets: CLEARINGHOUSES, eventAbi: OPENED }),
    options.getLogs({ targets: CLEARINGHOUSES, eventAbi: CLOSED, onlyArgs: false }),
    options.getLogs({ targets: CLEARINGHOUSES, eventAbi: ACCOUNT_LIQUIDATED, onlyArgs: false }),
  ]);

  // a cross-margin liquidation closes a slice of each position with a Closed event in the same tx
  const liquidationTxs = new Set(accountLiquidations.map((l: any) => l.transactionHash.toLowerCase()));

  for (const l of opened) dailyVolume.add(ADDRESSES.robinhood.USDG, l.notional);
  for (const l of closed) {
    if (liquidationTxs.has(l.transactionHash.toLowerCase())) continue;
    dailyVolume.add(ADDRESSES.robinhood.USDG, l.args.notional);
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-25",
  methodology: {
    Volume: "Notional of every position opened and every position closed (fully or in part) by traders on Stratos, each trade against the pool counted once. Liquidations are not counted.",
  },
};

export default adapter;
