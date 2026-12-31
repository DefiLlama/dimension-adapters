import { alliumSolanaDexExport } from "../helpers/alliumDex";
import { createFactoryExports } from "./registry";

// [alliumDexName, dexId, start, deadFrom?]
const dexsConfigs: Record<string, [string, string, string, string?]> = {
  "cropper-clmm": ["cropper", "cropper-whirlpool", "2024-04-24"],
  "fluxbeam": ["fluxbeam", "fluxbeam", "2023-05-29"],
  "obric-v2": ["obric", "obric-v2", "2024-06-04", "2026-05-29"],
  "openbook": ["openbook", "openbook", "2022-01-27", "2025-04-17"],
  "solfi": ["solfi", "solfi", "2024-10-29", "2026-07-18"],
};

const dexsProtocols: Record<string, any> = {};
for (const [name, [alliumDexName, dexId, start, deadFrom]] of Object.entries(dexsConfigs)) {
  dexsProtocols[name] = alliumSolanaDexExport(alliumDexName, dexId, start, deadFrom);
}

export const { protocolList, getAdapter } = createFactoryExports(dexsProtocols);
