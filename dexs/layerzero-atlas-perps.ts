import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { fetchCandleVolume } from "../helpers/layerzero-atlas";

// ATLAS is a zone of LayerZero's Zero chain: matching, margin and positions live in the zone and settle on Zero.
// Collateral enters through the Zero EVM Zone (chain id 33002, rpc https://public.evm.zero.layerzero.network):
//   USDT            0x779ded0c9e1022225f8e0630b35a9b54be713736
//   USDT OFT        0x9151434b16b9763660705744891fa906f660ecc5
//   zone composer   0x1dc5d76ff5e53004a9e9e4cc2b74e45e8929c5eb (receives the minted USDT and forwards it to the ATLAS zone)
//   sample deposit  0xe328a23002ffd0774886cb1dc32d9823f5d3259cac1d3e5074787e5336034977

const fetch = async (options: FetchOptions) => ({ dailyVolume: await fetchCandleVolume(options, "perp") });

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.LAYERZERO_ZERO],
  start: "2026-11-29",
  methodology: {
    Volume: "Notional value of perpetual trades matched on the LayerZero ATLAS order book, each trade counted once. Excludes spot markets.",
  },
};

export default adapter;
