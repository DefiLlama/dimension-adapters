import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { addTokensReceived } from "../../helpers/token";
import type { FetchOptions, SimpleAdapter } from "../../adapters/types";

// Base and BSC gateways from @silentswap/chains src/deployments.ts
const chainConfig: Record<string, { gateways: string[]; usdc: string; start: string; deadFrom?: string }> = {
  // V2 gateway: same owner() as depositor 0x02AcB3A073eF5625Ec0e30481df1cf8c4bD7a98E, which forwards every deposit to it
  [CHAIN.AVAX]: {
    gateways: ["0xaaef732e8b327917bf44a7892102a5ed3bd27842"],
    usdc: ADDRESSES.avax.USDC,
    start: "2025-10-31",
    deadFrom: "2026-08-15", // V2 gateway retired, orders moved to BSC
  },
  [CHAIN.BASE]: {
    gateways: ["0xBe9eBdbf0db76022cd4c7Bb8D6d5b6fF2df9efF1"],
    usdc: ADDRESSES.base.USDC,
    start: "2026-05-25",
  },
  [CHAIN.BSC]: {
    gateways: ["0x8f90aEa3d64555a2BF4eF709F5AB176E86933FD0", "0xCcDD2B5836C08Bb7F115E8Da9EcE8605f8E7eA1D"],
    usdc: ADDRESSES.bsc.USDC,
    start: "2026-06-25",
  },
};

const fetch = async (options: FetchOptions) => {
  const { gateways, usdc } = chainConfig[options.chain];
  const dailyBridgeVolume = await addTokensReceived({ options, targets: gateways, tokens: [usdc] });
  return { dailyBridgeVolume };
};

const methodology = {
  BridgeVolume: "USDC deposited into SilentSwap's gateway contracts; every order settles as one USDC deposit there.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
};

export default adapter;
