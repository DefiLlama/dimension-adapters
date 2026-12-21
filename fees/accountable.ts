import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";

const config: Record<string, { factories: string[], start: string }> = {
  [CHAIN.MONAD]: {
    factories: [
      "0x606556A6B544ecDcbf15aF73A63B67516dc16Ad7",
      "0x8a5Caf00C3EB20aEC11Fc35C153a8601Cd127fEd",
      "0x2f5CAc28cf80D465d7C8D67a49c8e36710a4B83B",
      "0x4927Ce3402035b801A1bEdDC498b7fb2fe9eA181",
      "0x9f1EB2be7b6a7e611c270bbdb0A3358786769518",
      "0x8731e1caf2b8159C9dbcd496C07211A20B5f277A", // collateral fixed-term factory (BIMA vaults)
    ],
    start: "2025-11-27",
  },
  [CHAIN.ETHEREUM]: {
    factories: [
      "0x333a12e2B519DA16EBE75012d54574C16ef4463f",
      "0xDAc0e7EffB16B249d1Bb672D25D7827481Be2081",
      "0x2A7F22f81A3d301b8f0EAf4f09a78558c91Fc69a",
      "0xB4082B8126AF8B5345CfB159AC5d4b4F05F54bC5",
      "0xC0f778b51bF9751BBccBF4e78A107026aDaDbe43",
      "0xcC2Af6B6B3a888D96166205B9bA27d7dba3a67DE",
    ],
    start: "2026-01-16",
  },
  // Base was commented out on the assumption that Accountable had no active vault
  // left on this chain. That is no longer true: Yieldpoint yUTY (vault
  // 0x4C18E2bb..., strategy 0xC2e2944d...) is live and OPEN_TERM, holding ~1,000,043
  // yUTY with a 30000 (3%) performanceFee and a 100% protocolSplit, so it does accrue
  // protocol revenue. Re-enabled 2026-09-18.
  // CAVEAT: this currently books ~$0 regardless, because DefiLlama has no price for
  // yUTY (0xBa515EEd...) -- coins.llama.fi returns an empty object for it, so every
  // yUTY-denominated amount values to zero. The other three base vaults hold dust
  // (2 USDC, 58 USDC, 0). The numbers here start being meaningful only once yUTY is
  // priced; the enumeration is wired up now so that happens with no further change.
  [CHAIN.BASE]: {
    factories: [
      "0x2A7F22f81A3d301b8f0EAf4f09a78558c91Fc69a",
      "0xB4082B8126AF8B5345CfB159AC5d4b4F05F54bC5",
      "0xC0f778b51bF9751BBccBF4e78A107026aDaDbe43",
      "0xcC2Af6B6B3a888D96166205B9bA27d7dba3a67DE",
    ],
    start: "2026-04-20",
  },
  [CHAIN.ARBITRUM]: {
    factories: [
      "0x2A7F22f81A3d301b8f0EAf4f09a78558c91Fc69a",
      "0xB4082B8126AF8B5345CfB159AC5d4b4F05F54bC5",
      "0xC0f778b51bF9751BBccBF4e78A107026aDaDbe43",
      "0x333a12e2B519DA16EBE75012d54574C16ef4463f",
      "0xDAc0e7EffB16B249d1Bb672D25D7827481Be2081",
    ],
    start: "2026-02-13",
  },
  [CHAIN.ROBINHOOD]: {
    factories: [
      "0x017273Eeb06Ee9f863020269417DB9559FD94173",
      "0x474B612F970491801743BF0e4B9153620FC36096",
      "0xA4d6a4aD35fc632aEE1dC48A2aEc2aaa37B51F9f",
    ],
    start: "2026-07-22",
  },
  [CHAIN.CITREA]: {
    factories: [
      "0x4927Ce3402035b801A1bEdDC498b7fb2fe9eA181",
      "0x2f5CAc28cf80D465d7C8D67a49c8e36710a4B83B",
      "0x9f1EB2be7b6a7e611c270bbdb0A3358786769518",
    ],
    start: "2026-04-21",
  },
  [CHAIN.BSC]: {
    factories: [
      "0xd51FaCdE443729A8302A8138f3e050e831Db413D",
      "0x6E659cD796aAB41419C70def7748Fff37Bf3967a",
      "0xdBdbb4F6B80CA00B2a8B1f929C1957eCecd1BAaB",
      "0xF9a0197f9dB6bd8171EBa53D21cb098597D23871",
    ],
    start: "2026-09-23",
  },
  [CHAIN.PHAROS]: {
    factories: [
      "0x2A7F22f81A3d301b8f0EAf4f09a78558c91Fc69a",
      "0xB4082B8126AF8B5345CfB159AC5d4b4F05F54bC5",
      "0xC0f778b51bF9751BBccBF4e78A107026aDaDbe43",
    ],
    start: "2026-09-15",
  },
};

// The two looping vaults on monad are EOA-deployed, so enumeration does not reach
// them, and they are deliberately NOT added here:
//   aHYPER Looping Vault    vault 0x23b148d8f389C5821739381f1FF87bB7e1162566, strategy 0xE19b272b2fe4a54103A41F9B1c65dB3D2F6d886D
//   aHyperBTC Looping Vault vault 0x721928108fA84aE8A13545BFEe3e6958626Cee60, strategy 0x3d60d5786Fbe59B8cD5370c6280bE65B572EcA3b
// Each one loops the shares of an Accountable vault this adapter already tracks
// (aHYPER = Hyperithm Delta Neutral Vault, aHyperBTC = Hyperithm Delta Neutral
// cbBTC Vault) as Morpho collateral. Their yield is that vault's yield on the
// looped shares, already booked under it, net of the Morpho borrow cost, so
// counting them here would double count. They charge no fee of their own either:
// neither strategy has minted fee shares since deployment.
const EXTRA_STRATEGIES: Record<string, { address: string, deployedOn: string }[]> = {};

const abis = {
  getStrategiesCount: "function getStrategiesCount() view returns (uint256)",
  getStrategiesPaginated:
    "function getStrategiesPaginated(uint256,uint256) view returns (address[])",
  scaleFactor: "function scaleFactor() view returns (uint256)",
  vault: "function vault() view returns (address)",
  feeManager: "function feeManager() view returns (address)",
  netPrincipal: "function netPrincipal() view returns (uint256)",
  asset: "function asset() view returns (address)",
  totalSupply: "function totalSupply() view returns (uint256)",
  convertToAssets: "function convertToAssets(uint256) view returns (uint256)",
  performanceFee: "function performanceFee(address) view returns (uint256)",
  managerSplit: "function managerSplit(address,bool) view returns (uint256)",
  managerSplitLegacy: "function managerSplit(address) view returns (uint256)",
  // Absent on v1.0 strategies (no version() at all) — a failed read is treated
  // as "legacy", same convention as managementFee/managerSplit below.
  version: "function version() view returns (uint256)",
  treasury: "function treasury() view returns (address)",
  delinquencyStartTime:
    "function delinquencyStartTime() view returns (uint256)",
  penaltiesEnabled: "function penaltiesEnabled() view returns (bool)",
  loan: "function loan() view returns ((uint256 minDeposit,uint256 minRedeem,uint256 maxCapacity,uint256 minCapacity,uint256 reserveThreshold,uint256 outstandingPrincipal,uint256 outstandingInterest,uint256 drawableFunds,uint256 interestRate,uint256 lateInterestPenalty,uint256 claimableInterest,uint256 interestInterval,uint256 startTime,uint256 termsSetTime,uint256 termsUpdateTime,uint256 duration,uint256 depositPeriod,uint256 acceptGracePeriod,uint256 withdrawalPeriod,uint256 lateInterestGracePeriod))",
  feeSharesMinted:
    "event FeeSharesMinted(address indexed recipient, uint256 shares)",
  upgraded: "event Upgraded(address indexed implementation)",
  escrow: "function escrow() view returns (address)",
  upfrontFeeCollected:
    "event UpfrontFeeCollected(uint256 managerAmount, uint256 protocolAmount, uint256 totalFee)",
};

// `scaleFactor()` on the credit strategies is an accrual index scaled by 1e36,
// not the 1e18 that is usual elsewhere.
const PRECISION = 10n ** 36n;
// Accountable's FeeManager expresses every fee and every split against 1e6, so
// these are not basis points: a `performanceFee` of 100_000 is 10% and a
// `managerSplit` of 500_000 is an even split.
const FEE_DENOMINATOR = 1_000_000n;
const DEPOSITORS = "Earnings To Depositors";
const MANAGER = "Fees To Vault Manager";
const PROTOCOL = "Fees To Protocol";

const big = (v: any) => (v === null || v === undefined ? 0n : BigInt(v));

const listStrategies = async (options: FetchOptions): Promise<string[]> => {
  const api = options.toApi;
  const factories = config[api.chain]?.factories || [];
  const counts = await api.multiCall({
    abi: abis.getStrategiesCount,
    calls: factories,
    permitFailure: true,
  });

  // A single null is expected: the factories are CREATE2-deployed, so the same
  // address is listed on every chain and reverts on the ones it was never
  // deployed to. All of them failing is an RPC problem, not an empty chain.
  if (factories.length && counts.every((c: any) => c === null))
    throw new Error(
      `Accountable: every factory call failed on ${api.chain}, refusing to report zero`,
    );

  const pages = factories
    .map((target, i) => ({ target, count: Number(counts[i] || 0) }))
    .filter((f) => f.count > 0)
    .map((f) => ({ target: f.target, params: [0, f.count] }));

  const lists = pages.length
    ? await api.multiCall({
      abi: abis.getStrategiesPaginated,
      calls: pages,
      permitFailure: true,
    })
    : [];

  // A page is only requested for a factory that reported a non-zero count, so a
  // null here is a failed read and must not be silently treated as no vaults.
  const seen = new Set<string>();
  lists.forEach((list: any, i: number) => {
    if (!list)
      throw new Error(
        `Accountable: could not list strategies of ${pages[i].target} on ${api.chain}`,
      );
    for (const s of list) seen.add(s.toLowerCase());
  });
  for (const s of EXTRA_STRATEGIES[api.chain] || []) {
    if (options.dateString >= s.deployedOn) {
      seen.add(s.address.toLowerCase());
    }
  }
  return Array.from(seen);
};

const fetch = async (options: FetchOptions) => {
  const { fromApi, toApi, createBalances } = options;

  const strategies = await listStrategies(options);
  if (!strategies.length)
    return {
      dailyFees: createBalances(),
      dailyUserFees: createBalances(),
      dailySupplySideRevenue: createBalances(),
      dailyRevenue: createBalances(),
      dailyProtocolRevenue: createBalances(),
    };

  const sfStart = await fromApi.multiCall({
    abi: abis.scaleFactor,
    calls: strategies,
    permitFailure: true,
  });
  const sfEnd = await toApi.multiCall({
    abi: abis.scaleFactor,
    calls: strategies,
    permitFailure: true,
  });
  const loansStart = await fromApi.multiCall({
    abi: abis.loan,
    calls: strategies,
    permitFailure: true,
  });
  const loansEnd = await toApi.multiCall({
    abi: abis.loan,
    calls: strategies,
    permitFailure: true,
  });
  const feeManagers = await toApi.multiCall({
    abi: abis.feeManager,
    calls: strategies,
    permitFailure: true,
  });
  const vaults = await toApi.multiCall({
    abi: abis.vault,
    calls: strategies,
    permitFailure: true,
  });
  const npStart = await fromApi.multiCall({
    abi: abis.netPrincipal,
    calls: strategies,
    permitFailure: true,
  });
  const npEnd = await toApi.multiCall({
    abi: abis.netPrincipal,
    calls: strategies,
    permitFailure: true,
  });
  const delinqStart = await toApi.multiCall({
    abi: abis.delinquencyStartTime,
    calls: strategies,
    permitFailure: true,
  });
  const penaltiesOn = await toApi.multiCall({
    abi: abis.penaltiesEnabled,
    calls: strategies,
    permitFailure: true,
  });
  const escrows = await toApi.multiCall({
    abi: abis.escrow,
    calls: strategies,
    permitFailure: true,
  });

  const lending: number[] = [];
  const priced: number[] = [];
  const upfront: number[] = [];
  strategies.forEach((_, i) => {
    // Every strategy has a vault, so a null here is a failed read rather than a
    // strategy to skip, and skipping it would drop its whole day of yield.
    if (!vaults[i])
      throw new Error(
        `Accountable: could not read the vault of ${strategies[i]} on ${options.chain}`,
      );
    // `scaleFactor()` only exists on the credit strategies, so a revert is the
    // classification signal here rather than a failed read. It is taken at the
    // closing block alone: a strategy created mid-window answers at the end but
    // not at the start, and requiring both would route it down the wrong path.
    // `escrow()` only exists on the collateral fixed-term strategies, which
    // answer neither `scaleFactor()` nor carry a share price worth measuring:
    // their only charge is a one-off fee taken at loan acceptance, and on the
    // share-price path that fee would read as a loss to depositors.
    if (escrows[i]) upfront.push(i);
    else if (sfEnd[i] !== null) lending.push(i);
    else priced.push(i);
  });

  const dailyFees = createBalances();
  const dailySupplySideRevenue = createBalances();
  const dailyProtocolRevenue = createBalances();

  const book = (
    token: string,
    interest: bigint,
    manager: bigint,
    protocol: bigint,
    metric: string,
  ) => {
    const depositors = interest - manager - protocol;
    dailyFees.add(token, interest, metric);
    dailySupplySideRevenue.add(token, depositors, DEPOSITORS);
    dailySupplySideRevenue.add(token, manager, MANAGER);
    dailyProtocolRevenue.add(token, protocol, PROTOCOL);
  };

  // Interest is the debt shares (`loan().outstandingPrincipal`) times the change
  // in the accrual index `scaleFactor()`, which also carries the late penalty.
  // Only a strategy created inside the window, whose index cannot be read at
  // the opening block, falls back to an estimate on the principal actually
  // drawn. The current strategy generation exposes it as `netPrincipal()`; the
  // first one does not, and the
  // debt it does expose is stored scaled by the accrual index, which brackets
  // the answer: `outstandingPrincipal` is the value if every draw happened at
  // today's index, `outstandingPrincipal * index` the value if every draw
  // happened at index 1. Under roughly uniform draws the average index at draw
  // sits at the midpoint, which is what is taken below; measured against the
  // reference series on two spread dates it landed within 1.6%.
  const drawn = (np: any, loan: any, sf: any) => {
    if (np !== null && np !== undefined) return big(np);
    if (!loan) return 0n;
    const scaled = big(loan.outstandingPrincipal);
    const index = big(sf);
    if (index <= PRECISION) return scaled;
    return (scaled * (PRECISION + index)) / (2n * PRECISION);
  };

  const elapsed = BigInt(
    Math.round(options.endTimestamp - options.startTimestamp),
  );
  const YEAR = 365n * 86400n;

  const DAY = 86400n;
  const windowStart = BigInt(Math.round(options.startTimestamp));
  const windowEnd = BigInt(Math.round(options.endTimestamp));

  const analyticInterest = (i: number, base: bigint) => {
    const loan = loansEnd[i] || loansStart[i];
    if (!loan) return 0n;
    const rate = big(loan.interestRate);

    let penaltySeconds = 0n;
    const started = big(delinqStart[i]);
    if (penaltiesOn[i] && started > 0n) {
      const penaltyFrom = started + big(loan.lateInterestGracePeriod);
      const from = penaltyFrom > windowStart ? penaltyFrom : windowStart;
      if (windowEnd > from) penaltySeconds = windowEnd - from;
      if (penaltySeconds > elapsed) penaltySeconds = elapsed;
    }
    const penalty = penaltySeconds > 0n ? big(loan.lateInterestPenalty) : 0n;

    // The two rates run on different periods, and the contract's own accrual
    // reflects that: its interest term divides `interestRate` by a year, while
    // its penalty term divides `lateInterestPenalty` by a single day. So
    // `interestRate` is prorated over YEAR and `lateInterestPenalty` over DAY,
    // both against FEE_DENOMINATOR.
    return (
      (base * (rate * elapsed * DAY + penalty * penaltySeconds * YEAR)) /
      (YEAR * DAY * FEE_DENOMINATOR)
    );
  };

  const active = lending
    .map((i) => {
      const base =
        (drawn(npStart[i], loansStart[i], sfStart[i]) +
          drawn(npEnd[i], loansEnd[i], sfEnd[i])) /
        2n;
      // `scaleFactor()` is read at the closing block for every strategy here, so
      // a readable opening index means the strategy existed at both ends.
      const indexed = sfStart[i] !== null;
      if (indexed && (!loansStart[i] || !loansEnd[i]))
        throw new Error(
          `Accountable: could not read the loan of ${strategies[i]} on ${options.chain}`,
        );
      // the index applies to debt shares (debt = shares * index); netPrincipal() is in assets.
      // The first generation (no `netPrincipal()`) returns its stored index, which
      // only moves when the strategy is touched, and that catch-up accrues on the
      // shares held before the touch, so it takes the opening shares.
      const shares =
        npStart[i] !== null && npEnd[i] !== null
          ? (big(loansStart[i]?.outstandingPrincipal) +
              big(loansEnd[i]?.outstandingPrincipal)) /
            2n
          : big(loansStart[i]?.outstandingPrincipal);
      const interest = indexed
        ? (shares * (big(sfEnd[i]) - big(sfStart[i]))) / PRECISION
        : analyticInterest(i, base);
      const debt =
        loansEnd[i] && sfEnd[i]
          ? (big(loansEnd[i].outstandingPrincipal) * big(sfEnd[i])) / PRECISION
          : 0n;
      return { i, interest, aum: debt > 0n ? debt : base };
    })

  const orphan = [...active.map((a) => a.i), ...priced].find(
    (i) => !feeManagers[i],
  );
  if (orphan !== undefined)
    throw new Error(
      `Accountable: no feeManager for ${strategies[orphan]} on ${options.chain}, refusing to book its yield as fee-free`,
    );

  // Not tracked: the credit strategies' establishment fee, paid in the asset on
  // repayment through `FeeManager.collect` and kept in full by the protocol.
  // No live vault sets one (`establishmentFee` is 0 on all of them as of
  // 2026-10-19), so it books nothing today.
  if (active.length) {
    const fmCall = (abi: string, extra?: boolean) =>
      toApi.multiCall({
        abi,
        calls: active.map((a) => ({
          target: feeManagers[a.i],
          params: (extra === undefined
            ? [strategies[a.i]]
            : [strategies[a.i], extra]) as any,
        })),
        permitFailure: true,
      });

    const assets = await toApi.multiCall({
      abi: abis.asset,
      calls: active.map((a) => vaults[a.i]),
      permitFailure: true,
    });
    const perfFees = await fmCall(abis.performanceFee);
    const perfSplits = await fmCall(abis.managerSplit, true);
    const legacySplits = await fmCall(abis.managerSplitLegacy);
    const treasuries = await toApi.multiCall({
      abi: abis.treasury,
      calls: active.map((a) => feeManagers[a.i]),
      permitFailure: true,
    });

    // version() gates the fee-delivery mechanism, mirroring backend_new's
    // ManagerFeeService._SHARE_FEE_MIN_VERSION: a v2+ strategy never leaves a
    // fee balance in the FeeManager — performanceFee()/managementFee() are
    // just rates — every crystallization mints vault shares straight to the
    // recipient (FeeSharesMinted), so it has to be read from that event
    // rather than estimated off accrued interest. Confirmed on monad
    // 2026-09-08: the Hyperithm Delta Neutral Vault's (strategy
    // 0xD0943c76ee287793559c1dF82E5B2B858Dd01Ef3) FeeManager switched that day from a
    // performanceFee-only config to management-fee-only, and its strategy
    // minted FeeSharesMinted for the very first time in the SAME transaction —
    // a one-off catch-up of months of previously-accrued, not-yet-crystallized
    // performance fee (~$570k) that a notional formula would never see, and
    // would keep missing on every ordinary day after (management fee is never
    // realized as a FeeManager balance on these contracts). A failed read is
    // treated as "legacy" (v1.0), the same convention as the managementFee/
    // managerSplit absences below.
    const versions = await toApi.multiCall({
      abi: abis.version,
      calls: active.map((a) => strategies[a.i]),
      permitFailure: true,
    });
    const shareFee = active.map((_, k) => Number(versions[k] || 0) >= 2);

    const shareFeeTargets = active
      .filter((_, k) => shareFee[k])
      .map((a) => strategies[a.i]);
    const mintLogs = shareFeeTargets.length
      ? await options.getLogs({
          targets: shareFeeTargets,
          eventAbi: abis.feeSharesMinted,
          entireLog: true,
          parseLog: true,
        })
      : [];
    // A contract upgrade (UUPS `Upgraded`) can bundle, in the SAME transaction,
    // a one-off mint that migrates value already accrued and reported under
    // the OLD fee model — not fresh income earned today. Confirmed on monad
    // 2026-09-08: Hyperithm Delta Neutral's Upgraded + Initialized(v3) + Initialized(v4) +
    // FeeStructureSet + both FeeSharesMinted events (400,699.82 to the manager,
    // 133,566.61 to treasury) all fired in one execTransaction. That value was
    // already recognized day by day under the prior performanceFee formula
    // (see the legacy path below); booking it again here on the settlement day
    // would double-count it. Excluded by transaction hash, not by date, so an
    // ordinary same-day mint that happens to land after the upgrade still
    // counts normally.
    const upgradeTxs = shareFeeTargets.length
      ? await options.getLogs({
          targets: shareFeeTargets,
          eventAbi: abis.upgraded,
          entireLog: true,
        })
      : [];
    const migrationTxHashes = new Set(
      (upgradeTxs || []).map(
        (log) => `${log.address.toLowerCase()}:${log.transactionHash.toLowerCase()}`,
      ),
    );

    // Grouped by (strategy, recipient): the recipient is the ground truth for
    // manager-vs-protocol attribution. A split ratio read at the end of the
    // window is not — Hyperithm Delta Neutral's very first mint paid out under the OLD split,
    // in the same transaction that changed the split to the new one.
    const mintedByRecipient: Record<string, Record<string, bigint>> = {};
    for (const log of mintLogs || []) {
      const strategyKey = log.address.toLowerCase();
      if (migrationTxHashes.has(`${strategyKey}:${log.transactionHash.toLowerCase()}`))
        continue;
      const recipientKey = (log.args.recipient as string).toLowerCase();
      mintedByRecipient[strategyKey] ??= {};
      mintedByRecipient[strategyKey][recipientKey] =
        (mintedByRecipient[strategyKey][recipientKey] || 0n) +
        BigInt(log.args.shares);
    }

    const mintedTotals = active.map((a) => {
      const byRecipient = mintedByRecipient[strategies[a.i].toLowerCase()];
      if (!byRecipient) return 0n;
      return Object.values(byRecipient).reduce((sum, s) => sum + s, 0n);
    });
    const mintedValues = await toApi.multiCall({
      abi: abis.convertToAssets,
      calls: active.map((a, k) => ({
        target: vaults[a.i],
        params: [mintedTotals[k].toString()],
      })),
      permitFailure: true,
    });

    active.forEach((a, k) => {
      const token = assets[k];
      if (!token)
        throw new Error(
          `Accountable: could not read the asset of ${strategies[a.i]} on ${options.chain}`,
        );

      if (shareFee[k]) {
        const totalShares = mintedTotals[k];
        if (totalShares === 0n) {
          // Nothing crystallized this window — a real zero, not a gap to estimate.
          book(token, a.interest, 0n, 0n, METRIC.BORROW_INTEREST);
          return;
        }
        if (mintedValues[k] === null)
          throw new Error(
            `Accountable: could not convert minted fee shares to assets for ${strategies[a.i]} on ${options.chain}`,
          );
        const treasury = (treasuries[k] || "").toLowerCase();
        if (!treasury)
          throw new Error(
            `Accountable: could not read the treasury of feeManager ${feeManagers[a.i]} on ${options.chain}, refusing to attribute a real fee mint for ${strategies[a.i]}`,
          );
        const byRecipient =
          mintedByRecipient[strategies[a.i].toLowerCase()] || {};
        let protocolShares = 0n;
        for (const [recipient, shares] of Object.entries(byRecipient)) {
          if (recipient === treasury) protocolShares += shares;
        }
        const mintedValue = big(mintedValues[k]);
        const protocol = (mintedValue * protocolShares) / totalShares;
        const manager = mintedValue - protocol;
        // Gross stays the window's own interest, full stop — a mint can
        // crystallize months of prior accrual in one shot (the Hyperithm
        // Delta Neutral catch-up above), and `book()`'s depositors leg is what absorbs that:
        // it can go negative on such a day rather than being floored at zero.
        // `allowNegativeValue` is set for exactly this.
        book(token, a.interest, manager, protocol, METRIC.BORROW_INTEREST);
        return;
      }

      // Legacy (v1.0) path: fee accrues as an estimate against interest and is
      // claimed later via Collected — unchanged.
      if (perfFees[k] === null)
        throw new Error(
          `Accountable: could not read the performance fee of ${strategies[a.i]} on ${options.chain}`,
        );
      if (perfSplits[k] === null && legacySplits[k] === null)
        throw new Error(
          `Accountable: could not read the manager split of ${strategies[a.i]} on ${options.chain}`,
        );

      const perfFee = (a.interest * big(perfFees[k])) / FEE_DENOMINATOR;
      const perfSplit = big(perfSplits[k] ?? legacySplits[k]);
      const manager = (perfFee * perfSplit) / FEE_DENOMINATOR;

      book(token, a.interest, manager, perfFee - manager, METRIC.BORROW_INTEREST);
    });
  }

  if (priced.length) {
    const pricedVaults = priced.map((i) => vaults[i]);
    const supply0 = await fromApi.multiCall({
      abi: abis.totalSupply,
      calls: pricedVaults,
      permitFailure: true,
    });
    // A vault deployed mid-window cannot be read at the opening block at all,
    // and that is the one case where a missing opening supply is legitimate
    // rather than a failed read. This distinguishes the two.
    const openedBefore = await fromApi.multiCall({
      abi: abis.asset,
      calls: pricedVaults,
      permitFailure: true,
    });
    const assetAddrs = await toApi.multiCall({
      abi: abis.asset,
      calls: pricedVaults,
      permitFailure: true,
    });
    const mintLogs = await options.getLogs({
      targets: priced.map((i) => strategies[i]),
      eventAbi: abis.feeSharesMinted,
      entireLog: true,
      parseLog: true,
    });

    // Grouped by `log.address` rather than by call index: `getLogs` does not
    // align its result with the target array, and indexing it would attribute
    // one strategy's mints to another. Within a strategy, grouped by recipient:
    // the recipient is what tells the treasury's share from the manager's.
    const pricedMintedByRecipient: Record<string, Record<string, bigint>> = {};
    for (const log of mintLogs || []) {
      const strategyKey = log.address.toLowerCase();
      const recipientKey = (log.args.recipient as string).toLowerCase();
      pricedMintedByRecipient[strategyKey] ??= {};
      pricedMintedByRecipient[strategyKey][recipientKey] =
        (pricedMintedByRecipient[strategyKey][recipientKey] || 0n) +
        BigInt(log.args.shares);
    }
    const minted = priced.map((i) =>
      Object.values(pricedMintedByRecipient[strategies[i].toLowerCase()] || {})
        .reduce((sum, s) => sum + s, 0n),
    );
    const pricedTreasuries = await toApi.multiCall({
      abi: abis.treasury,
      calls: priced.map((i) => feeManagers[i]),
      permitFailure: true,
    });

    const openAssets = await fromApi.multiCall({
      abi: abis.convertToAssets,
      calls: pricedVaults.map((v, k) => ({
        target: v,
        params: [supply0[k] || 0],
      })),
      permitFailure: true,
    });
    const closeAssets = await toApi.multiCall({
      abi: abis.convertToAssets,
      calls: pricedVaults.map((v, k) => ({
        target: v,
        params: [supply0[k] || 0],
      })),
      permitFailure: true,
    });
    const mintedAssets = await toApi.multiCall({
      abi: abis.convertToAssets,
      calls: pricedVaults.map((v, k) => ({
        target: v,
        params: [minted[k].toString()],
      })),
      permitFailure: true,
    });
    priced.forEach((_, k) => {
      const token = assetAddrs[k];
      if (!token)
        throw new Error(
          `Accountable: could not read the asset of ${strategies[priced[k]]} on ${options.chain}`,
        );
      // Reading the opening supply as zero would price the whole window off a
      // zero share amount and report no yield at all, so it is only allowed
      // where the vault did not yet exist at that block.
      if (supply0[k] === null && openedBefore[k] !== null)
        throw new Error(
          `Accountable: could not read the opening supply of ${pricedVaults[k]} on ${options.chain}`,
        );
      const depositors = big(closeAssets[k]) - big(openAssets[k]);
      const gross = depositors + big(mintedAssets[k]);

      // The fee is booked from the shares the strategy actually minted, not
      // from `gross * performanceFee`. The performance fee is only charged on
      // the share price above the high-water mark (`peakSharePrice`), and the
      // management fee is charged on total assets regardless of performance,
      // so a rate applied to the day's NAV change would book a fee on a
      // recovery below the peak, a negative fee on a down day, and no
      // management fee at all. Every accrual (NAV publish, deposit, redeem
      // request) mints both fees straight to the manager and the treasury, so
      // the mints are the exact amount charged; a window with no mint charged
      // nothing. Fixed-term strategies also land on this path but pay their
      // fees in the asset through `FeeManager.collect` on each interest
      // payment rather than as minted shares, so their fees are not tracked
      // here; none is live as of 2026-10-19.
      const totalShares = minted[k];
      if (totalShares === 0n) {
        book(token, gross, 0n, 0n, METRIC.ASSETS_YIELDS);
        return;
      }
      if (mintedAssets[k] === null)
        throw new Error(
          `Accountable: could not convert minted fee shares to assets for ${strategies[priced[k]]} on ${options.chain}`,
        );
      const treasury = (pricedTreasuries[k] || "").toLowerCase();
      if (!treasury)
        throw new Error(
          `Accountable: could not read the treasury of feeManager ${feeManagers[priced[k]]} on ${options.chain}, refusing to attribute a real fee mint for ${strategies[priced[k]]}`,
        );
      const byRecipient =
        pricedMintedByRecipient[strategies[priced[k]].toLowerCase()] || {};
      const protocolShares = byRecipient[treasury] || 0n;
      const mintedValue = big(mintedAssets[k]);
      const protocol = (mintedValue * protocolShares) / totalShares;
      const manager = mintedValue - protocol;
      book(token, gross, manager, protocol, METRIC.ASSETS_YIELDS);
    });
  }

  // Collateral fixed-term: interest is forced to zero, and the only charge is
  // the management fee, taken once out of the principal when the borrower
  // accepts (`principal * rate * duration / (1e6 * 365 days)`) and paid
  // straight to the manager and the treasury, as `UpfrontFeeCollected` states.
  // The rate it used is snapshotted into internal storage with no getter, so
  // the event is the only exact record of the amount. It is spread evenly over
  // the loan term rather than booked on the acceptance day, which keeps this
  // path on the same accrual basis as the other two; the term is fixed at
  // acceptance, so the slices add up to exactly the fee charged.
  if (upfront.length) {
    const upfrontAssets = await toApi.multiCall({
      abi: abis.asset,
      calls: upfront.map((i) => vaults[i]),
      permitFailure: true,
    });

    const accepted: { i: number; k: number; start: bigint; duration: bigint; covered: bigint }[] = [];
    upfront.forEach((i, k) => {
      const loan = loansEnd[i];
      if (!loan)
        throw new Error(
          `Accountable: could not read the loan of ${strategies[i]} on ${options.chain}`,
        );
      // `startTime` stays zero until the loan is accepted, and acceptance is
      // what charges the fee.
      const start = big(loan.startTime);
      const duration = big(loan.duration);
      if (start === 0n || duration === 0n) return;
      const end = start + duration;
      const from = start > windowStart ? start : windowStart;
      const to = end < windowEnd ? end : windowEnd;
      if (to <= from) return;
      accepted.push({ i, k, start, duration, covered: to - from });
    });

    if (accepted.length) {
      const starts = accepted.map((a) => Number(a.start));
      const [fromBlock, latestBlock, closeBlock] = await Promise.all([
        options.getBlock(Math.min(...starts) - 3600, options.chain, {}),
        options.getBlock(Math.max(...starts) + 3600, options.chain, {}),
        options.getToBlock(),
      ]);
      const logs = await options.getLogs({
        targets: accepted.map((a) => strategies[a.i]),
        eventAbi: abis.upfrontFeeCollected,
        fromBlock,
        toBlock: Math.min(latestBlock, closeBlock),
        entireLog: true,
        parseLog: true,
        cacheInCloud: true,
      });

      const acceptance: Record<string, any> = {};
      for (const log of logs || []) {
        const key = log.address.toLowerCase();
        const prev = acceptance[key];
        if (!prev || Number(log.blockNumber) > Number(prev.blockNumber))
          acceptance[key] = log;
      }

      accepted.forEach(({ i, k, duration, covered }) => {
        const log = acceptance[strategies[i].toLowerCase()];
        // Acceptance always emits it, a zero fee included, so a miss is a
        // failed read rather than a free loan.
        if (!log)
          throw new Error(
            `Accountable: no UpfrontFeeCollected for accepted loan ${strategies[i]} on ${options.chain}, refusing to report zero`,
          );

        const token = upfrontAssets[k];
        if (!token)
          throw new Error(
            `Accountable: could not read the asset of ${strategies[i]} on ${options.chain}`,
          );
        const manager = (big(log.args.managerAmount) * covered) / duration;
        const protocol = (big(log.args.protocolAmount) * covered) / duration;
        book(token, manager + protocol, manager, protocol, METRIC.MANAGEMENT_FEES);
      });
    }
  }

  return {
    dailyFees,
    dailyUserFees: dailyFees,
    dailySupplySideRevenue,
    dailyRevenue: dailyProtocolRevenue,
    dailyProtocolRevenue,
  };
};

const methodology = {
  Fees: "Value earned by Accountable vaults over the day, read on chain: for credit vaults the interest accrued by borrowers, for NAV, looping and fixed-term vaults the increase in share price plus the fee shares minted out of it, and for collateral fixed-term vaults the one-off management fee charged at loan acceptance, spread evenly over the loan term.",
  Revenue:
    "The Accountable protocol's share of the performance and management fees.",
  ProtocolRevenue:
    "The Accountable protocol's share of the performance and management fees.",
  SupplySideRevenue:
    "Value paid to vault depositors, plus the vault manager's share of the fees, which leaves the protocol and is not protocol revenue.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]:
      "Interest accrued by borrowers on drawn credit vault capital, before fees are taken out of it.",
    [METRIC.ASSETS_YIELDS]:
      "Yield accrued by NAV, looping and fixed-term vaults, measured as share price appreciation, before fees are taken out of it.",
    [METRIC.MANAGEMENT_FEES]:
      "Management fee on collateral fixed-term vaults, charged once out of the deposited collateral when the borrower accepts the loan and spread evenly over the loan term. These vaults pay no interest.",
  },
  Revenue: {
    [PROTOCOL]:
      "The Accountable protocol's share of the performance and management fees charged on vault earnings.",
  },
  ProtocolRevenue: {
    [PROTOCOL]:
      "The Accountable protocol's share of the performance and management fees charged on vault earnings.",
  },
  SupplySideRevenue: {
    [DEPOSITORS]:
      "Borrow interest or vault yield distributed to depositors, net of fees.",
    [MANAGER]:
      "The vault manager's share of the performance and management fees. The manager is an external party running the strategy, so this is a cost of funds rather than protocol revenue.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  pullHourly: true,
  adapter: config,
  methodology,
  breakdownMethodology,
  allowNegativeValue: true, // vault prices can fall
};

export default adapter;
