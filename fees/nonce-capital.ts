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

const LIQUID_ETH = { vault: '0xf0bb20865277aBd641a307eCe5Ee04E79073416C', accountant: '0x0d05D94a5F1E76C18fbeB7A13d17C8a314088198' };
const LIQUID_USD = { vault: '0x08c6F91e2B681FaF5e17227F2a44C307b3C1364C', accountant: '0xc315D6e14DDCDC7407784e2Caf815d131Bc1D3E7' };
const LIQUID_BTC = { vault: '0x5f46d540b6eD704C3c8789105F30E075AA900726', accountant: '0xEa23aC6D7D11f6b181d6B98174D334478ADAe6b0' };

type Vault = { vault: string; accountant: string; performanceFeeSlot?: boolean };
type MidasToken = { token: string; oracle: string; from: string };

// The accountants share their addresses across chains but not their version
const chainConfig: Record<string, { start: string; vaults: Vault[]; midasTokens: MidasToken[] }> = {
  [CHAIN.ETHEREUM]: {
    start: '2025-10-01',
    vaults: [LIQUID_ETH, LIQUID_USD, { ...LIQUID_BTC, performanceFeeSlot: true }],
    midasTokens: [],
  },
  [CHAIN.OPTIMISM]: {
    // USD and BTC accountants deployed 2026-03-31, same start as fees/ether-fi
    start: '2026-04-01',
    vaults: [LIQUID_ETH, LIQUID_USD, LIQUID_BTC].map((v) => ({ ...v, performanceFeeSlot: true })),
    midasTokens: [
      { token: '0xca5921DF65E2e1b0B98Ae91c0187BA80D4124898', oracle: '0x58ddf77a329ccbe2f4c2114c64ed9e12ec8a1356', from: '2026-04-07' }, // Liquid Reserve
      { token: '0x17bC8Ffd82b8a36e737Ca1141C025089589B915e', oracle: '0xd5aae6ac1a9ed4be5dcc1fc172edeffd5b6d8080', from: '2026-05-29' }, // Liquid RWA
    ],
  },
};

const LABELS = {
  vaultYields: 'Liquid Vault Yields',
  vaultYieldsToDepositors: 'Liquid Vault Yields To Depositors',
  platformFees: 'Liquid Vault Platform Fees',
  platformFeesToPayoutAddress: 'Liquid Vault Platform Fees To Payout Address',
  midasYields: 'Midas Token Yields',
  midasYieldsToHolders: 'Midas Token Yields To Holders',
};

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const { vaults, midasTokens } = chainConfig[options.chain];
  const vaultTargets = vaults.map((v) => v.vault);
  const accountants = vaults.map((v) => v.accountant);

  // No permitFailure: every vault exists from the chain's start, so a failed read fails the run instead of storing 0
  const [supplies, decimals, bases, ratesBefore, ratesAfter, states] = await Promise.all([
    options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: vaultTargets }),
    options.api.multiCall({ abi: 'uint8:decimals', calls: vaultTargets }),
    options.api.multiCall({ abi: 'address:base', calls: accountants }),
    options.fromApi.multiCall({ abi: 'uint256:getRate', calls: accountants }),
    options.toApi.multiCall({ abi: 'uint256:getRate', calls: accountants }),
    Promise.all(vaults.map((v) => options.fromApi.multiCall({ abi: v.performanceFeeSlot ? ABI.stateWithPerformanceFee : ABI.state, calls: [v.accountant] }))),
  ]);

  const window = BigInt(options.endTimestamp - options.startTimestamp);
  vaults.forEach((_, i) => {
    const unit = 10n ** BigInt(decimals[i]);
    const supply = BigInt(supplies[i]);
    // getRate() is net of the platform fee, so shares x rate growth is what the depositors earned
    const netYield = supply * (BigInt(ratesAfter[i]) - BigInt(ratesBefore[i])) / unit;
    // the platform fee is an annual rate on the vault's assets, accrued by the accountant outside the rate
    const platformFee = supply * BigInt(ratesBefore[i]) / unit * BigInt(states[i][0].platformFee) * window / 10000n / BigInt(YEAR);
    dailyFees.add(bases[i], netYield, LABELS.vaultYields);
    dailySupplySideRevenue.add(bases[i], netYield, LABELS.vaultYieldsToDepositors);
    dailyFees.add(bases[i], platformFee, LABELS.platformFees);
    dailySupplySideRevenue.add(bases[i], platformFee, LABELS.platformFeesToPayoutAddress);
  });

  const tokens = midasTokens.filter((t) => options.fromTimestamp >= Date.parse(t.from) / 1000);
  if (tokens.length) {
    const tokenTargets = tokens.map((t) => t.token);
    const oracles = tokens.map((t) => t.oracle);
    const heldCalls = tokens.flatMap((t) => vaultTargets.map((v) => ({ target: t.token, params: [v] })));
    const [tokenSupplies, held, tokenDecimals, oracleDecimals, pricesBefore, pricesAfter] = await Promise.all([
      options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: tokenTargets }),
      options.fromApi.multiCall({ abi: 'erc20:balanceOf', calls: heldCalls }),
      options.api.multiCall({ abi: 'uint8:decimals', calls: tokenTargets }),
      options.api.multiCall({ abi: 'uint8:decimals', calls: oracles }),
      options.fromApi.multiCall({ abi: ABI.lastAnswer, calls: oracles }),
      options.toApi.multiCall({ abi: ABI.lastAnswer, calls: oracles }),
    ]);
    tokens.forEach((_, i) => {
      // a Midas oracle answers 0 until it is initialised
      if (Number(pricesBefore[i]) === 0) return;
      // tokens held by the Liquid vaults already earn inside the vaults' rate
      let circulating = BigInt(tokenSupplies[i]);
      vaultTargets.forEach((_v, j) => { circulating -= BigInt(held[i * vaultTargets.length + j]); });
      const priceChange = (Number(pricesAfter[i]) - Number(pricesBefore[i])) / 10 ** Number(oracleDecimals[i]);
      const yieldUsd = Number(circulating) / 10 ** Number(tokenDecimals[i]) * priceChange;
      dailyFees.addUSDValue(yieldUsd, LABELS.midasYields);
      dailySupplySideRevenue.addUSDValue(yieldUsd, LABELS.midasYieldsToHolders);
    });
  }

  // no curator fee is set on-chain: performance fee 0, platform fee paid to the payout address
  return { dailyFees, dailyRevenue: 0, dailySupplySideRevenue };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  // a vault rate or a Midas price can fall; that loss is counted, not clamped
  allowNegativeValue: true,
  // the same vault yield and platform fees are counted in fees/ether-fi
  doublecounted: true,
  methodology: {
    Fees: 'Yield generated by the ether.fi Liquid vaults curated by Nonce Capital (Liquid ETH, Liquid USD, Liquid BTC on Ethereum and Optimism): the yield of the depositors plus the platform fee charged on the vaults, and the yield of the Midas tokens Liquid Reserve and Liquid RWA on Optimism.',
    Revenue: 'No curator fee is set on-chain: the accountants have no performance fee and the platform fee is paid to their payout address, so no revenue is attributed to Nonce Capital.',
    SupplySideRevenue: 'Yield of the vault depositors and of the Midas token holders, and the platform fee paid to the payout address of the accountants.',
  },
  breakdownMethodology: {
    Fees: {
      [LABELS.vaultYields]: 'Shares outstanding at the start of the window x the growth of the accountant getRate(), which is net of the platform fee. Negative when the rate falls.',
      [LABELS.platformFees]: 'Annual platform fee read from the accountant, charged on the assets of the vault and prorated to the window.',
      [LABELS.midasYields]: 'Supply of Liquid Reserve and Liquid RWA, less the tokens held by the Liquid vaults, x the change of the Midas price oracle.',
    },
    SupplySideRevenue: {
      [LABELS.vaultYieldsToDepositors]: 'All the growth of the vault rate goes to the depositors.',
      [LABELS.platformFeesToPayoutAddress]: 'Platform fees are paid to the payout address set on each accountant; fees/ether-fi counts them as ether.fi revenue.',
      [LABELS.midasYieldsToHolders]: 'All the growth of the Midas token price goes to the holders.',
    },
  },
};

export default adapter;
