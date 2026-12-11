import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Nonce Capital curates the ether.fi Liquid vaults; same set as its TVL adapter (DefiLlama-Adapters projects/nonce-capital)

const YEAR = 365 * 24 * 60 * 60;

const ABI = {
  // accountants without a performance fee slot
  state: 'function accountantState() view returns (address payoutAddress, uint128 feesOwedInBase, uint128 totalSharesLastUpdate, uint96 exchangeRate, uint16 allowedExchangeRateChangeUpper, uint16 allowedExchangeRateChangeLower, uint64 lastUpdateTimestamp, bool isPaused, uint32 minimumUpdateDelayInSeconds, uint16 platformFee)',
  // accountants with a high-water mark and a performance fee slot
  stateWithPerformanceFee: 'function accountantState() view returns (address payoutAddress, uint96 highwaterMark, uint128 feesOwedInBase, uint128 totalSharesLastUpdate, uint96 exchangeRate, uint16 allowedExchangeRateChangeUpper, uint16 allowedExchangeRateChangeLower, uint64 lastUpdateTimestamp, bool isPaused, uint24 minimumUpdateDelayInSeconds, uint16 platformFee, uint16 performanceFee)',
  lastAnswer: 'function lastAnswer() view returns (int256)',
};

// the events of the Midas redemption vaults that carry a fee amount, same as in fees/midas-rwa
const REDEMPTION_EVENTS = [
  'event RedeemInstant(address indexed user, address indexed tokenOut, uint256 amount, uint256 feeAmount, uint256 amountTokenOut)',
  'event RedeemInstantWithCustomRecipient(address indexed user, address indexed tokenOut, address recipient, uint256 amount, uint256 feeAmount, uint256 amountTokenOut)',
  'event RedeemRequest(uint256 indexed requestId, address indexed user, address indexed tokenOut, uint256 amountMTokenIn, uint256 feeAmount)',
  'event RedeemRequestWithCustomRecipient(uint256 indexed requestId, address indexed user, address indexed tokenOut, address recipient, uint256 amountMTokenIn, uint256 feeAmount)',
];

const LIQUID_ETH = { vault: '0xf0bb20865277aBd641a307eCe5Ee04E79073416C', accountant: '0x0d05D94a5F1E76C18fbeB7A13d17C8a314088198' };
const LIQUID_USD = { vault: '0x08c6F91e2B681FaF5e17227F2a44C307b3C1364C', accountant: '0xc315D6e14DDCDC7407784e2Caf815d131Bc1D3E7' };
const LIQUID_BTC = { vault: '0x5f46d540b6eD704C3c8789105F30E075AA900726', accountant: '0xEa23aC6D7D11f6b181d6B98174D334478ADAe6b0' };

type Vault = { vault: string; accountant: string; performanceFeeSlot?: boolean };
type MidasToken = { token: string; oracle: string; redemptionVault: string; from: string };

// The accountants share their addresses across chains but not their version
const chainConfig: Record<string, { start: string; vaults: Vault[]; midasTokens: MidasToken[] }> = {
  [CHAIN.ETHEREUM]: {
    // first day of the TVL series published for the Nonce Capital listing
    start: '2025-10-01',
    vaults: [LIQUID_ETH, LIQUID_USD, { ...LIQUID_BTC, performanceFeeSlot: true }],
    midasTokens: [],
  },
  [CHAIN.OPTIMISM]: {
    // USD and BTC accountants deployed 2026-03-31, same start as fees/ether-fi
    start: '2026-04-01',
    vaults: [LIQUID_ETH, LIQUID_USD, LIQUID_BTC].map((v) => ({ ...v, performanceFeeSlot: true })),
    // each redemption vault returns its token from mToken(); from is the day of the first answer of the price oracle
    midasTokens: [
      { token: '0xca5921DF65E2e1b0B98Ae91c0187BA80D4124898', oracle: '0x58ddf77a329ccbe2f4c2114c64ed9e12ec8a1356', redemptionVault: '0xc87b51735ea5eeee59d3e12601dc931f77f2837a', from: '2026-04-07' }, // Liquid Reserve
      { token: '0x17bC8Ffd82b8a36e737Ca1141C025089589B915e', oracle: '0xd5aae6ac1a9ed4be5dcc1fc172edeffd5b6d8080', redemptionVault: '0x12ae90dce5c2a4ee5141fbfc408ff1022d051f42', from: '2026-05-29' }, // Liquid RWA
    ],
  },
};

const LABELS = {
  vaultYields: 'Liquid Vault Yields',
  platformFees: 'Liquid Vault Platform Fees',
  midasYields: 'Midas Token Yields',
  midasRedemptionFees: 'Midas Token Redemption Fees',
};

// token amount x oracle price in USD: BigInt down to millionths of a dollar (decimals - 6), then / 1e6 back to dollars
const toUsd = (amount: bigint, price: bigint, decimals: number) => Number(amount * price / 10n ** BigInt(decimals - 6)) / 1e6;

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const { vaults, midasTokens } = chainConfig[options.chain];
  const vaultTargets = vaults.map((v) => v.vault);
  const accountants = vaults.map((v) => v.accountant);

  // No permitFailure: every vault exists from the chain's start, so a failed read fails the run instead of storing 0
  const supplies = await options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: vaultTargets });
  const decimals = await options.api.multiCall({ abi: 'uint8:decimals', calls: vaultTargets });
  const bases = await options.api.multiCall({ abi: 'address:base', calls: accountants });
  const ratesBefore = await options.fromApi.multiCall({ abi: 'uint256:getRate', calls: accountants });
  const ratesAfter = await options.toApi.multiCall({ abi: 'uint256:getRate', calls: accountants });
  // the two accountant versions return different structs, so each version is read in one multiCall with its own ABI
  const withSlot = vaults.map((_, i) => i).filter((i) => vaults[i].performanceFeeSlot);
  const withoutSlot = vaults.map((_, i) => i).filter((i) => !vaults[i].performanceFeeSlot);
  const slotStates = await options.fromApi.multiCall({ abi: ABI.stateWithPerformanceFee, calls: withSlot.map((i) => accountants[i]) });
  const plainStates = await options.fromApi.multiCall({ abi: ABI.state, calls: withoutSlot.map((i) => accountants[i]) });
  const states: any[] = [];
  withSlot.forEach((i, k) => { states[i] = slotStates[k]; });
  withoutSlot.forEach((i, k) => { states[i] = plainStates[k]; });

  const window = BigInt(options.endTimestamp - options.startTimestamp);
  vaults.forEach((_, i) => {
    const unit = 10n ** BigInt(decimals[i]);
    const supply = BigInt(supplies[i]);
    // getRate() is net of the platform fee, so shares x rate growth is what the depositors earned
    const netYield = supply * (BigInt(ratesAfter[i]) - BigInt(ratesBefore[i])) / unit;
    // the platform fee is an annual rate in basis points (1/10000) on the vault's assets, accrued by the accountant outside the rate
    const platformFee = supply * BigInt(ratesBefore[i]) / unit * BigInt(states[i].platformFee) * window / 10000n / BigInt(YEAR);
    dailyFees.add(bases[i], netYield, LABELS.vaultYields);
    dailyFees.add(bases[i], platformFee, LABELS.platformFees);
  });

  const tokens = midasTokens.filter((t) => options.fromTimestamp >= Date.parse(t.from) / 1000);
  if (tokens.length) {
    const tokenTargets = tokens.map((t) => t.token);
    const oracles = tokens.map((t) => t.oracle);
    const heldCalls = tokens.flatMap((t) => vaultTargets.map((v) => ({ target: t.token, params: [v] })));
    const tokenSupplies = await options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: tokenTargets });
    const held = await options.fromApi.multiCall({ abi: 'erc20:balanceOf', calls: heldCalls });
    const tokenDecimals = await options.api.multiCall({ abi: 'uint8:decimals', calls: tokenTargets });
    const oracleDecimals = await options.api.multiCall({ abi: 'uint8:decimals', calls: oracles });
    const pricesBefore = await options.fromApi.multiCall({ abi: ABI.lastAnswer, calls: oracles });
    const pricesAfter = await options.toApi.multiCall({ abi: ABI.lastAnswer, calls: oracles });

    // the vault moves the fee, in the Midas token, from the redeemer to its fee receiver
    const redemptionVaults = tokens.map((t) => t.redemptionVault.toLowerCase());
    const redemptionFees = tokens.map(() => 0n);
    for (const eventAbi of REDEMPTION_EVENTS) {
      const logs = await options.getLogs({ targets: redemptionVaults, eventAbi, onlyArgs: false, flatten: true });
      logs.forEach((log: any) => { redemptionFees[redemptionVaults.indexOf(log.address.toLowerCase())] += BigInt(log.args.feeAmount); });
    }

    tokens.forEach((_, i) => {
      const usdDecimals = Number(tokenDecimals[i]) + Number(oracleDecimals[i]);
      if (redemptionFees[i] > 0n) dailyFees.addUSDValue(toUsd(redemptionFees[i], BigInt(pricesAfter[i]), usdDecimals), LABELS.midasRedemptionFees);
      // a Midas oracle answers 0 until it is initialised
      if (BigInt(pricesBefore[i]) === 0n) return;
      // tokens held by the Liquid vaults already earn inside the vaults' rate
      let circulating = BigInt(tokenSupplies[i]);
      vaultTargets.forEach((_v, j) => { circulating -= BigInt(held[i * vaultTargets.length + j]); });
      dailyFees.addUSDValue(toUsd(circulating, BigInt(pricesAfter[i]) - BigInt(pricesBefore[i]), usdDecimals), LABELS.midasYields);
    });
  }

  return { dailyFees };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  // gross fees only: no public source shows which share of these fees, if any, is paid to Nonce Capital
  skipBreakdownValidation: true,
  fetch,
  adapter: chainConfig,
  // a vault rate or a Midas price can fall; that loss is counted, not clamped
  allowNegativeValue: true,
  // the same vault yield and platform fees are counted in fees/ether-fi
  doublecounted: true,
  methodology: {
    Fees: 'Yield generated by the ether.fi Liquid vaults curated by Nonce Capital (Liquid ETH, Liquid USD, Liquid BTC on Ethereum and Optimism): the yield of the depositors plus the platform fee charged on the vaults, and the yield of the Midas tokens Liquid Reserve and Liquid RWA on Optimism plus the redemption fees paid on those two tokens.',
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.vaultYields]: 'Shares outstanding at the start of the window x the growth of the accountant getRate(), which is net of the platform fee. Negative when the rate falls.',
      [LABELS.platformFees]: 'Annual platform fee read from the accountant, charged on the assets of the vault and prorated to the window. It is paid to the payout address set on each accountant; fees/ether-fi counts it as ether.fi revenue.',
      [LABELS.midasYields]: 'Supply of Liquid Reserve and Liquid RWA, less the tokens held by the Liquid vaults, x the change of the Midas price oracle.',
      [LABELS.midasRedemptionFees]: 'Fee amount of every redemption event on the Midas redemption vaults of Liquid Reserve and Liquid RWA, x the Midas price oracle at the end of the window. The vault moves it from the redeemer to its fee receiver.',
    },
  },
};

export default adapter;
