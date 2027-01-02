import ADDRESSES from '../../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { formatAddress } from "../../utils/utils";

// PLSNODE Aggregator (PulseAggregator v1), deployed on PulseChain at block 28,380,466 (23 Dec 2026).
// Source verified on Sourcify: https://sourcify.dev/server/v2/contract/369/0xE15C8bf9E2061086f61e3DDf5564E6290BDdE819
const AGGREGATOR = "0xE15C8bf9E2061086f61e3DDf5564E6290BDdE819";

// Native PLS is the zero address in the event: priced as WPLS.
const WPLS = ADDRESSES.pulse.WPLS;

const SWAPPED_EVENT =
  "event Swapped(address indexed sender, address indexed recipient, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, uint256 inputFee, uint256 surplusFee, uint256 referenceOut)";

const normalizeToken = (token: string): string => {
  const address = formatAddress(token);
  return address === ADDRESSES.null ? formatAddress(WPLS) : address;
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  const logs = await options.getLogs({ target: AGGREGATOR, eventAbi: SWAPPED_EVENT });

  // amountOut is what the user receives, after the aggregator fees
  logs.forEach((log: any) => {
    dailyVolume.add(normalizeToken(log.tokenOut), log.amountOut);
  });

  return { dailyVolume };
};

const methodology = {
  Volume:
    "Swap volume routed through the PLSNODE Aggregator contract on PulseChain, measured as the output token amount (amountOut) of each Swapped event.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  start: "2026-12-23",
  chains: [CHAIN.PULSECHAIN],
  methodology,
};

export default adapter;
