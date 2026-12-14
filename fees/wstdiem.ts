import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// wstDIEM (Liquid Protocol) — Base.
// ERC-4626 vault over DIEM, Venice.ai's inference-credit token. The vault stakes its DIEM on Venice;
// the inference credit that stake earns each day is sold for USDC on inference marketplaces and
// compounded back into the vault as DIEM (venue adapter routeYield -> creditDIEM). That raises the
// share price without minting shares, so every wstDIEM holder earns it.
//
// creditDIEM() mints a yield fee (yieldFeeBps of each credit) to the treasury as wstDIEM before the
// credit lands, so share-price growth is already net of that fee. The deposit fee (depositFeeBps,
// currently 5 bps) is left out: it is small and counting it needs a scan of every Deposit log.

const VAULT = "0xe49FA849cB37b0e7A42B2335e333fb99474167ba"; // wstDIEM (InferenceVault v6)
const DIEM = "0xF4d97F2da56e8c3098f3a8D538DB630A2606a024";
const ONE_SHARE = (10n ** 18n).toString();
const BPS = 10_000n;

const abis = {
  convertToAssets: "function convertToAssets(uint256 shares) view returns (uint256)",
  totalSupply: "uint256:totalSupply",
  yieldFeeBps: "uint256:yieldFeeBps",
};

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [ppsStart, ppsEnd, supply, yieldFeeBps] = await Promise.all([
    options.fromApi.call({ target: VAULT, abi: abis.convertToAssets, params: [ONE_SHARE] }),
    options.toApi.call({ target: VAULT, abi: abis.convertToAssets, params: [ONE_SHARE] }),
    options.fromApi.call({ target: VAULT, abi: abis.totalSupply }),
    options.toApi.call({ target: VAULT, abi: abis.yieldFeeBps }),
  ]);

  // Inference yield: share-price growth on the shares outstanding at the start of the period.
  const ppsDelta = BigInt(ppsEnd) - BigInt(ppsStart);
  if (ppsDelta > 0n) {
    const holderYield = (ppsDelta * BigInt(supply)) / 10n ** 18n;
    const feeBps = BigInt(yieldFeeBps);
    const grossYield = feeBps < BPS ? (holderYield * BPS) / (BPS - feeBps) : holderYield;
    const yieldFee = grossYield - holderYield;

    dailyFees.add(DIEM, grossYield, "Inference Yield");
    dailySupplySideRevenue.add(DIEM, holderYield, "Inference Yield to wstDIEM holders");
    dailyRevenue.add(DIEM, yieldFee, "Inference Yield fee to protocol");
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Venice inference revenue compounded into the vault as DIEM, measured as share-price growth on outstanding wstDIEM, grossed up for the yield fee. The small deposit fee is not counted.",
  Revenue: "Yield fee: yieldFeeBps of each compounded credit, minted to the treasury as wstDIEM.",
  ProtocolRevenue: "Yield fee: yieldFeeBps of each compounded credit, minted to the treasury as wstDIEM.",
  SupplySideRevenue: "Share-price growth earned by wstDIEM holders, net of the yield fee.",
};

const breakdownMethodology = {
  Fees: {
    "Inference Yield": "Venice inference credit earned by the vault's staked DIEM, sold for USDC and compounded back as DIEM, before the yield fee.",
  },
  Revenue: {
    "Inference Yield fee to protocol": "yieldFeeBps of each compounded credit, minted to the treasury as wstDIEM.",
  },
  ProtocolRevenue: {
    "Inference Yield fee to protocol": "yieldFeeBps of each compounded credit, minted to the treasury as wstDIEM.",
  },
  SupplySideRevenue: {
    "Inference Yield to wstDIEM holders": "Share-price growth on outstanding wstDIEM, net of the yield fee.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  chains: [CHAIN.BASE],
  fetch,
  start: "2026-06-10",
  methodology,
  breakdownMethodology,
};

export default adapter;
