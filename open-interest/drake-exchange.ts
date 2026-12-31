/**
 * Drake Exchange (Monad) open-interest adapter.
 *
 * Reads per-instrument long/short open interest directly from the PlatformManager
 * contract at the end of each period and reports:
 *   - openInterestAtEnd      = sum over instruments of (long + short) / 2
 *   - longOpenInterestAtEnd  = sum over instruments of long OI
 *   - shortOpenInterestAtEnd = sum over instruments of short OI
 */
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

/** PlatformManager proxy on Monad mainnet; owns OI state and the instrument registry. */
const PLATFORM_MANAGER = "0x7940575377C3c2ABdA23813c123b4C880E217d6d";
/** Settlement token; every OI value returned by PlatformManager is denominated in it. */
const AUSD = ADDRESSES.monad.AUSD;

/** PlatformManager view ABIs used by this adapter. */
const ABI = {
    /** Next unassigned instrument id; live instrument ids are 1 .. nextInstId-1. */
    nextInstId: "function nextInstId() view returns (uint256)",
    /** Long-side notional OI for one instrument, in AUSD base units. */
    openInterestLong:
        "function openInterestLong(uint256 _instId) view returns (uint256)",
    /** Short-side notional OI for one instrument, in AUSD base units. */
    openInterestShort:
        "function openInterestShort(uint256 _instId) view returns (uint256)",
};

/**
 * Fetches end-of-period open interest. `options.api` is pinned to the period-end block.
 *
 * @param options DefiLlama fetch options for the period.
 * @returns `openInterestAtEnd`, `longOpenInterestAtEnd`, `shortOpenInterestAtEnd` as Balances.
 * An instrument whose view reverts (stale oracle price at the end block) is skipped.
 */
const fetch = async (options: FetchOptions) => {
    const nextInstId = Number(
        await options.api.call({ target: PLATFORM_MANAGER, abi: ABI.nextInstId }),
    );
    // instrument ids are 1 .. nextInstId-1
    const calls = Array.from({ length: nextInstId - 1 }, (_, i) => ({
        target: PLATFORM_MANAGER,
        params: [i + 1],
    }));
    // A view reverts for an instrument whose oracle price is stale at the end block; that instrument is skipped
    // (both sides, so long and short stay comparable) instead of failing the whole reading.
    const longs = await options.api.multiCall({ abi: ABI.openInterestLong, calls, permitFailure: true });
    const shorts = await options.api.multiCall({ abi: ABI.openInterestShort, calls, permitFailure: true });

    const longOpenInterestAtEnd = options.createBalances();
    const shortOpenInterestAtEnd = options.createBalances();
    let read = 0;
    // Values are already in AUSD base units (6 decimals): size * oracle price / 1e4
    calls.forEach((_, i) => {
        if (longs[i] == null || shorts[i] == null) return;
        read++;
        longOpenInterestAtEnd.add(AUSD, longs[i]);
        shortOpenInterestAtEnd.add(AUSD, shorts[i]);
    });
    // The views price positions with a pull oracle (Pyth) and revert with StalePrice() (0x19abf40e) once nobody has
    // traded for a while: every instrument has reverted since trading stopped on 2026-11-25. A notional that cannot be
    // priced is not zero, so no value is reported for the period; readings resume with the next trade.
    if (calls.length && !read) return {};

    const openInterestAtEnd = longOpenInterestAtEnd.clone();
    openInterestAtEnd.addBalances(shortOpenInterestAtEnd);
    // pool venue with no single-sided field: average the two sides instead of summing them
    openInterestAtEnd.resizeBy(0.5);
    longOpenInterestAtEnd.resizeBy(0.5);
    shortOpenInterestAtEnd.resizeBy(0.5);

    return { openInterestAtEnd, longOpenInterestAtEnd, shortOpenInterestAtEnd };
};

/**
 * Adapter definition. `start` matches the fees adapter's launch date.
 * `pullHourly` is deliberately false: open interest is a point-in-time snapshot, not a flow.
 * Under pullHourly the runner sums the 24 hourly records into the daily value, which would
 * report ~24x the real OI. With daily pulls the single end-of-day reading is stored as-is.
 */
export default {
    version: 2,
    pullHourly: false, // OI is a snapshot; hourly records would be summed into the daily value
    chains: [CHAIN.MONAD],
    start: "2026-07-07",
    fetch,
    methodology: {
        OpenInterest:
            "Average of long and short open interest across all instruments, read from contract state at the end of the period. Values are notional in AUSD (position size x oracle price). Long and short are halved into one figure because there is no single-sided field to read.",
    },
} as SimpleAdapter;
