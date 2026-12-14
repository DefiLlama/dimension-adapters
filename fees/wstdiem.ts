import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// wstDIEM (Liquid Protocol) — Base.
// ERC-4626 vault over DIEM, Venice.ai's inference-credit token. The vault stakes its DIEM on Venice;
// the inference credit that stake earns each day is sold for USDC on inference marketplaces and
// compounded back into the vault as DIEM (venue adapter routeYield -> creditDIEM). That raises the
// share price without minting shares to holders, so every wstDIEM holder earns it.
// Source: https://github.com/Liquid-Protocol-Ops/liquid-protocol-v0/blob/main/src/vault/InferenceVault.sol
//
// Fees taken by the vault, both minted to the treasury as wstDIEM:
// - yield fee: creditDIEM() mints yieldFeeBps of each credit as shares at the pre-credit rate,
//   then stakes the whole credit. Share-price growth is therefore net of the fee, and is grossed back up below.
// - deposit fee: depositFeeBps of the DIEM deposited (rounded up), read from each Deposit event.
// Neither is minted when the treasury is the zero address.

const VAULT = "0xe49FA849cB37b0e7A42B2335e333fb99474167ba"; // wstDIEM (InferenceVault v6)
const DIEM = "0xF4d97F2da56e8c3098f3a8D538DB630A2606a024"; // vault asset
const ONE_SHARE = (10n ** 18n).toString();
const BPS = 10_000n; // fee rates are in basis points
const ZERO = "0x0000000000000000000000000000000000000000";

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

  // Fee settings are owner-set and rarely change; read them at the window's opening block.
  const [ppsStart, supply, yieldFeeBps, depositFeeBps, treasury] = await options.fromApi.batchCall([
    { target: VAULT, abi: abis.convertToAssets, params: [ONE_SHARE] },
    { target: VAULT, abi: abis.totalSupply },
    { target: VAULT, abi: abis.yieldFeeBps },
    { target: VAULT, abi: abis.depositFeeBps },
    { target: VAULT, abi: abis.treasury },
  ]);
  const ppsEnd = await options.toApi.call({ target: VAULT, abi: abis.convertToAssets, params: [ONE_SHARE] });
  const feesOn = String(treasury).toLowerCase() !== ZERO;

  // Inference yield: share-price growth on the shares outstanding at the start of the window.
  // A credit C at fee rate f mints f*C/r0 fee shares, so holders keep H = C * (1 - f * r1/r0)
  // (r0, r1 = share price before and after). Gross yield C = H / (1 - f * r1/r0); the fee is C - H.
  const r0 = BigInt(ppsStart);
  const r1 = BigInt(ppsEnd);
  if (r1 > r0) {
    const holderYield = ((r1 - r0) * BigInt(supply)) / 10n ** 18n;
    const f = feesOn ? BigInt(yieldFeeBps) : 0n;
    const denom = BPS * r0 - f * r1;
    const grossYield = denom > 0n ? (holderYield * BPS * r0) / denom : holderYield;

    dailyFees.add(DIEM, grossYield, "Inference Yield");
    dailySupplySideRevenue.add(DIEM, holderYield, "Inference Yield To wstDIEM Holders");
    dailyRevenue.add(DIEM, grossYield - holderYield, "Inference Yield Fee To Treasury");
  }

  // Deposit fee, paid by depositors (the treasury's own deposits excluded).
  const depositBps = BigInt(depositFeeBps);
  if (feesOn && depositBps > 0n) {
    const deposits = await options.getLogs({ target: VAULT, eventAbi: abis.deposit });
    for (const d of deposits) {
      if (String(d.owner).toLowerCase() === String(treasury).toLowerCase()) continue;
      const fee = (BigInt(d.assets) * depositBps + BPS - 1n) / BPS; // the vault rounds this up
      dailyFees.add(DIEM, fee, "Deposit Fees");
      dailyRevenue.add(DIEM, fee, "Deposit Fees To Treasury");
    }
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "Venice inference revenue compounded into the vault as DIEM (share-price growth on outstanding wstDIEM, before the yield fee), plus the fee charged on deposits.",
  Revenue: "The yield fee on compounded inference revenue and the deposit fee, both minted to the treasury as wstDIEM.",
  ProtocolRevenue: "The yield fee on compounded inference revenue and the deposit fee, both minted to the treasury as wstDIEM.",
  SupplySideRevenue: "Share-price growth earned by wstDIEM holders, after the yield fee.",
};

const breakdownMethodology = {
  Fees: {
    "Inference Yield": "Venice inference credit earned by the vault's staked DIEM, sold for USDC and compounded back as DIEM, before the yield fee.",
    "Deposit Fees": "depositFeeBps of the DIEM deposited into the vault.",
  },
  Revenue: {
    "Inference Yield Fee To Treasury": "yieldFeeBps of each compounded credit, minted to the treasury as wstDIEM.",
    "Deposit Fees To Treasury": "depositFeeBps of the DIEM deposited, minted to the treasury as wstDIEM.",
  },
  ProtocolRevenue: {
    "Inference Yield Fee To Treasury": "yieldFeeBps of each compounded credit, minted to the treasury as wstDIEM.",
    "Deposit Fees To Treasury": "depositFeeBps of the DIEM deposited, minted to the treasury as wstDIEM.",
  },
  SupplySideRevenue: {
    "Inference Yield To wstDIEM Holders": "Share-price growth on outstanding wstDIEM, after the yield fee.",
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
