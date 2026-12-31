import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

// https://docs.ponsfamily.com/v3/contracts
const LAUNCH_FACTORY = "0x134216dE473810945cD63d6c874e7a5c42E64ced";
const MEME_HOOK = "0xB496109611aAFb4F4B3792fff19F7bc80e5D65Cc";

const BPS = 10_000n;

const TOKEN_LAUNCHED_EVENT = "event TokenLaunchedInstant(address indexed token, address indexed deployer, address indexed pairToken, uint256 launchConfigId, uint256 positionId, int24 startTick)";
// feeAmount = hook fee incl. snipe tax, split between protocol, creator and buyback; taxAmount = creator tax, all to the creator
const HOOK_FEE_COLLECTED_EVENT = "event HookFeeCollected(bytes32 indexed poolId, address currency, uint256 feeAmount, uint256 taxAmount)";
const LAUNCHES_ABI = "function launches(bytes32 poolId) view returns (bool registered, bool memecoinIsCurrency0, address memecoin, address quoteToken, address creator, address buybackCreatorRecipient, uint16 creatorTaxBps, uint16 protocolFeeShareBps, uint16 buybackBurnBps, uint16 hookFeeBps, uint16 maxInternalPriceImpactBps, bool buybackEnabled, uint64 buybackVestingSeconds)";

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const launchLogs = await options.getLogs({ target: LAUNCH_FACTORY, eventAbi: TOKEN_LAUNCHED_EVENT });
  if (launchLogs.length) {
    const launchFee = await options.api.call({ target: LAUNCH_FACTORY, abi: "uint256:launchFee" });
    const launchFees = BigInt(launchFee) * BigInt(launchLogs.length);
    dailyFees.addGasToken(launchFees, "Launch Fees");
    dailyRevenue.addGasToken(launchFees, "Launch Fees to Protocol");
  }

  const feeLogs = await options.getLogs({ target: MEME_HOOK, eventAbi: HOOK_FEE_COLLECTED_EVENT });
  const poolIds = [...new Set<string>(feeLogs.map((log: any) => log.poolId))];
  const launches = await options.api.multiCall({ target: MEME_HOOK, abi: LAUNCHES_ABI, calls: poolIds });
  const launchByPool = Object.fromEntries(poolIds.map((poolId, i) => [poolId, launches[i]]));

  for (const { poolId, currency, feeAmount, taxAmount } of feeLogs) {
    const { protocolFeeShareBps, buybackEnabled, buybackBurnBps } = launchByPool[poolId];
    const quoteToken = currency === ADDRESSES.null ? ADDRESSES.robinhood.WETH : currency;
    const protocolShare = BigInt(protocolFeeShareBps);

    // https://docs.ponsfamily.com/v3/buyback-and-vesting: buyback is funded from the creator share and the protocol takes its share of it
    const creatorShareAmount = feeAmount * (BPS - protocolShare) / BPS;
    const buybackPortion = buybackEnabled ? creatorShareAmount * BigInt(buybackBurnBps) / BPS : 0n;
    const protocolCutOfBuyback = buybackPortion * protocolShare / BPS;
    const protocolAmount = feeAmount - creatorShareAmount + protocolCutOfBuyback;
    const buybackAmount = buybackPortion - protocolCutOfBuyback;
    const creatorAmount = creatorShareAmount - buybackPortion;

    dailyFees.add(quoteToken, feeAmount, METRIC.SWAP_FEES);
    dailyFees.add(quoteToken, taxAmount, "Creator Tax");
    dailyRevenue.add(quoteToken, protocolAmount, "Token Swap Fees to Protocol");
    dailySupplySideRevenue.add(quoteToken, creatorAmount, "Token Swap Fees to Creators");
    dailySupplySideRevenue.add(quoteToken, buybackAmount, "Token Swap Fees to Meme Token Buybacks");
    dailySupplySideRevenue.add(quoteToken, taxAmount, "Creator Tax");
  }

  return {
    dailyFees,
    dailyRevenue,
    dailySupplySideRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
}

const methodology = {
  Fees: "Launch fees, the 1% hook fee (plus the snipe tax in a launch's first seconds) paid on every swap of tokens launched on Pons v3, and optional creator taxes.",
  Revenue: "All launch fees and the protocol's share of hook fees: 30%, or 40.5% on launches with creator buyback enabled.",
  ProtocolRevenue: "All launch fees and the protocol's share of hook fees (30%, or 40.5% with creator buyback), sent to the Pons fee recipient. $PONS buybacks and burns (holders revenue) for all Pons versions are tracked under Pons V1, so this listing does not split revenue between protocol and holders.",
  SupplySideRevenue: "Hook fees paid to token creators, hook fees spent buying back the launched token for its creator, and all creator taxes.",
};

const breakdownMethodology = {
  Fees: {
    "Launch Fees": "ETH fee charged for each token launched.",
    [METRIC.SWAP_FEES]: "1% hook fee on the quote side of every swap, including the snipe tax paid on buys in a launch's first seconds.",
    "Creator Tax": "Optional per-launch tax set by the creator, charged on the quote side of every swap.",
  },
  Revenue: {
    "Launch Fees to Protocol": "All launch fees go to the protocol.",
    "Token Swap Fees to Protocol": "30% of hook fees, plus 30% of the buyback portion on launches with buyback enabled.",
  },
  ProtocolRevenue: {
    "Launch Fees to Protocol": "All launch fees go to the protocol.",
    "Token Swap Fees to Protocol": "30% of hook fees, plus 30% of the buyback portion on launches with buyback enabled.",
  },
  SupplySideRevenue: {
    "Token Swap Fees to Creators": "The creator's share of hook fees (70%, or 35% on launches with buyback enabled).",
    "Token Swap Fees to Meme Token Buybacks": "Hook fees spent buying back the launched token, vested to the creator (24.5% on launches with buyback enabled).",
    "Creator Tax": "All creator taxes go to the creator.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-25",
  methodology,
  breakdownMethodology,
};

export default adapter;
