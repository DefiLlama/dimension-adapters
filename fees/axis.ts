import { ChainApi } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// https://docs.axis.to/reference/contract-addresses
const SUSDX = '0xEB892628D1E58BC475A6dCB7F5dBC4F591632AA4';
const USDX_MARKET = '0x5aE365Ac83638418c4c30555d32F9A91ccAEf58C';

const REDEEM_EVENT = 'event Redeem(address indexed operator, address indexed account, address indexed receiver, address asset, uint256 assetAmount, uint256 usdxAmount)';

const LABELS = {
  stakingYield: 'sUSDx Staking Yield',
  redemptionFees: 'USDx Redemption Fees',
};

const CONVERT_TO_ASSETS = 'function convertToAssets(uint256) view returns (uint256)';
const CANCEL_EVENT = 'event RedeemRequestCancelled(uint256 indexed requestId, address indexed controller, address indexed owner, uint256 sharesReturned, uint256 assetsReleased)';

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyUserFees = options.createBalances();

  // convertToAssets(1e18) is the USDx behind one sUSDx; both tokens have 18 decimals
  const readRate = async (api: ChainApi) => BigInt((await api.multiCall({ abi: CONVERT_TO_ASSETS, calls: [{ target: SUSDX, params: [String(1e18)] }] }))[0]);
  const readSupply = async (api: ChainApi) => BigInt((await api.multiCall({ abi: 'uint256:totalSupply', calls: [SUSDX] }))[0]);

  // a cancelled redeem request gets its shares back against the USDx reserved at the older rate, so the rate steps down in that block; the other stakers lose what that account gains, the vault loses nothing
  const cancels = await options.getLogs({ target: SUSDX, eventAbi: CANCEL_EVENT, onlyArgs: false });
  const firstBlock = Number(options.fromApi.block);
  const lastBlock = Number(options.toApi.block);
  const cancelBlocks = [...new Set<number>(cancels.map((log: any) => Number(log.blockNumber)))]
    .filter((block) => block > firstBlock && block <= lastBlock)
    .sort((a, b) => a - b);

  // sUSDx is an ERC-4626 vault of USDx: shares x growth of USDx per share is what the stakers earned; the window is split at each cancel block and the rate change of that block is left out, the step down and the rewards vested in that one block
  let supply = await readSupply(options.fromApi);
  let rate = await readRate(options.fromApi);
  let yieldE36 = 0n;
  // each cancel needs a read in the block before it and one in its block; the blocks differ, so the reads cannot share a multiCall
  for (const block of cancelBlocks) {
    yieldE36 += supply * (await readRate(new ChainApi({ chain: options.chain, block: block - 1 })) - rate);
    const atCancel = new ChainApi({ chain: options.chain, block });
    supply = await readSupply(atCancel);
    rate = await readRate(atCancel);
  }
  yieldE36 += supply * (await readRate(options.toApi) - rate);
  // 18 + 18 decimals: / 1e30 leaves millionths of USDx, / 1e6 gives USDx
  const yieldUsdx = Number(yieldE36 / 10n ** 30n) / 1e6;
  // USDx is minted and redeemed at 1 USD; valued at the peg because the coins API has no USDx price before 2026-09-04
  dailyFees.addUSDValue(yieldUsdx, LABELS.stakingYield);

  // a redemption burns more USDx than the collateral it pays out; the difference stays in the backing
  const redeems = await options.getLogs({ target: USDX_MARKET, eventAbi: REDEEM_EVENT });
  const assets = [...new Set<string>(redeems.map((log: any) => log.asset.toLowerCase()))];
  const assetDecimals = await options.api.multiCall({ abi: 'uint8:decimals', calls: assets });
  const decimalsOf = Object.fromEntries(assets.map((asset, i) => [asset, Number(assetDecimals[i])]));
  for (const log of redeems) {
    const asset = log.asset.toLowerCase();
    const decimals = decimalsOf[asset];
    const usdx = BigInt(log.usdxAmount);
    // USDx has 18 decimals; the amount is rescaled to the decimals of the collateral token
    const usdxInAssetUnits = decimals >= 18 ? usdx * 10n ** BigInt(decimals - 18) : usdx / 10n ** BigInt(18 - decimals);
    const fee = usdxInAssetUnits - BigInt(log.assetAmount);
    // a difference of zero or below is not a fee
    if (fee <= 0n) continue;
    dailyFees.add(asset, fee, LABELS.redemptionFees);
    dailyUserFees.add(asset, fee, LABELS.redemptionFees);
  }

  return { dailyFees, dailyUserFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // no allowNegativeValue: the vault has no loss function and the block of a cancelled request is left out, so a negative yield is a bad read and the run should fail
  // fees and user fees only, no revenue split: Axis funds the rewards at its discretion and the docs do not state what it keeps
  skipBreakdownValidation: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  // day of the first reward funded into sUSDx
  start: '2026-08-05',
  methodology: {
    Fees: 'USDx rewards paid to sUSDx stakers, measured on-chain from the growth of the sUSDx exchange rate, plus the fee on USDx redemptions. A cancelled redeem request lowers the exchange rate in its block without a loss; that block is left out, so the rewards vested in that one block are not counted. Axis funds the rewards at its discretion; the docs do not state how they relate to its trading result.',
    UserFees: 'The fee on USDx redemptions: USDx burned less the collateral paid out. Mints are 1:1.',
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.stakingYield]: 'sUSDx shares x the growth of USDx per sUSDx share, with USDx valued at 1 USD. The shares are read at the start of the window and again at each cancelled redeem request. The rate change in the block of a cancel is left out: the step down moves value between stakers and is not a loss, and the rewards vested in that one block are not counted.',
      [LABELS.redemptionFees]: 'USDx burned by the Redeem events of USDxMarket less the collateral paid out, counted in the collateral token.',
    },
    UserFees: { [LABELS.redemptionFees]: 'USDx burned by the Redeem events of USDxMarket less the collateral paid out.' },
  },
};

export default adapter;
