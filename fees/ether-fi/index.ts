// https://etherfi.gitbook.io/etherfi/liquid/technical-documentation#fees
import { Adapter, FetchOptions } from "../../adapters/types";
import { Balances } from "@defillama/sdk";
import { CHAIN } from "../../helpers/chains";
import ADDRESSES from '../../helpers/coreAssets.json';
import { METRIC } from "../../helpers/metrics";

const STETH = ADDRESSES.ethereum.STETH;
const YEAR = 365;

const accountStateV1Abi = 'function accountantState() view returns (address payoutAddress, uint96 highwaterMark, uint128 feesOwedInBase, uint128 totalSharesLastUpdate, uint96 exchangeRate, uint16 allowedExchangeRateChangeUpper, uint16 allowedExchangeRateChangeLower, uint64 lastUpdateTimestamp, bool isPaused, uint24 minimumUpdateDelayInSeconds, uint16 platformFee, uint16)';
const accountStateV2Abi = 'function accountantState() view returns (address payoutAddress, uint128 feesOwedInBase, uint128 totalSharesLastUpdate, uint96 exchangeRate, uint16 allowedExchangeRateChangeUpper, uint16 allowedExchangeRateChangeLower, uint64 lastUpdateTimestamp, bool isPaused, uint32 minimumUpdateDelayInSeconds, uint16 managementFee)';

const LIQUID_VAULTS = {
  ETHVault: {
    name: "ETH Vault",
    target: "0xf0bb20865277aBd641a307eCe5Ee04E79073416C",
    accountant: "0x0d05D94a5F1E76C18fbeB7A13d17C8a314088198",
    version: 'v2'
  },
  USDVault: {
    name: "USD Vault",
    target: "0x08c6F91e2B681FaF5e17227F2a44C307b3C1364C",
    accountant: "0xc315D6e14DDCDC7407784e2Caf815d131Bc1D3E7",
    version: 'v2'
  },
  UsualStableVault: {
    name: "Usual Stable Vault",
    target: "0xeDa663610638E6557c27e2f4e973D3393e844E70",
    accountant: "0x1D4F0F05e50312d3E7B65659Ef7d06aa74651e0C",
    version: 'v1',
  },
  UltraUSDVault: {
    name: "BTC Vault",
    target: '0xbc0f3B23930fff9f4894914bD745ABAbA9588265',
    accountant: '0x95fE19b324bE69250138FE8EE50356e9f6d17Cfe',
    version: 'v1',
  },
  BTCVault: {
    name: "BTC Vault",
    target: '0x5f46d540b6eD704C3c8789105F30E075AA900726',
    accountant: '0xEa23aC6D7D11f6b181d6B98174D334478ADAe6b0',
    version: 'v1'
  },
}

// Vaults with no management fee line that still earn yield for depositors (getRate growth).
// From the vault/accountant list of the etherfi-liquid TVL adapter, without the weETH vaults (see WEETH_BACKED_VAULTS).
const ETHEREUM_YIELD_ONLY_VAULTS = [
  { target: '0x83599937c2C9bEA0E0E8ac096c6f32e86486b410', accountant: '0x04B8136820598A4e50bEe21b8b6a23fE25Df9Bd8' }, // Liquid Bera ETH
  { target: '0xca8711dAF13D852ED2121E4bE3894Dae366039E4', accountant: '0xb53244f7716dC83811C8fB1a91971dC188C1C5aA' }, // Liquid Move ETH
  { target: '0xC673ef7791724f0dcca38adB47Fbb3AEF3DB6C80', accountant: '0xF44BD12956a0a87c2C20113DdFe1537A442526B5' }, // Liquid Bera BTC
  { target: '0x352180974C71f84a934953Cf49C4E538a6F9c997', accountant: '0xBae19b38Bf727Be64AF0B578c34985c3D612e2Ba' }, // Liquid Elixir
]

const chainConfig: Record<string, { start: string, vaults: { name: string, target: string, accountant: string, version: string }[] }> = {
  [CHAIN.ETHEREUM]: {
    start: '2024-03-13',
    vaults: Object.values(LIQUID_VAULTS),
  },
  [CHAIN.OPTIMISM]: {
    // USD and BTC accountants deployed 2026-03-31; the ETH vault held only dust on Optimism before
    start: '2026-04-01',
    vaults: [
      { ...LIQUID_VAULTS.ETHVault, version: 'v1' },
      { ...LIQUID_VAULTS.USDVault, version: 'v1' },
      LIQUID_VAULTS.BTCVault,
    ],
  },
  [CHAIN.SCROLL]: {
    // first shares minted on 2025-03-27 (Scroll tx 0x5b7c3cf2...); ether.fi Cash moved to Optimism on 2026-04-08, leaving dust
    start: '2025-03-28',
    vaults: [
      { ...LIQUID_VAULTS.ETHVault, version: 'v1' },
      { ...LIQUID_VAULTS.USDVault, version: 'v1' },
      LIQUID_VAULTS.BTCVault,
    ],
  },
}

// ether.fi Liquid tokens on Optimism issued through Midas (not BoringVaults), each priced by its Midas oracle (8 decimals).
// Deployed 2026-04-06 (liquidRWA minted from 2026-05-28). weEUR's oracle quotes EUR, the other two USD.
const OPTIMISM_MIDAS_TOKENS: { token: string, oracle: string, cgDenomination?: string }[] = [
  { token: '0x17bC8Ffd82b8a36e737Ca1141C025089589B915e', oracle: '0xd5aaE6ac1a9ed4BE5DcC1fc172EDeFFd5B6d8080' }, // liquidRWA
  { token: '0xca5921DF65E2e1b0B98Ae91c0187BA80D4124898', oracle: '0x58dDf77A329CcbE2F4C2114C64ed9E12Ec8a1356' }, // liquidRESERVE
  { token: '0xcC476B1a49bcDf5192561e87b6Fb8ea78aa28C13', oracle: '0x01b910C1aa51cdC4a2a84d76CB255C4974Bf8A19', cgDenomination: 'euro-coin' }, // weEUR
]

const MetricLabels = {
  MANAGEMENT_FEES: METRIC.MANAGEMENT_FEES,
  VAULT_YIELD: 'Liquid Vaults Yield',
  VAULT_YIELD_TO_DEPOSITORS: 'Liquid Vaults Yield To Depositors',
  stETH_STAKING_REWARDS: 'Liquid Vaults stETH Staking Rewards',
  MIDAS_TOKEN_YIELD: 'Liquid Midas Tokens Yield',
  MIDAS_TOKEN_YIELD_TO_HOLDERS: 'Liquid Midas Tokens Yield To Holders',
}

const getTotalSupply = async (options: FetchOptions, target: string) => {
  return await options.api.call({
    target: target,
    abi: "function totalSupply() external view returns (uint256)",
  });
};

const getStethFees = async (options: FetchOptions, totalSteth: number) => {
  const stethRebaseLogs = await options.getLogs({
    target: STETH,
    eventAbi: "event TokenRebased(uint256 indexed reportTimestamp,uint256 timeElapsed,uint256 preTotalShares,uint256 preTotalEther,uint256 postTotalShares,uint256 postTotalEther,uint256 sharesMintedAsFees)",
  });
  if (stethRebaseLogs.length === 0) return 0;
  const lastRebaseLog = stethRebaseLogs[stethRebaseLogs.length - 1];
  const exchangeRateBefore = Number(lastRebaseLog.preTotalEther) / Number(lastRebaseLog.preTotalShares);
  const exchangeRateAfter = Number(lastRebaseLog.postTotalEther) / Number(lastRebaseLog.postTotalShares);
  const stethShares = totalSteth / exchangeRateBefore
  const changeInSteth = (stethShares * exchangeRateAfter) - (stethShares * exchangeRateBefore);
  return changeInSteth;
};

const getTotalSteth = async (options: FetchOptions) => {
  //steth or steth derivative holding
  const WSTETH = ADDRESSES.ethereum.WSTETH
  const STETH = ADDRESSES.ethereum.STETH
  const KARAK_WSTETH = "0xa3726beDFD1a8AA696b9B4581277240028c4314b"
  const SYMBIOTIC_WSTETH = "0xC329400492c6ff2438472D4651Ad17389fCb843a"
  const WEETHS = "0x917ceE801a67f933F2e6b33fC0cD1ED2d5909D88"
  const WEETHK = "0x7223442cad8e9cA474fC40109ab981608F8c4273"
  const WEETHK_HOLDER = "0xFdc479a18d06e2721d17024b549f3f6173a68805"
  const GWEI = 1000000000
  const wstethExchangeRate = (await options.api.call({
    target: WSTETH,
    abi: "function getStETHByWstETH(uint256 _wstETHAmount) external view returns (uint256)",
    params: [1000000000],
  }));

  const STETH_HOLDERS = [WEETHS, WEETHK]
  var totalSteth = BigInt(0);
  for (const holder of STETH_HOLDERS) {
    const stethHolding = await options.api.call({
      target: STETH,
      abi: "function balanceOf(address account) external view returns (uint256)",
      params: [holder],
    });
    let wstethHolding = await options.api.call({
      target: WSTETH,
      abi: "function balanceOf(address account) external view returns (uint256)",
      params: [holder],
    });

    totalSteth = BigInt(totalSteth) + BigInt(stethHolding) + BigInt(wstethHolding) * BigInt(wstethExchangeRate) / BigInt(GWEI);
  }

  let restakedWstethSymbiotic = await options.api.call({
    target: SYMBIOTIC_WSTETH,
    abi: "function balanceOf(address account) external view returns (uint256)",
    params: [WEETHS],
    permitFailure: true,
  });
  let restakedWstethKarak = await options.api.call({
    target: KARAK_WSTETH,
    abi: "function balanceOf(address account) external view returns (uint256)",
    params: [WEETHK_HOLDER],
    permitFailure: true,
  });

  restakedWstethSymbiotic = restakedWstethSymbiotic || 0
  restakedWstethKarak = restakedWstethKarak || 0

  totalSteth = totalSteth + BigInt(restakedWstethSymbiotic * wstethExchangeRate / GWEI + restakedWstethKarak * wstethExchangeRate / GWEI);
  return Number(totalSteth);
};

const getPayoutDetails = async (options: FetchOptions, target: string) => {
  const [asset_eth, rate_eth] = await Promise.all([
    options.api.call({
      target: target,
      abi: "function base() external view returns (address)",
    }),
    options.api.call({
      target: target,
      abi: "function getRate() external view returns (uint256 rate)",
    }),
  ]);
  return [asset_eth, rate_eth];
};

// Depositor yield = shares outstanding at the start of the day x growth of the accountant's getRate().
// getRate() is net of fees: management fees accrue in feesOwedInBase and leave the vault on claimFees.
// Counted per chain with that chain's own share supply and accountant: shares bridged between Ethereum,
// Optimism and Scroll are burned on one chain and minted on the other, so the two supplies never overlap.
//
// Not counted for the weETH-backed vaults: Liquid ETH (every chain), Super Symbiotic LRT (weETHs
// 0x917ceE801a67f933F2e6b33fC0cD1ED2d5909D88) and King Karak LRT (weETHk 0x7223442cad8e9cA474fC40109ab981608F8c4273).
// Their yield is the eETH staking reward on the weETH they hold, and fees/ether-fi-stake already books the staking
// rewards on all eETH, so counting it here would show the same rewards twice under the ether.fi parent.
// On 2026-12-05 Liquid ETH had 427.8k weETH supplied on Aave v3 core, about 3.5x the vault's own value on Ethereum
// (a leveraged weETH position). The stETH held by weETHs and weETHk is not eETH and is counted from the Lido rebase below.
const WEETH_BACKED_VAULTS = [LIQUID_VAULTS.ETHVault.target];

const addVaultYield = async (options: FetchOptions, dailyFees: Balances, dailySupplySideRevenue: Balances) => {
  const vaults: { target: string, accountant: string }[] = [
    ...chainConfig[options.chain].vaults.filter((v) => !WEETH_BACKED_VAULTS.includes(v.target)),
    ...(options.chain === CHAIN.ETHEREUM ? ETHEREUM_YIELD_ONLY_VAULTS : []),
  ];
  const targets = vaults.map((v) => v.target);
  const accountants = vaults.map((v) => v.accountant);
  const [supplies, decimals, bases, ratesBefore, ratesAfter] = await Promise.all([
    options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: targets, permitFailure: true }),
    options.api.multiCall({ abi: 'uint8:decimals', calls: targets, permitFailure: true }),
    options.api.multiCall({ abi: 'address:base', calls: accountants, permitFailure: true }),
    options.fromApi.multiCall({ abi: 'uint256:getRate', calls: accountants, permitFailure: true }),
    options.toApi.multiCall({ abi: 'uint256:getRate', calls: accountants, permitFailure: true }),
  ]);
  vaults.forEach((_, i) => {
    // No supply at the start of the day: vault not deployed yet or empty, nothing to book
    if (!supplies[i] || BigInt(supplies[i]) === 0n) return;
    if (!decimals[i] || !bases[i] || !ratesBefore[i] || !ratesAfter[i])
      throw new Error(`ether.fi liquid: failed to read rate for active vault ${vaults[i].target} on ${options.chain}`);
    const yieldRaw = BigInt(supplies[i]) * (BigInt(ratesAfter[i]) - BigInt(ratesBefore[i])) / (10n ** BigInt(decimals[i]));
    dailyFees.add(bases[i], yieldRaw, MetricLabels.VAULT_YIELD);
    dailySupplySideRevenue.add(bases[i], yieldRaw, MetricLabels.VAULT_YIELD_TO_DEPOSITORS);
  });
};

// Holder yield of the Midas-issued tokens = supply at the start of the day x growth of the oracle's lastAnswer().
// The Liquid BoringVaults' own holdings are left out: their yield is already in the vault's getRate() (addVaultYield).
const addMidasTokenYield = async (options: FetchOptions, dailyFees: Balances, dailySupplySideRevenue: Balances) => {
  const tokens = OPTIMISM_MIDAS_TOKENS.map((t) => t.token);
  const oracles = OPTIMISM_MIDAS_TOKENS.map((t) => t.oracle);
  const balanceCalls = OPTIMISM_MIDAS_TOKENS.flatMap((t) => chainConfig[options.chain].vaults.map((v) => ({ target: t.token, params: [v.target] })));
  const [supplies, vaultBalances, decimals, oracleDecimals, pricesBefore, pricesAfter] = await Promise.all([
    options.fromApi.multiCall({ abi: 'uint256:totalSupply', calls: tokens, permitFailure: true }),
    options.fromApi.multiCall({ abi: 'erc20:balanceOf', calls: balanceCalls, permitFailure: true }),
    options.api.multiCall({ abi: 'uint8:decimals', calls: tokens, permitFailure: true }),
    options.api.multiCall({ abi: 'uint8:decimals', calls: oracles, permitFailure: true }),
    options.fromApi.multiCall({ abi: 'int256:lastAnswer', calls: oracles, permitFailure: true }),
    options.toApi.multiCall({ abi: 'int256:lastAnswer', calls: oracles, permitFailure: true }),
  ]);
  const vaultCount = chainConfig[options.chain].vaults.length;
  OPTIMISM_MIDAS_TOKENS.forEach((t, i) => {
    // No supply at the start of the day: token not deployed yet or not minted, nothing to book
    if (!supplies[i] || BigInt(supplies[i]) === 0n) return;
    const heldByVaults = vaultBalances.slice(i * vaultCount, (i + 1) * vaultCount);
    if (decimals[i] == null || oracleDecimals[i] == null || !pricesBefore[i] || !pricesAfter[i] || heldByVaults.some((b: any) => b == null))
      throw new Error(`ether.fi liquid: failed to read Midas token ${t.token} on ${options.chain}`);
    const supply = BigInt(supplies[i]) - heldByVaults.reduce((acc: bigint, b: any) => acc + BigInt(b), 0n);
    const yieldRaw = supply * (BigInt(pricesAfter[i]) - BigInt(pricesBefore[i])) / (10n ** BigInt(decimals[i]));
    const dailyYield = Number(yieldRaw) / 10 ** Number(oracleDecimals[i]);
    if (t.cgDenomination) {
      dailyFees.addCGToken(t.cgDenomination, dailyYield, MetricLabels.MIDAS_TOKEN_YIELD);
      dailySupplySideRevenue.addCGToken(t.cgDenomination, dailyYield, MetricLabels.MIDAS_TOKEN_YIELD_TO_HOLDERS);
    } else {
      dailyFees.addUSDValue(dailyYield, MetricLabels.MIDAS_TOKEN_YIELD);
      dailySupplySideRevenue.addUSDValue(dailyYield, MetricLabels.MIDAS_TOKEN_YIELD_TO_HOLDERS);
    }
  });
};

/**
 * EtherFi Liquid Revenue Stream Categories:
 *
 * LIQUID_VAULT_FEES: Management fees from vault products (protocol only)
 * VAULT_YIELD: net yield paid to depositors, from accountant getRate() growth
 *   (weETH-backed vaults excluded, ether.fi Stake already counts their staking rewards)
 * stETH_STAKING_REWARDS: Lido stETH rebasing rewards on the weETHs/weETHk holdings
 *   (2.5% to protocol, rest to vault depositors)
 *
 * Note: Different revenue streams have different protocol vs supply side splits
 */
const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  // liquid earnings
  for (const vault of chainConfig[options.chain].vaults) {
    let accountStateAbi = ''
    if (vault.version == 'v1') {
      accountStateAbi = accountStateV1Abi
    } else {
      accountStateAbi = accountStateV2Abi
    }
    const vaultState = await options.fromApi.call({
      abi: accountStateAbi,
      target: vault.accountant,
      // some Ethereum accountants postdate its start
      permitFailure: options.chain === CHAIN.ETHEREUM,
    });

    if (vaultState) {
      // v1 accountants expose the bps as `platformFee`; v2 as `managementFee`.
      const feeBps = vault.version === 'v1' ? vaultState.platformFee : vaultState.managementFee;
      const totalSupply_vault = await getTotalSupply(options, vault.target);
      const [asset_vault, rate_vault] = await getPayoutDetails(options, vault.accountant);
      const vaultDecimals = await options.api.call({
        target: vault.target,
        abi: 'function decimals() view returns (uint8)',
      });
      // Keep math in bigint: 18-dec vault TVLs (~1e22) overflow Number precision.
      const tvlBaseRaw = (BigInt(totalSupply_vault) * BigInt(rate_vault)) / (10n ** BigInt(vaultDecimals));
      const dailyFeeRaw = (tvlBaseRaw * BigInt(feeBps)) / 10000n / BigInt(YEAR);

      dailyFees.add(asset_vault, dailyFeeRaw, MetricLabels.MANAGEMENT_FEES);
      dailyRevenue.add(asset_vault, dailyFeeRaw, MetricLabels.MANAGEMENT_FEES);
    }
  }

  await addVaultYield(options, dailyFees, dailySupplySideRevenue);
  if (options.chain === CHAIN.OPTIMISM) await addMidasTokenYield(options, dailyFees, dailySupplySideRevenue);

  // stETH holding rewards from Lido rebasing (protocol keeps revenue portion, vault depositors get fees).
  // weETHs and weETHk are left out of addVaultYield, so their stETH rebase is counted here.
  if (options.chain === CHAIN.ETHEREUM) {
    const totalSteth = await getTotalSteth(options);
    const stethFees = await getStethFees(options, totalSteth);
    const stethRevenue = totalSteth * 3.5 / 100 * 0.025 / 365
    dailyFees.add(STETH, stethFees + stethRevenue, MetricLabels.stETH_STAKING_REWARDS);
    dailyRevenue.add(STETH, stethRevenue, MetricLabels.stETH_STAKING_REWARDS); // Protocol share (2.5%)
    dailySupplySideRevenue.add(STETH, stethFees, MetricLabels.stETH_STAKING_REWARDS); // Depositor share (rebasing rewards)
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const adapter: Adapter = {
  version: 1,
  pullHourly: false,
  // A vault's getRate() can fall (UltraUSD -1.41% on 2025-01-23, USD vault -0.04% on 2025-02-21): depositors lost value
  // that day, so the yield, and with it fees and supply side revenue, is negative. Losses are counted, not clamped.
  allowNegativeValue: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Fees: "Yield generated by ether.fi liquid vaults: yield paid to depositors (accountant getRate growth), management fees, stETH rewards on vault holdings, and the yield of the Liquid tokens issued through Midas on Optimism (liquidRWA, liquidRESERVE, weEUR). Excludes the depositor yield of the weETH-backed vaults (Liquid ETH, weETHs, weETHk), which is eETH staking reward already counted under ether.fi Stake.",
    Revenue: "Protocol's share of fees including liquid vault management fees",
    ProtocolRevenue: "Liquid vault management fees and the protocol's 2.5% share of stETH rewards on vault holdings, all retained by ether.fi.",
    SupplySideRevenue: "Yield paid to vault depositors, measured as shares outstanding x daily growth of the accountant getRate() (net of fees), plus stETH rewards on vault holdings, plus the yield of liquidRWA, liquidRESERVE and weEUR holders on Optimism (supply outside the Liquid vaults x daily growth of the Midas oracle price). Excludes the weETH-backed vaults (Liquid ETH, weETHs, weETHk), whose yield is eETH staking reward already counted under ether.fi Stake.",
  },
  breakdownMethodology: {
    Fees: {
      [MetricLabels.MANAGEMENT_FEES]: 'Annualized management fees charged on the TVL of the liquid vaults on Ethereum, Optimism and Scroll, prorated daily.',
      [MetricLabels.VAULT_YIELD]: 'Yield earned by vault depositors: shares outstanding at the start of the day x the change in the accountant getRate() over the day. The rate is net of fees. Negative on days a vault loses value. Excludes the weETH-backed vaults (Liquid ETH, weETHs, weETHk).',
      [MetricLabels.stETH_STAKING_REWARDS]: 'Lido rebasing rewards accrued on the stETH/wstETH held by the weETHs and weETHk vaults, including their restaked wstETH positions.',
      [MetricLabels.MIDAS_TOKEN_YIELD]: 'Yield of the ether.fi Liquid tokens issued through Midas on Optimism (liquidRWA, liquidRESERVE, weEUR): supply at the start of the day, less what the Liquid vaults hold, x the change in the Midas oracle price over the day. weEUR is priced in EUR. Negative on days the price falls.',
    },
    Revenue: {
      [MetricLabels.MANAGEMENT_FEES]: 'All liquid vault management fees are retained by the protocol.',
      [MetricLabels.stETH_STAKING_REWARDS]: 'Protocol keeps a 2.5% share of the stETH staking rewards on vault holdings.',
    },
    SupplySideRevenue: {
      [MetricLabels.VAULT_YIELD_TO_DEPOSITORS]: 'All vault yield reflected in getRate() goes to depositors. Excludes the weETH-backed vaults (Liquid ETH, weETHs, weETHk).',
      [MetricLabels.stETH_STAKING_REWARDS]: 'stETH rebasing rewards passed on to vault depositors (everything above the 2.5% protocol share).',
      [MetricLabels.MIDAS_TOKEN_YIELD_TO_HOLDERS]: 'All growth of the Midas oracle price of liquidRWA, liquidRESERVE and weEUR goes to their holders.',
    },
  }
};

export default adapter;
