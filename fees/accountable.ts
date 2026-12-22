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
  // Yieldpoint yUTY (strategy 0xC2e2944d...) has no price yet, so Base books ~$0 until it is priced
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

// Monad looping vaults aHYPER (strategy 0xE19b272b2fe4a54103A41F9B1c65dB3D2F6d886D) and aHyperBTC (strategy 0x3d60d5786Fbe59B8cD5370c6280bE65B572EcA3b)
// are left out: they loop shares of tracked Hyperithm vaults, whose yield is already counted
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
  version: "function version() view returns (uint256)",
  treasury: "function treasury() view returns (address)",
  loan: "function loan() view returns ((uint256 minDeposit,uint256 minRedeem,uint256 maxCapacity,uint256 minCapacity,uint256 reserveThreshold,uint256 outstandingPrincipal,uint256 outstandingInterest,uint256 drawableFunds,uint256 interestRate,uint256 lateInterestPenalty,uint256 claimableInterest,uint256 interestInterval,uint256 startTime,uint256 termsSetTime,uint256 termsUpdateTime,uint256 duration,uint256 depositPeriod,uint256 acceptGracePeriod,uint256 withdrawalPeriod,uint256 lateInterestGracePeriod))",
  feeSharesMinted:
    "event FeeSharesMinted(address indexed recipient, uint256 shares)",
  upgraded: "event Upgraded(address indexed implementation)",
  escrow: "function escrow() view returns (address)",
  upfrontFeeCollected:
    "event UpfrontFeeCollected(uint256 managerAmount, uint256 protocolAmount, uint256 totalFee)",
};

// scaleFactor() is scaled by 1e36
const PRECISION = 10n ** 36n;
// FeeManager fees and splits are out of 1e6 (performanceFee 100_000 = 10%)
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

  // factories share CREATE2 addresses across chains, so a null is a factory not deployed on this chain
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
  const escrows = await toApi.multiCall({
    abi: abis.escrow,
    calls: strategies,
    permitFailure: true,
  });

  const lending: number[] = [];
  const priced: number[] = [];
  const upfront: number[] = [];
  strategies.forEach((_, i) => {
    if (!vaults[i])
      throw new Error(
        `Accountable: could not read the vault of ${strategies[i]} on ${options.chain}`,
      );
    // credit strategies answer scaleFactor() (read at the close so new ones count); collateral fixed-term ones answer escrow()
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

  const windowStart = BigInt(Math.round(options.startTimestamp));
  const windowEnd = BigInt(Math.round(options.endTimestamp));

  // interest = debt shares (`loan().outstandingPrincipal`) * change in `scaleFactor()` / 1e36
  // first-generation strategies (no `netPrincipal()`) store the index and catch it up on the opening shares at the next interaction
  const active = lending.map((i) => {
    if (sfStart[i] === null) return { i, interest: 0n }; // created inside the window
    if (!loansStart[i] || !loansEnd[i])
      throw new Error(
        `Accountable: could not read the loan of ${strategies[i]} on ${options.chain}`,
      );
    const shares =
      npStart[i] !== null
        ? (big(loansStart[i].outstandingPrincipal) + big(loansEnd[i].outstandingPrincipal)) / 2n
        : big(loansStart[i].outstandingPrincipal);
    return { i, interest: (shares * (big(sfEnd[i]) - big(sfStart[i]))) / PRECISION };
  });

  const orphan = [...active.map((a) => a.i), ...priced].find(
    (i) => !feeManagers[i],
  );
  if (orphan !== undefined)
    throw new Error(
      `Accountable: no feeManager for ${strategies[orphan]} on ${options.chain}, refusing to book its yield as fee-free`,
    );

  // not tracked: establishmentFee via FeeManager.collect, 0 on every strategy as of 2026-10-19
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

    // v2+ strategies mint fees as vault shares (FeeSharesMinted); older ones, or a failed version() read, apply performanceFee to interest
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
    // mints inside an Upgraded tx migrate fees already booked under the old fee model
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

    // the recipient, not the split read at window end, tells protocol from manager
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
        // a mint can crystallize earlier accrual, so depositors can go negative here
        book(token, a.interest, manager, protocol, METRIC.BORROW_INTEREST);
        return;
      }

      // pre-v2: performanceFee applied to the window's interest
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
    // asset() at the open tells a vault deployed mid-window from a failed supply read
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
      if (supply0[k] === null && openedBefore[k] !== null)
        throw new Error(
          `Accountable: could not read the opening supply of ${pricedVaults[k]} on ${options.chain}`,
        );
      const depositors = big(closeAssets[k]) - big(openAssets[k]);
      const gross = depositors + big(mintedAssets[k]);

      // fees = shares actually minted (performance fee only above the high-water mark, management fee on assets);
      // fixed-term strategies pay fees via FeeManager.collect, not tracked (none live as of 2026-10-19)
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

  // collateral fixed-term: the only charge is the upfront fee (UpfrontFeeCollected), spread evenly over the loan term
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
      // startTime is 0 until the loan is accepted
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
  allowNegativeValue: true, // NAV vault prices can fall; a fee mint can exceed the window's interest
};

export default adapter;
