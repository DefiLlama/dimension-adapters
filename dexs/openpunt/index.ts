import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from "../../helpers/coreAssets.json";

// https://basescan.org/address/0xc26DbF229f68390969E0B92f6291867acf2f34f3#code
const OPEN_PUNT = "0xc26DbF229f68390969E0B92f6291867acf2f34f3";

const PositionOpened =
  "event PositionOpened(uint256 indexed swapId, (address swapper, address matcher, address collatToken, address oracleToken1, address oracleToken2, uint128 initialMarginSwapper, uint128 initialMarginMatcher, uint128 maintenanceMarginSwapper, uint128 notional, bool swapperIsLong, bool pnlUsesToken1PerToken2, uint24 fulfillmentFee, int32 fundingRate, uint128 oracleAmount1, uint128 oracleAmount2, address feeRecipient, bytes32 matcherPreimageHash, uint232 priceTolerated, uint24 toleranceRange, uint16 millisecondsPerBlock, uint24 maxGameTime, uint16 maxExecutionLatency, uint16 liquidationHeartbeatMin, uint16 liquidationHeartbeatMax, uint48 start, uint48 maturity, uint48 maturityWindow, bool active, uint96 openExecutionComp, bool useInternalBalances, bool maturityOnly, uint8 oracleFlags, uint128 maxDisputeCostPerToken1, uint32 estimatedDisputeGas) swapState)";
const PositionClosed =
  "event PositionClosed(uint256 indexed swapId, uint256 indexed reportId, uint256 owedToSwapper, uint256 owedToMatcher)";
const recoveryBlocks =
  "function recoveryBlocks(uint256 swapId) view returns (uint48 openedBlock, uint48 terminalBlock, uint48 reportStartBlock)";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const opened = await options.getLogs({ target: OPEN_PUNT, eventAbi: PositionOpened });
  const closed = await options.getLogs({ target: OPEN_PUNT, eventAbi: PositionClosed });

  const positions: Record<string, any> = {};
  for (const { swapId, swapState } of opened) positions[swapId] = swapState;

  // PositionClosed has no size, so positions opened before this window are read at their opening block.
  const openedEarlier = closed.filter(({ swapId }) => !positions[swapId]).map(({ swapId }) => swapId.toString());
  const stored = await options.api.multiCall({ abi: recoveryBlocks, target: OPEN_PUNT, calls: openedEarlier });
  for (const block of new Set(stored.map(({ openedBlock }) => Number(openedBlock)))) {
    const logs = await options.getLogs({ target: OPEN_PUNT, eventAbi: PositionOpened, fromBlock: block, toBlock: block });
    for (const { swapId, swapState } of logs) positions[swapId] = swapState;
  }

  for (const { swapId } of [...opened, ...closed]) {
    const position = positions[swapId];
    if (!position) throw new Error(`openPunt: no opening found for position ${swapId}`);
    if (position.swapper === position.matcher) continue;
    // Notional is in the position's collateral. Only USDC and ETH (the null address) are counted.
    if (![ADDRESSES.null, ADDRESSES.base.USDC.toLowerCase()].includes(position.collatToken.toLowerCase())) continue;
    dailyVolume.add(position.collatToken, position.notional);
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BASE],
  start: "2026-09-16",
  methodology: {
    Volume:
      "Notional of openPunt positions, counted once when a position opens and once when it closes, in its USDC or ETH collateral. Liquidations are excluded.",
  },
};

export default adapter;
