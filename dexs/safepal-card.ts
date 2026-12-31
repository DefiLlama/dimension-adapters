import ADDRESSES from '../helpers/coreAssets.json'
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// SafePal Card uses Fiat24 card infrastructure on Arbitrum. Spend is emitted by
// the shared Fiat24 card spend contract, so attribution is narrowed to SafePal
// accounts via Fiat24Account.walletProvider(tokenId) == 8026 (ownerOf(8026) is
// SafePal's anchor wallet 0xc2005d5ae1fe27a481674fe7a12a012dfe35ee04).

const SPEND_CONTRACT = "0xe2e3B88B9893e18D0867c08f9cA93f8aB5935b14";
const NFT_CONTRACT = "0x133CAEecA096cA54889db71956c7f75862Ead7A0";
const SAFEPAL_WALLET_PROVIDER = 8026;

const SPEND_EVENT = "event Authorized (string authorizationToken, uint256 indexed tokenId, address indexed sender, string cardId, address cardCurrency, uint256 paidAmount)";
const CURRENT_DECIMALS = 2;

const FIAT24_CURRENCIES = new Set([
  "0xbe00f3db78688d9704bcb4e0a827aea3a9cc0d62", //USD
  "0x2c5d06f591d0d8cd43ac232c2b654475a142c7da", //EUR
  "0xd41f1f0cf89fd239ca4c1f8e8ada46345c86b0a4", //CHF
  "0x7288ac74d211735374a23707d1518dcbbc0144fd", //CNH
]);

const chainConfig: Record<string, { start: string; rateContract: string; usd24: string; rateDivisor: number }> = {
  [CHAIN.ARBITRUM]: {
    start: "2024-11-27",
    rateContract: "0x4582f67698843Dfb6A9F195C0dDee05B0A8C973F",
    usd24: "0xbE00f3db78688d9704BCb4e0a827aea3a9Cc0D62",
    rateDivisor: 1e4,
  },
};

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const { rateContract, usd24, rateDivisor } = chainConfig[options.chain];

  const spendLogs = await options.getLogs({
    target: SPEND_CONTRACT,
    eventAbi: SPEND_EVENT,
  });

  const validLogs = spendLogs.filter((log) =>
    FIAT24_CURRENCIES.has(log.cardCurrency.toLowerCase()),
  );
  if (validLogs.length === 0) return { dailyVolume };

  const tokenIds = Array.from(
    new Set(validLogs.map((log) => log.tokenId.toString())),
  );
  const providers = await options.api.multiCall({
    target: NFT_CONTRACT,
    abi: "function walletProvider(uint256) view returns (uint256)",
    calls: tokenIds,
  });

  const safepalTokens = new Set<string>();
  tokenIds.forEach((tokenId, i) => {
    if (Number(providers[i]) === SAFEPAL_WALLET_PROVIDER) {
      safepalTokens.add(tokenId);
    }
  });

  const currencyMap = new Map<string, number>();

  for (const log of validLogs) {
    if (!safepalTokens.has(log.tokenId.toString())) continue;

    const currency = log.cardCurrency.toLowerCase();
    const amount = Number(log.paidAmount) / 10 ** CURRENT_DECIMALS;
    currencyMap.set(currency, (currencyMap.get(currency) ?? 0) + amount);
  }

  if (currencyMap.size === 0) return { dailyVolume };

  const currencies = Array.from(currencyMap.keys());
  const rates = await options.api.multiCall({
    target: rateContract,
    abi: "function getExchangeRate(address inputToken, address outputToken) view returns (uint256)",
    calls: currencies.map((currency) => ({ params: [usd24, currency] })),
  });

  currencies.forEach((currency, i) => {
    const rate = Number(rates[i]);
    if (rate) dailyVolume.addUSDValue(currencyMap.get(currency)! * rateDivisor / rate);
  });

  return { dailyVolume };
};

const methodology = {
  Volume: "Total USD value spent by SafePal card holders via Fiat24 issuer.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology,
};

export default adapter;
