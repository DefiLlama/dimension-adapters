import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Source: https://github.com/Liquid-Protocol-Ops/liquid-protocol-v0/blob/main/src/vault/InferenceVault.sol
const VAULT = "0xe49FA849cB37b0e7A42B2335e333fb99474167ba"; // wstDIEM
const DIEM = "0xF4d97F2da56e8c3098f3a8D538DB630A2606a024";
const ONE_SHARE = (10n ** 18n).toString();
const BPS = 10_000n;

const abis = {
  convertToAssets: "function convertToAssets(uint256 shares) view returns (uint256)",
  totalSupply: "uint256:totalSupply",
  yieldFeeBps: "uint256:yieldFeeBps",
  depositFeeBps: "uint256:depositFeeBps",
  treasury: "address:treasury",
  deposit: "event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)",
};

const fetch = async (options: FetchOptions): Promise<FetchResultV2> => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [ppsStart, supply] = await options.fromApi.batchCall([
    { target: VAULT, abi: abis.convertToAssets, params: [ONE_SHARE] },
    { target: VAULT, abi: abis.totalSupply },
  ]);
  const [ppsEnd, yieldFeeBps, depositFeeBps, treasury] = await options.toApi.batchCall([
    { target: VAULT, abi: abis.convertToAssets, params: [ONE_SHARE] },
    { target: VAULT, abi: abis.yieldFeeBps },
    { target: VAULT, abi: abis.depositFeeBps },
    { target: VAULT, abi: abis.treasury },
  ]);

  // creditDIEM mints the fee shares at the pre-credit rate, so holders keep H = C * (1 - f * r1/r0)
  const r0 = BigInt(ppsStart);
  const r1 = BigInt(ppsEnd);
  if (r1 > r0) {
    const holderYield = ((r1 - r0) * BigInt(supply)) / 10n ** 18n;
    const grossYield = (holderYield * BPS * r0) / (BPS * r0 - BigInt(yieldFeeBps) * r1);
    dailyFees.add(DIEM, grossYield, "Inference Yield");
    dailySupplySideRevenue.add(DIEM, holderYield, "Inference Yield To wstDIEM Holders");
    dailyRevenue.add(DIEM, grossYield - holderYield, "Inference Yield Fee To Treasury");
  }

  const deposits = await options.getLogs({ target: VAULT, eventAbi: abis.deposit });
  for (const deposit of deposits) {
    if (deposit.owner.toLowerCase() === treasury.toLowerCase()) continue;
    const fee = (BigInt(deposit.assets) * BigInt(depositFeeBps)) / BPS;
    dailyFees.add(DIEM, fee, "Deposit Fees");
    dailyRevenue.add(DIEM, fee, "Deposit Fees To Treasury");
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Venice inference credit earned by the vault's staked DIEM and compounded back into the vault as DIEM, plus the deposit fee (2.5% at launch, 0.25% from July 16 2026, 0.05% from October 22 2026). The treasury's own deposits are excluded.",
  Revenue: "A 5% yield fee on the compounded inference credit plus the deposit fee (2.5% at launch, 0.25% from July 16 2026, 0.05% from October 22 2026), both minted to the treasury as wstDIEM.",
  ProtocolRevenue: "A 5% yield fee on the compounded inference credit plus the deposit fee (2.5% at launch, 0.25% from July 16 2026, 0.05% from October 22 2026), both kept by the treasury as wstDIEM.",
  SupplySideRevenue: "Compounded inference credit left after the 5% yield fee, earned by wstDIEM holders through a rising share price.",
};

const breakdownMethodology = {
  Fees: {
    "Inference Yield": "Venice inference credit earned by the vault's staked DIEM and compounded back into the vault as DIEM, before the yield fee.",
    "Deposit Fees": "Fee on DIEM deposited into the vault: 2.5% at launch, 0.25% from July 16 2026, 0.05% from October 22 2026. The treasury's own deposits are excluded.",
  },
  Revenue: {
    "Inference Yield Fee To Treasury": "5% yield fee on each compounded credit, minted to the treasury as wstDIEM.",
    "Deposit Fees To Treasury": "Deposit fee minted to the treasury as wstDIEM.",
  },
  ProtocolRevenue: {
    "Inference Yield Fee To Treasury": "5% yield fee on each compounded credit, kept by the treasury as wstDIEM.",
    "Deposit Fees To Treasury": "Deposit fee kept by the treasury as wstDIEM.",
  },
  SupplySideRevenue: {
    "Inference Yield To wstDIEM Holders": "Compounded inference credit left after the 5% yield fee, earned through a rising share price.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  chains: [CHAIN.BASE],
  fetch,
  start: "2026-06-10",
  methodology,
  breakdownMethodology,
};

export default adapter;
