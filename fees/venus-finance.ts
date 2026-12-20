import { FetchOptions } from "../adapters/types";
import * as sdk from "@defillama/sdk";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";
import { METRIC } from "../helpers/metrics";

const comptrollerABI = {
  underlying: "address:underlying",
  getAllMarkets: "address[]:getAllMarkets",
  accrueInterest: "event AccrueInterest(uint256 cashPrior,uint256 interestAccumulated,uint256 borrowIndex,uint256 totalBorrows)",
  reserveFactor: "uint256:reserveFactorMantissa",
  reserveFactorUpdated: "event NewReserveFactor(uint256 oldReserveFactorMantissa, uint256 newReserveFactorMantissa)",
  protocolShareReserve: "address:protocolShareReserve",
  admin: "address:admin",
};

export const configs: any = {
  [CHAIN.BSC]: {
    comptroller: '0xfD36E2c2a6789Db23113685031d7F16329158384',
    protocolShareReserves: '0xCa01D5A9A248a830E9D93231e791B1afFed7c446',
    start: '2020-11-23',
  },
  [CHAIN.ETHEREUM]: {
    comptroller: '0x687a01ecF6d3907658f7A7c714749fAC32336D1B',
    protocolShareReserves: '0x8c8c8530464f7D95552A11eC31Adbd4dC4AC4d3E',
    start: '2024-01-10',
  },
  [CHAIN.OP_BNB]: {
    comptroller: '0xd6e3e2a1d8d95cae355d15b3b9f8e5c2511874dd',
    protocolShareReserves: '0xA2EDD515B75aBD009161B15909C19959484B0C1e',
    start: '2024-02-16',
  },
  [CHAIN.ARBITRUM]: {
    comptroller: '0x317c1A5739F39046E20b08ac9BeEa3f10fD43326',
    protocolShareReserves: '0xF9263eaF7eB50815194f26aCcAB6765820B13D41',
    start: '2024-05-30',
  },
  [CHAIN.ERA]: {
    comptroller: '0xddE4D098D9995B659724ae6d5E3FB9681Ac941B1',
    protocolShareReserves: '0xA1193e941BDf34E858f7F276221B4886EfdD040b',
    start: '2020-11-23',
  },
  [CHAIN.BASE]: {
    comptroller: '0x0C7973F9598AA62f9e03B94E92C967fD5437426C',
    protocolShareReserves: '0x3565001d57c91062367C3792B74458e3c6eD910a',
    start: '2020-11-23',
  },
  [CHAIN.OPTIMISM]: {
    comptroller: '0x5593FF68bE84C966821eEf5F0a988C285D5B7CeC',
    start: '2020-11-23',
  },
  [CHAIN.UNICHAIN]: {
    comptroller: '0xe22af1e6b78318e1Fe1053Edbd7209b8Fc62c4Fe',
    protocolShareReserves: '0x0A93fBcd7B53CE6D335cAB6784927082AD75B242',
    start: '2020-11-23',
  },
};

const liquidationIncomeType = 1;
// ProtocolShareReserve schemas, 0 = borrow-interest reserves, 1 = liquidation income: https://github.com/VenusProtocol/protocol-reserve/blob/main/contracts/ProtocolReserve/ProtocolShareReserve.sol
const protocolReservesSchema = 0;
const additionalRevenueSchema = 1;

const protocolShareReserveABI = {
  maxPercent: "uint16:MAX_PERCENT",
  totalDistributions: "uint256:totalDistributions",
  distributionTargets: "function distributionTargets(uint256) view returns (uint8 schema, uint16 percentage, address destination)",
  converterDestination: "address:destinationAddress",
  buybackDestination: "address:DESTINATION",
};

// Destinations paying XVS stakers; every other target (treasury, risk fund, WBNB burn) is protocol revenue.
// Prime: https://github.com/VenusProtocol/venus-protocol/tree/develop/deployments
// XVS vault treasuries: https://github.com/VenusProtocol/protocol-reserve/tree/main/deployments
const holderDestinations = new Set([
  // XVSVaultTreasury
  '0x269ff7818db317f60e386d2be0b259e1a324a40a', // bsc
  '0xae39c38af957338b3cee2b3e5d825ea88df02efe', // ethereum
  '0xb076d4f15c08d7a7b89466327ba71bc7e1311b58', // arbitrum
  // PrimeLiquidityProvider
  '0x23c4f844ffddc6161174eb32c770d4d8c07833f2', // bsc
  '0x8ba6affd0e7bcd0028d1639225c84ddcf53d8872', // ethereum
  '0x86bf21db200f29f21253080942be8af61046ec29', // arbitrum
  '0xcb293eb385deff2cdeda4e7060974bb90ee0b208', // base
  '0x6412f6cd58d0182ae150b90b5a99e285b91c1a12', // optimism
  '0x045a45603e1b073f444fe3be7d5c7e0a5035afb7', // unichain
  '0x0ede6d7fb474614c5d3d5a16581628bb96cb5dff', // era
]);

type ReserveSplit = { holders: bigint; denominator: bigint };
type ReserveSplits = Record<number, ReserveSplit>;

// Markets not wired to a ProtocolShareReserve reduce reserves to the treasury.
const treasuryOnlySplit: ReserveSplit = { holders: 0n, denominator: 1n };

const fundedAddress = (address: any): string | undefined => {
  const funded = address ? String(address).toLowerCase() : '';
  return funded && funded !== ADDRESSES.null ? funded : undefined;
};

// Converters and buybacks count when they forward to a holder destination; a target lacking either getter reverts, hence permitFailure.
const resolveHolderTargets = async (destinations: string[], api: sdk.ChainApi) => {
  const targets = [...new Set(destinations.map((destination: string) => destination.toLowerCase()))];
  const holders = new Set(targets.filter((target: string) => holderDestinations.has(target)));
  const forwarders = targets.filter((target: string) => !holderDestinations.has(target));
  if (forwarders.length) {
    const [converted, boughtBack] = await Promise.all([
      api.multiCall({ calls: forwarders, abi: protocolShareReserveABI.converterDestination, permitFailure: true }),
      api.multiCall({ calls: forwarders, abi: protocolShareReserveABI.buybackDestination, permitFailure: true }),
    ]);
    forwarders.forEach((forwarder: string, index: number) => {
      const forwardedTo = String(converted[index] ?? boughtBack[index] ?? '').toLowerCase();
      if (holderDestinations.has(forwardedTo)) holders.add(forwarder);
    });
  }
  return holders;
};

// Governance-set shares, read once at the window end.
const readReserveSplits = async (protocolShareReserve: string, api: sdk.ChainApi): Promise<ReserveSplits> => {
  const denominator = BigInt(await api.call({ target: protocolShareReserve, abi: protocolShareReserveABI.maxPercent }));
  const count = Number(await api.call({ target: protocolShareReserve, abi: protocolShareReserveABI.totalDistributions }));
  const targets = count === 0 ? [] : await api.multiCall({
    target: protocolShareReserve,
    abi: protocolShareReserveABI.distributionTargets,
    calls: [...Array(count).keys()].map((index: number) => ({ params: [index] })),
  });
  const funded = targets.filter((target: any) => BigInt(target.percentage) > 0n);
  const holderTargets = await resolveHolderTargets(funded.map((target: any) => target.destination), api);

  const splits: ReserveSplits = {
    [protocolReservesSchema]: { holders: 0n, denominator },
    [additionalRevenueSchema]: { holders: 0n, denominator },
  };
  funded.forEach((target: any) => {
    const split = splits[Number(target.schema)];
    if (split && holderTargets.has(String(target.destination).toLowerCase())) split.holders += BigInt(target.percentage);
  });
  return splits;
};

// Both schemas come out of the same target list, so each reserve is read once per window.
const reserveSplitLoader = (api: sdk.ChainApi) => {
  const splits: Record<string, Promise<ReserveSplits>> = {};
  return (protocolShareReserve: string) => {
    const reserve = protocolShareReserve.toLowerCase();
    if (!splits[reserve]) splits[reserve] = readReserveSplits(reserve, api);
    return splits[reserve];
  };
};

type LoadReserveSplits = (protocolShareReserve: string) => Promise<ReserveSplits>;

const borrowInterest = async (comptroller: string, options: FetchOptions, loadReserveSplits: LoadReserveSplits) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const latestApi = new sdk.ChainApi({ chain: options.chain });
  const markets = await latestApi.call({ target: comptroller, abi: comptrollerABI.getAllMarkets });
  const underlyings = await latestApi.multiCall({ calls: markets, abi: comptrollerABI.underlying, permitFailure: true });
  const reserveFactors = await options.api.multiCall({ calls: markets, abi: comptrollerABI.reserveFactor, permitFailure: true });
  // Markets not yet upgraded to the ProtocolShareReserve have no getter, hence permitFailure.
  const marketReserves = await options.api.multiCall({ calls: markets, abi: comptrollerABI.protocolShareReserve, permitFailure: true });
  const marketsMissingReserve = markets
    .map((_market: string, index: number) => index)
    .filter((index: number) => !fundedAddress(marketReserves[index]));
  // vBNB reduces reserves to its admin (VBNBAdmin), which forwards them to the ProtocolShareReserve.
  if (options.chain === CHAIN.BSC && marketsMissingReserve.length) {
    const admins = await options.api.multiCall({
      calls: marketsMissingReserve.map((index: number) => markets[index]),
      abi: comptrollerABI.admin,
      permitFailure: true,
    });
    const adminTargets = [...new Set(admins.map(fundedAddress).filter((admin): admin is string => Boolean(admin)))];
    const adminReserves = adminTargets.length ? await options.api.multiCall({
      calls: adminTargets,
      abi: comptrollerABI.protocolShareReserve,
      permitFailure: true,
    }) : [];
    const reserveOfAdmin: Record<string, string> = {};
    adminTargets.forEach((admin: string, index: number) => {
      const reserve = fundedAddress(adminReserves[index]);
      if (reserve) reserveOfAdmin[admin] = reserve;
    });
    marketsMissingReserve.forEach((marketIndex: number, index: number) => {
      const admin = fundedAddress(admins[index]);
      if (admin && reserveOfAdmin[admin]) marketReserves[marketIndex] = reserveOfAdmin[admin];
    });
  }
  const reserveSplits: Record<string, ReserveSplits> = {};
  for (const reserve of new Set(marketReserves.map(fundedAddress).filter((reserve: any) => reserve))) {
    reserveSplits[reserve as string] = await loadReserveSplits(reserve as string);
  }
  const marketIndexes: Record<string, number> = {};
  markets.forEach((market: string, index: number) => {
    marketIndexes[market.toLowerCase()] = index;
  });
  const [accrualLogs, factorLogs] = await Promise.all([
    options.getLogs({ targets: markets, eventAbi: comptrollerABI.accrueInterest, entireLog: true, parseLog: true }),
    options.getLogs({ targets: markets, eventAbi: comptrollerABI.reserveFactorUpdated, entireLog: true, parseLog: true }),
  ]);
  const logs = [
    ...accrualLogs.map((log: any) => ({ ...log, factorChange: false })),
    ...factorLogs.map((log: any) => ({ ...log, factorChange: true })),
  ];
  for (const log of logs) {
    if (log.blockNumber == null || (log.logIndex ?? log.index) == null
      || !Number.isFinite(Number(log.blockNumber)) || !Number.isFinite(Number(log.logIndex ?? log.index))) {
      throw new Error('Venus log is missing its block or log index');
    }
  }
  // Start with the period-end factors and unwind changes in reverse log order.
  // setReserveFactor accrues interest with the old factor before emitting its change.
  logs.sort((a, b) => Number(b.blockNumber) - Number(a.blockNumber)
    || Number(b.logIndex ?? b.index) - Number(a.logIndex ?? a.index));

  underlyings.forEach((underlying, index) => {
    if (!underlying) underlyings[index] = ADDRESSES.null;
  });

  logs.forEach((log) => {
    const marketIndex = marketIndexes[log.address.toLowerCase()];
    if (reserveFactors[marketIndex] == null) throw new Error(`Missing historical reserve factor for ${log.address}`);
    if (log.factorChange) {
      if (BigInt(reserveFactors[marketIndex]) !== BigInt(log.args.newReserveFactorMantissa)) {
        throw new Error(`Reserve factor history does not match period-end state for ${log.address}`);
      }
      reserveFactors[marketIndex] = log.args.oldReserveFactorMantissa;
      return;
    }
    const underlying = underlyings[marketIndex];
    const interest = BigInt(log.args.interestAccumulated);
    // Venus uses a 1e18 reserve-factor scale: https://github.com/VenusProtocol/isolated-pools/blob/main/contracts/VToken.sol
    const revenue = interest * BigInt(reserveFactors[marketIndex]) / 10n ** 18n;
    const split = reserveSplits[String(marketReserves[marketIndex]).toLowerCase()]?.[protocolReservesSchema] ?? treasuryOnlySplit;
    const holders = revenue * split.holders / split.denominator;
    dailyFees.add(underlying, interest, METRIC.BORROW_INTEREST);
    dailyRevenue.add(underlying, revenue, METRIC.BORROW_INTEREST);
    dailyProtocolRevenue.add(underlying, revenue - holders, METRIC.BORROW_INTEREST);
    dailyHoldersRevenue.add(underlying, holders, METRIC.BORROW_INTEREST);
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
};

const liquidationIncome = async (protocolShareReserve: string, options: FetchOptions, loadReserveSplits: LoadReserveSplits) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();

  if (!protocolShareReserve) {
    return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
  }

  const eventAbi = "event AssetsReservesUpdated(address indexed comptroller, address indexed asset, uint256 amount, uint8 incomeType, uint8 schema)";
  const logs: any[] = await options.getLogs({
    target: protocolShareReserve,
    eventAbi,
  });

  const liquidations = logs.filter((log: any) => Number(log.incomeType) === liquidationIncomeType
    && Number(log.schema) === additionalRevenueSchema);
  if (!liquidations.length) {
    return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
  }

  const split = (await loadReserveSplits(protocolShareReserve))[additionalRevenueSchema];
  liquidations.forEach((log: any) => {
    const amount = BigInt(log.amount);
    const holders = amount * split.holders / split.denominator;

    dailyFees.add(log.asset, amount, METRIC.LIQUIDATION_FEES);
    dailyRevenue.add(log.asset, amount, METRIC.LIQUIDATION_FEES);
    dailyProtocolRevenue.add(log.asset, amount - holders, METRIC.LIQUIDATION_FEES);
    dailyHoldersRevenue.add(log.asset, holders, METRIC.LIQUIDATION_FEES);
  });

  return { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
};

const fetch = async (options: FetchOptions) => {
  const loadReserveSplits = reserveSplitLoader(options.api);
  const { dailyFees, dailyRevenue, dailyProtocolRevenue, dailyHoldersRevenue } = await borrowInterest(configs[options.chain].comptroller, options, loadReserveSplits);
  const dailySupplySideRevenue = options.createBalances();
  
  dailySupplySideRevenue.addBalances(dailyFees);
  Object.entries(dailyRevenue.getBalances()).forEach(([token, balance]) => {
    dailySupplySideRevenue.addTokenVannila(token, -BigInt(balance), METRIC.BORROW_INTEREST);
  });
  
  const liquidation = await liquidationIncome(configs[options.chain].protocolShareReserves, options, loadReserveSplits);
  dailyFees.addBalances(liquidation.dailyFees);
  dailyRevenue.addBalances(liquidation.dailyRevenue);
  dailyProtocolRevenue.addBalances(liquidation.dailyProtocolRevenue);
  dailyHoldersRevenue.addBalances(liquidation.dailyHoldersRevenue);
  
  return { dailyFees, dailyRevenue, dailySupplySideRevenue, dailyProtocolRevenue, dailyHoldersRevenue };
}

export default {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: configs,
  methodology: {
    Fees: "Total interest paid by borrowers and liquidation income received by ProtocolShareReserve.",
    Revenue: "The reserve share of borrow interest that Venus keeps instead of paying to lenders, plus the liquidation income received by ProtocolShareReserve.",
    ProtocolRevenue: "Venus reserves not paid to XVS stakers, kept by the treasury and risk fund or, on BNB Chain from 2025-06-19 to 2026-01-29, spent on a WBNB burn.",
    HoldersRevenue: "Venus reserves paid to XVS stakers through the XVS vault and Prime rewards: on BNB Chain 20% of borrow-interest reserves and 10% of liquidation income from 2024-02-05, 40% and 20% since 2024-07-02; 40% and 20% on Ethereum from 2024-06-22 to 2026-02-01 and on Arbitrum from 2024-12-02 to 2026-02-02; nothing on other chains.",
    SupplySideRevenue: "Interest paid to lenders in liquidity pools.",
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.BORROW_INTEREST]: "Total interest paid by borrowers.",
      [METRIC.LIQUIDATION_FEES]: "Liquidation income tracked from ProtocolShareReserve AssetsReservesUpdated events.",
    },
    Revenue: {
      [METRIC.BORROW_INTEREST]: "The share of borrower interest set aside as Venus reserves before distribution.",
      [METRIC.LIQUIDATION_FEES]: "Liquidation income tracked from ProtocolShareReserve AssetsReservesUpdated events.",
    },
    ProtocolRevenue: {
      [METRIC.BORROW_INTEREST]: "Borrow-interest reserves not paid to XVS stakers (treasury, risk fund, WBNB burn).",
      [METRIC.LIQUIDATION_FEES]: "Liquidation income not paid to XVS stakers (treasury, risk fund, WBNB burn).",
    },
    HoldersRevenue: {
      [METRIC.BORROW_INTEREST]: "Borrow-interest reserves the ProtocolShareReserve routes to the XVS vault and Prime rewards.",
      [METRIC.LIQUIDATION_FEES]: "Liquidation income the ProtocolShareReserve routes to the XVS vault and Prime rewards.",
    },
    SupplySideRevenue: {
      [METRIC.BORROW_INTEREST]: "Borrow interest distributed to suppliers and lenders.",
    },
  },
};
