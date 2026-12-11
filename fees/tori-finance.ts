import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://docs.tori.finance/resources/contracts
const STRUSD = '0x280839980a7eD0D7717F64125fE241012E5F5815';
const MINTING = '0xE16B821b9F6B0a6F06A2c4A61d5d1f71cfA53F1E';

const MINTED_EVENT = 'event Minted(address indexed sender, address indexed recipient, address indexed collateral_asset, uint128 collateral_amount, uint128 trusd_amount, string order_id)';
const REDEEMED_EVENT = 'event Redeemed(address indexed sender, address indexed recipient, address indexed collateral_asset, uint128 trusd_amount, uint128 collateral_amount, string order_id)';

const LABELS = {
  stakingYield: 'strUSD Staking Yield',
  mintFees: 'trUSD Mint Fees',
  redeemFees: 'trUSD Redeem Fees',
};

const CONVERT_TO_ASSETS = 'function convertToAssets(uint256) view returns (uint256)';

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();

  // convertToAssets(1e18) is the trUSD behind one strUSD; both tokens have 18 decimals
  const rateCall = [{ target: STRUSD, params: [String(1e18)] }];
  const [supply] = await options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: [STRUSD] });
  const [rateBefore] = await options.fromApi.multiCall({ abi: CONVERT_TO_ASSETS, calls: rateCall });
  const [rateAfter] = await options.toApi.multiCall({ abi: CONVERT_TO_ASSETS, calls: rateCall });

  // strUSD is an ERC-4626 vault of trUSD: shares x growth of trUSD per share is what the stakers earned (18 + 18 decimals: / 1e30 leaves millionths of trUSD, / 1e6 gives trUSD)
  const yieldTrusd = Number(BigInt(supply) * (BigInt(rateAfter) - BigInt(rateBefore)) / 10n ** 30n) / 1e6;
  // trUSD is minted and redeemed at 1 USD; valued at the peg because the coins API has no trUSD price before 2026-07-27
  dailyFees.addUSDValue(yieldTrusd, LABELS.stakingYield);

  // same rule as fees/ethena.ts: collateral in less trUSD minted, and trUSD burned less collateral out, stay in the backing
  // Tori quotes the collateral at its market rate, so the mint difference includes the price gap of the collateral, not only the 0.1% fee
  const mints = await options.getLogs({ target: MINTING, eventAbi: MINTED_EVENT });
  const redeems = await options.getLogs({ target: MINTING, eventAbi: REDEEMED_EVENT });
  const assets = [...new Set<string>([...mints, ...redeems].map((log: any) => log.collateral_asset.toLowerCase()))];
  const assetDecimals = await options.api.multiCall({ abi: 'uint8:decimals', calls: assets });
  const decimalsOf = Object.fromEntries(assets.map((asset, i) => [asset, Number(assetDecimals[i])]));
  // trUSD has 18 decimals; the amount is rescaled to the decimals of the collateral token
  const trusdInCollateralUnits = (log: any) => {
    const decimals = decimalsOf[log.collateral_asset.toLowerCase()];
    const trusd = BigInt(log.trusd_amount);
    return decimals >= 18 ? trusd * 10n ** BigInt(decimals - 18) : trusd / 10n ** BigInt(18 - decimals);
  };
  // a difference of zero or below is not a fee
  const addUserFee = (log: any, fee: bigint, label: string) => {
    if (fee <= 0n) return;
    const asset = log.collateral_asset.toLowerCase();
    dailyFees.add(asset, fee, label);
    dailyUserFees.add(asset, fee, label);
  };
  mints.forEach((log: any) => addUserFee(log, BigInt(log.collateral_amount) - trusdInCollateralUnits(log), LABELS.mintFees));
  redeems.forEach((log: any) => addUserFee(log, trusdInCollateralUnits(log) - BigInt(log.collateral_amount), LABELS.redeemFees));

  return { dailyFees, dailyUserFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // fees and user fees only, no revenue split: Tori keeps a share of gross carry before it pays the stakers and the docs do not state its size
  skipBreakdownValidation: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  // day of the first trUSD mint; the first strUSD reward is on 2026-07-01
  start: '2026-06-12',
  // the vault has reportLoss(), which lowers the rate; such a day is counted as negative yield
  allowNegativeValue: true,
  methodology: {
    Fees: 'Net yield paid to strUSD stakers, measured on-chain from the growth of the strUSD exchange rate, plus the fees on trUSD mints and redemptions. Tori keeps a share of gross carry before distribution; the docs do not state its size, so it is not included and no revenue is reported.',
    UserFees: 'Fees on trUSD mints and redemptions: collateral paid in less trUSD minted, and trUSD burned less collateral paid out. The mint difference includes the price gap of the collateral in the quote.',
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.stakingYield]: 'strUSD shares at the start of the window x the growth of trUSD per strUSD share, with trUSD valued at 1 USD.',
      [LABELS.mintFees]: 'Collateral paid in less trUSD minted, from the Minted events of the Minting contract, counted in the collateral token. Tori quotes the collateral at its market rate, so this includes the price gap of the collateral, not only the 0.1% mint fee.',
      [LABELS.redeemFees]: 'trUSD burned less collateral paid out, from the Redeemed events of the Minting contract, counted in the collateral token.',
    },
    UserFees: {
      [LABELS.mintFees]: 'Collateral paid in less trUSD minted, from the Minted events of the Minting contract. It includes the price gap of the collateral in the quote, not only the 0.1% mint fee.',
      [LABELS.redeemFees]: 'trUSD burned less collateral paid out, from the Redeemed events of the Minting contract.',
    },
  },
};

export default adapter;
