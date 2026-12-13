// Historical and minimal-V4 ABI snapshots.
export const events = {
  launch: "event Launched(address indexed token, bytes32 indexed poolId, address indexed creator, address quote, uint256 supply, int24 tickSpacing)",
  trade: "event Trade(bytes32 indexed poolId, address indexed executor, address indexed referrer, address feeCurrency, uint256 totalFee, bytes32 comment)",
  credit: "event Credited(address indexed recipient, address indexed currency, uint256 amount)",
  component: "event FeeComponentCredited(bytes32 indexed poolId, bytes32 indexed componentId, address indexed recipient, address currency, uint256 amount)",
  taxProtocol: "event ProtocolFeeCredited(bytes32 indexed poolId, address indexed recipient, address currency, uint256 amount)",
  taxSurcharge: "event AntiSnipeFeeCredited(bytes32 indexed poolId, address indexed recipient, address currency, uint256 amount)",
  taxCreator: "event CreatorTaxCredited(bytes32 indexed poolId, address indexed recipient, address currency, uint256 amount)",
  taxDividend: "event DividendTaxCredited(bytes32 indexed poolId, address indexed recipient, address currency, uint256 amount)",
  taxDividendRedirect: "event DividendTaxRedirected(bytes32 indexed poolId, address indexed recipient, address indexed currency, uint256 amount)",
  taxIntegrator: "event IntegratorTaxCredited(bytes32 indexed poolId, address indexed recipient, address currency, uint256 amount)",
  // Indexed flags differ despite sharing the same topic0. Never decode both layouts together.
  pool: "event PoolRegistered(bytes32 indexed poolId, address indexed creator, address treasury, uint16 baseFeeBps)",
  quote: "event QuoteRegistered(address indexed quote, uint8 decimals, int24 tick)",
  minimalQuote: "event QuoteRegistered(address indexed quote, uint8 decimals, int24 tick, uint64 revision)",
  unregister: "event QuoteUnregistered(address indexed quote)",
  minimalUnregister: "event QuoteUnregistered(address indexed quote, uint64 revision)",
  tick: "event QuoteStartTickUpdated(address indexed quote, int24 previousTick, int24 tick, uint64 revision)",
  supply: "event LaunchSupplyUpdated(uint256 previousSupply, uint256 supply)",
  launchFee: "event LaunchFeePaid(address indexed payer, address indexed currency, address indexed recipient, uint256 amount)",
  nativeLaunchFee: "event NativeLaunchFeePaid(address indexed payer, address indexed recipient, uint256 amount)",
  launchBuy: "event LaunchBuyExecuted(address indexed token, bytes32 indexed poolId, address indexed originalCreator, address fundingToken, uint256 amountIn, uint256 amountOut, address launchBuyAdapter)",
  nativeFeeConfig: "event NativeLaunchFeeUpdated(uint256 previousAmount, uint256 amount)",
  quoteFeeConfig: "event QuoteCreationFeeUpdated(address indexed quote, uint256 amount)",
};

export type EventKind = keyof typeof events;
export const taxCreditRoles: Partial<Record<EventKind, "revenue" | "creator" | "dividend" | "integrator">> = {
  taxProtocol: "revenue",
  taxSurcharge: "revenue",
  taxCreator: "creator",
  taxDividend: "dividend",
  taxDividendRedirect: "revenue",
  taxIntegrator: "integrator",
};
export const taxCreditKinds = Object.keys(taxCreditRoles) as EventKind[];

export type Log = {
  kind: EventKind;
  address: string;
  blockNumber: number;
  logIndex: number;
  transactionHash: string;
  args: Record<string, any>;
};

/** Compare logs in chain execution order, including events within the same block. */
export const compareLogs = (a: Log, b: Log) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex;
/** Normalize hexadecimal addresses, hashes and identifiers for case-insensitive matching. */
export const lower = (value: string): string => value.toLowerCase();
