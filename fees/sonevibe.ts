import adapter from "../dexs/sonevibe";

// SoneVibe V2 (VibeSwap pairs): same adapter as dexs/sonevibe.ts, it returns volume and fees together.
// SoneVibe V3 is a separate listing, key sonevibe-v3 in factory/uniV3.ts (volume and fees from one entry).
export default adapter;
