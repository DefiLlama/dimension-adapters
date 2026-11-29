import { ChainApi } from "@defillama/sdk";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Bonding-curve Portals. Tokens keep trading on the Portal they launched with, so every release is included.
// Registry: https://github.com/stoxesfun/stoxes-fun/blob/a1d224519849fd2961874b76412bf92f0d6d6683/deployments/bsc-mainnet.json
// and deployments/bsc-mainnet-previous.json at the same commit.
// The Nov 28 BNB router (0xfc357aff988e96e3ba857209c89c6525aa59ee78) emits BoughtWithNative / SoldToNative
// for the same Portal fill. Those router events are not counted.
// Curve tax is still TaxRouted on the Portal (protocol share included). The tax processor's Processed
// event is a later PancakeSwap-phase harvest, not a curve trade, so it is not counted.
const PORTALS = [
  "0xbe446b5baaaa003121b1196b01a1476a1ccaacc0", // 2026-10-07 release (factory block 126154254)
  "0x5515ec89047e91ed6f639f23fddf784293cdfcb5", // 2026-11-12 audited release (factory block 133111865)
  "0x7e22b0f25712ca3a7993bf137aa9b506ff40410b", // 2026-11-28 integrator release, from block 136211366
];

// Same event types on the Nov 12 and Nov 28 Portals (third Bought indexed arg is `origin`).
// October Sold and TaxRouted use the same topics (tx 0x5a03b67d9c495df96c66627cf154ad5b6153640d7c38f815049b0c00f0a281e4).
// 1% curve fee (CURVE_FEE_BPS = 100) and protocol tax share min(tax, 0.3% of trade) go to the treasury.
// Nov 28 source: src/bnb/StoxesBnbIntegratorPortal.sol at the commit above.
const eventAbis = {
  bought: "event Bought(address indexed token, address indexed buyer, address indexed origin, uint256 quoteSpent, uint256 fee, uint256 tax, uint256 tokensOut, uint256 refund)",
  sold: "event Sold(address indexed token, address indexed seller, uint256 tokensIn, uint256 grossQuote, uint256 fee, uint256 tax, uint256 quoteOut)",
  taxRouted: "event TaxRouted(address indexed token, uint256 protocolAmount, uint256 commissionAmount, uint256 vaultAmount, uint256 creatorAmount, uint256 burnAmount, uint256 liquidityAmount)",
};
const tokenStateAbi = "function tokenState(address token) view returns (uint8 kind, address quoteToken, bool graduated, bool finalized, uint256 sold, uint256 quoteReserve)";

const LABELS = {
  curveFee: "Curve Trading Fees",
  tokenTax: "Token Tax",
  taxProtocol: "Token Tax To Protocol",
  taxCommission: "Token Tax To Referrers",
  taxVault: "Token Tax To Token Vaults",
  taxCreator: "Token Tax To Creators",
  taxBurn: "Token Tax To Buyback Burn",
  taxLiquidity: "Token Tax To Liquidity",
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [buys, sells, taxes] = await Promise.all([
    options.getLogs({ targets: PORTALS, eventAbi: eventAbis.bought, flatten: false }),
    options.getLogs({ targets: PORTALS, eventAbi: eventAbis.sold, flatten: false }),
    options.getLogs({ targets: PORTALS, eventAbi: eventAbis.taxRouted, flatten: false }),
  ]);

  const calls = PORTALS.flatMap((portal, i) => {
    const tokens = new Set([...buys[i], ...sells[i], ...taxes[i]].map((l: any) => l.token.toLowerCase()));
    return [...tokens].map((token) => ({ target: portal, params: [token] }));
  });
  // Quote is chosen once at registration and does not change, so the latest block is enough.
  // A historical eth_call fails on public BSC nodes that keep logs but prune state.
  const quoteOf: Record<string, string> = {};
  if (calls.length) {
    const latestApi = new ChainApi({ chain: options.chain });
    const states = await latestApi.multiCall({ abi: tokenStateAbi, calls });
    calls.forEach((c, i) => { quoteOf[`${c.target}-${c.params[0]}`] = states[i].quoteToken; });
  }

  PORTALS.forEach((portal, i) => {
    const quote = (l: any) => quoteOf[`${portal}-${l.token.toLowerCase()}`];

    const addTrade = (l: any, quoteAmount: bigint) => {
      dailyVolume.add(quote(l), quoteAmount);
      dailyFees.add(quote(l), l.fee, LABELS.curveFee);
      dailyRevenue.add(quote(l), l.fee, LABELS.curveFee);
    };
    buys[i].forEach((l: any) => addTrade(l, l.quoteSpent));
    sells[i].forEach((l: any) => addTrade(l, l.grossQuote));

    taxes[i].forEach((l: any) => {
      dailyFees.add(quote(l), l.protocolAmount, LABELS.tokenTax);
      dailyRevenue.add(quote(l), l.protocolAmount, LABELS.taxProtocol);
      const supplySide: [string, bigint][] = [
        [LABELS.taxCommission, l.commissionAmount],
        [LABELS.taxVault, l.vaultAmount],
        [LABELS.taxCreator, l.creatorAmount],
        [LABELS.taxBurn, l.burnAmount],
        [LABELS.taxLiquidity, l.liquidityAmount],
      ];
      supplySide.forEach(([label, amount]) => {
        dailyFees.add(quote(l), amount, LABELS.tokenTax);
        dailySupplySideRevenue.add(quote(l), amount, label);
      });
    });
  });

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Buys and sells on the Stoxes.fun bonding curves, including the October 2026, November 12, and November 28 Portals, in each token's quote asset (BNB or a Binance tokenized stock). Trades after a token graduates to PancakeSwap are excluded.",
  Fees: "1% curve fee on every bonding-curve buy and sell, plus the creator-set buy/sell tax on tax tokens.",
  UserFees: "1% curve fee and the creator-set buy/sell tax, paid by traders on every bonding-curve buy and sell.",
  Revenue: "1% curve fee plus the protocol share of token tax (up to 0.3% of trade size), both sent to the Stoxes treasury.",
  ProtocolRevenue: "1% curve fee plus the protocol share of token tax (up to 0.3% of trade size), kept by the Stoxes treasury.",
  SupplySideRevenue: "Token tax left after the protocol share, paid to referrers, token reserve vaults, creators, and the buyback-burn and liquidity reserves of the launched token.",
};

const breakdownMethodology = {
  Fees: {
    [LABELS.curveFee]: "1% fee (CURVE_FEE_BPS = 100) on every Portal buy and sell, from the fee field of Bought / Sold.",
    [LABELS.tokenTax]: "Creator-set buy/sell tax on tax tokens, split between the protocol (up to 0.3% of trade), referrers, token vaults, creators, buyback-burn and liquidity.",
  },
  UserFees: {
    [LABELS.curveFee]: "1% fee on every Portal buy and sell.",
    [LABELS.tokenTax]: "Creator-set buy/sell tax paid by traders of tax tokens.",
  },
  Revenue: {
    [LABELS.curveFee]: "1% curve fee paid to the Stoxes treasury.",
    [LABELS.taxProtocol]: "Protocol share of token tax paid to the Stoxes treasury.",
  },
  ProtocolRevenue: {
    [LABELS.curveFee]: "1% curve fee paid to the Stoxes treasury.",
    [LABELS.taxProtocol]: "Protocol share of token tax paid to the Stoxes treasury.",
  },
  SupplySideRevenue: {
    [LABELS.taxCommission]: "Token tax to commission receivers.",
    [LABELS.taxVault]: "Token tax to token reserve vaults.",
    [LABELS.taxCreator]: "Token tax to creators.",
    [LABELS.taxBurn]: "Token tax escrowed for buyback and burn of the launched token.",
    [LABELS.taxLiquidity]: "Token tax escrowed for liquidity of the launched token.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch ,
  chains: [CHAIN.BSC],
  start: "2026-10-20",
  methodology,
  breakdownMethodology,
};

export default adapter;
