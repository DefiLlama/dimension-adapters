import { azverseBrokerFeesExports, azverseBrokerVolumeExports, azverseOpenInterest } from "../helpers/azverse";
import { createFactoryExports } from "./registry";

// broker_id values are returned by https://app.azverse.net/exapi/stats/v1/stats/public/defillama/brokers
const brokerConfigs = {
  "xox-perps": { brokerId: "XOX", brokerName: "XOX", start: "2025-12-11" },
};

const openInterestOnlyBrokerConfigs = {
  "azx-perps": { brokerId: "AZVERSE", brokerName: "AZX" },
  "avodex-perps": { brokerId: "AVODEX", brokerName: "AvoDex" },
  "bbx-perps": { brokerId: "BBXCOM", brokerName: "BBX" },
  "debox-perps": { brokerId: "DEBOX", brokerName: "DeBox" },
  "lumix-perps": { brokerId: "LUMIX", brokerName: "LUMIX" },
  "monster-perps": { brokerId: "MONSTER", brokerName: "Quanic" },
};

const dexsProtocols = Object.fromEntries(
  Object.entries(brokerConfigs).map(([slug, config]) => [slug, azverseBrokerVolumeExports(config)]),
);
const feesProtocols = Object.fromEntries(
  Object.entries(brokerConfigs).map(([slug, config]) => [slug, azverseBrokerFeesExports(config)]),
);
const oiProtocols = {
  "azverse-perps": azverseOpenInterest(),
  ...Object.fromEntries(
    Object.entries({ ...brokerConfigs, ...openInterestOnlyBrokerConfigs }).map(([slug, config]) => [slug, azverseOpenInterest(config)]),
  ),
};

export const { protocolList, getAdapter } = createFactoryExports(dexsProtocols);
export const fees = createFactoryExports(feesProtocols);
export const oi = createFactoryExports(oiProtocols);
