import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://docs.tori.finance/resources/contracts
const STRUSD = '0x280839980a7eD0D7717F64125fE241012E5F5815';
const MINTING = '0xE16B821b9F6B0a6F06A2c4A61d5d1f71cfA53F1E';

const MINTED_EVENT = 'event Minted(address indexed sender, address indexed recipient, address indexed collateral_asset, uint128 collateral_amount, uint128 trusd_amount, string order_id)';
const REDEEMED_EVENT = 'event Redeemed(address indexed sender, address indexed recipient, address indexed collateral_asset, uint128 trusd_amount, uint128 collateral_amount, string order_id)';
const CONVERT_TO_ASSETS = 'function convertToAssets(uint256) view returns (uint256)';
const ONE_SHARE = String(1e18);

const LABELS = {
  stakingYield: 'strUSD Staking Yield',
  stakingYieldToStakers: 'strUSD Staking Yield To Stakers',
  mintRedeemFees: 'trUSD Mint/Redeem Fees',
  mintRedeemFeesToProtocol: 'trUSD Mint/Redeem Fees To Protocol',
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [supply, rateBefore, rateAfter] = await Promise.all([
    options.fromApi.call({ target: STRUSD, abi: 'uint256:totalSupply' }),
    options.fromApi.call({ target: STRUSD, abi: CONVERT_TO_ASSETS, params: [ONE_SHARE] }),
    options.toApi.call({ target: STRUSD, abi: CONVERT_TO_ASSETS, params: [ONE_SHARE] }),
  ]);
  const stakingYield = Number(supply) * (Number(rateAfter) - Number(rateBefore)) / 1e36;
  // trUSD is minted and redeemed at 1 USD; the coins API has no trUSD price before 2026-07-27
  dailyFees.addUSDValue(stakingYield, LABELS.stakingYield);
  dailySupplySideRevenue.addUSDValue(stakingYield, LABELS.stakingYieldToStakers);

  const [mints, redeems] = await Promise.all([
    options.getLogs({ target: MINTING, eventAbi: MINTED_EVENT }),
    options.getLogs({ target: MINTING, eventAbi: REDEEMED_EVENT }),
  ]);
  const assets = [...new Set<string>([...mints, ...redeems].map((log: any) => log.collateral_asset.toLowerCase()))];
  const assetDecimals = await options.api.multiCall({ abi: 'uint8:decimals', calls: assets });
  const decimalsOf = Object.fromEntries(assets.map((asset, i) => [asset, Number(assetDecimals[i])]));
  const trusdInCollateralUnits = (log: any) => BigInt(log.trusd_amount) / 10n ** BigInt(18 - decimalsOf[log.collateral_asset.toLowerCase()]);

  const addOrderFee = (log: any, fee: bigint) => {
    if (fee <= 0n) return;
    const asset = log.collateral_asset.toLowerCase();
    dailyFees.add(asset, fee, LABELS.mintRedeemFees);
    dailyUserFees.add(asset, fee, LABELS.mintRedeemFees);
    dailyRevenue.add(asset, fee, LABELS.mintRedeemFeesToProtocol);
  };
  mints.forEach((log: any) => addOrderFee(log, BigInt(log.collateral_amount) - trusdInCollateralUnits(log)));
  redeems.forEach((log: any) => addOrderFee(log, trusdInCollateralUnits(log) - BigInt(log.collateral_amount)));

  return { dailyFees, dailyUserFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue, dailySupplySideRevenue };
};

const MINT_REDEEM_FEES = 'The 0.1% fee users pay to mint and redeem trUSD: collateral paid in above the trUSD minted, and trUSD burned above the collateral paid out, in the collateral token. Tori quotes the collateral at its market rate, so the mint side also includes the collateral trading below 1 USD.';
const MINT_REDEEM_FEES_KEPT = 'The 0.1% fee users pay to mint and redeem trUSD, kept by Tori in the trUSD backing.';
const STAKER_SHARE_NOTE = 'The share of gross carry Tori keeps before paying strUSD stakers is not stated in the docs and is not included.';

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2026-06-12',
  // reportLoss() on the vault (up to 5% of assets per day) lowers the strUSD rate; a loss counts as negative yield
  allowNegativeValue: true,
  methodology: {
    Fees: `Yield paid to strUSD stakers from the growth of the strUSD exchange rate, plus the fees users pay to mint and redeem trUSD. ${STAKER_SHARE_NOTE}`,
    UserFees: 'Fees users pay to mint and redeem trUSD: collateral paid in above the trUSD minted, and trUSD burned above the collateral paid out. The mint side includes the collateral trading below 1 USD.',
    Revenue: `Fees users pay to mint and redeem trUSD, kept by Tori in the trUSD backing. ${STAKER_SHARE_NOTE}`,
    ProtocolRevenue: `Fees users pay to mint and redeem trUSD, kept by Tori in the trUSD backing. ${STAKER_SHARE_NOTE}`,
    SupplySideRevenue: 'Yield paid to strUSD stakers from the growth of the strUSD exchange rate, with trUSD valued at 1 USD.',
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.stakingYield]: 'strUSD supply at the start of the period times the growth of trUSD per strUSD share, with trUSD valued at 1 USD. Net of the share of gross carry Tori keeps.',
      [LABELS.mintRedeemFees]: MINT_REDEEM_FEES,
    },
    UserFees: {
      [LABELS.mintRedeemFees]: MINT_REDEEM_FEES,
    },
    Revenue: {
      [LABELS.mintRedeemFeesToProtocol]: MINT_REDEEM_FEES_KEPT,
    },
    ProtocolRevenue: {
      [LABELS.mintRedeemFeesToProtocol]: MINT_REDEEM_FEES_KEPT,
    },
    SupplySideRevenue: {
      [LABELS.stakingYieldToStakers]: 'Yield paid to strUSD stakers through the growth of the strUSD exchange rate, with trUSD valued at 1 USD.',
    },
  },
};

export default adapter;
