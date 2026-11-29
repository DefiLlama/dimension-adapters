import ADDRESSES from '../helpers/coreAssets.json'
import { CHAIN } from "../helpers/chains";
import { FetchOptions, FetchResultV2, SimpleAdapter } from "../adapters/types";

const OLD_EXCHANGE_CONTRACT = '0x835Ba5b1B202773A94Daaa07168b26B22584637a';
const NEW_EXCHANGE_CONTRACT = '0x62230CeA619F734cc215bB8074bbF07bE4Eb633e';
const UPGRADE_TIMESTAMP = 1777300239; // Apr-27-2026 02:30:39 PM UTC
const QUOTE_TOKEN = ADDRESSES.katana.VB_USDC;
// Event quantities are in pips (8 decimals), USDC is 6 decimals
const PIP_DECIMALS_ADJUSTMENT = 1e2;

const ABIS = {
  TradeExecuted: 'event TradeExecuted (address buyWallet, address sellWallet, string baseAssetSymbol, string quoteAssetSymbol, uint64 baseQuantity, uint64 quoteQuantity, uint8 makerSide, int64 makerFeeQuantity, uint64 takerFeeQuantity)',
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const targets: string[] = [];
  if (options.fromTimestamp < UPGRADE_TIMESTAMP) targets.push(OLD_EXCHANGE_CONTRACT);
  if (options.toTimestamp >= UPGRADE_TIMESTAMP) targets.push(NEW_EXCHANGE_CONTRACT);

  const logs = await options.getLogs({ targets, eventAbi: ABIS.TradeExecuted });
  for (const log of logs) {
    dailyVolume.add(QUOTE_TOKEN, Number(log.quoteQuantity) / PIP_DECIMALS_ADJUSTMENT);
    const makerFee = Number(log.makerFeeQuantity) / PIP_DECIMALS_ADJUSTMENT;
    const takerFee = Number(log.takerFeeQuantity) / PIP_DECIMALS_ADJUSTMENT;
    dailyFees.add(QUOTE_TOKEN, takerFee, 'Taker Fees');
    dailyRevenue.add(QUOTE_TOKEN, takerFee, 'Trading Fees To Protocol');
    if (makerFee > 0) {
      dailyFees.add(QUOTE_TOKEN, makerFee, 'Maker Fees');
      dailyRevenue.add(QUOTE_TOKEN, makerFee, 'Trading Fees To Protocol');
    } else if (makerFee < 0) {
      // negative maker fee is a rebate paid to the maker out of taker fees
      dailySupplySideRevenue.add(QUOTE_TOKEN, -makerFee, 'Maker Rebates');
      dailyRevenue.subtractToken(QUOTE_TOKEN, -makerFee, 'Trading Fees To Protocol');
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue,
    dailySupplySideRevenue,
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  start: '2026-01-12',
  chains: [CHAIN.KATANA],
  skipBreakdownValidation: true,
  methodology: {
    Volume: 'Count trade size from TradeExecuted from exchange contract',
    Fees: 'Total fees paid by makers and takers. Maker rebates (negative maker fees) are not counted as fees.',
    Revenue: 'Trading fees kept by the exchange, net of maker rebates.',
    SupplySideRevenue: 'Rebates paid to makers.',
  },
  breakdownMethodology: {
    Fees: {
      'Maker Fees': 'Fees paid by makers on trades',
      'Taker Fees': 'Fees paid by takers on trades',
    },
    Revenue: {
      'Trading Fees To Protocol': 'Maker and taker fees kept by the exchange, net of maker rebates',
    },
    SupplySideRevenue: {
      'Maker Rebates': 'Rebates paid to makers, recorded as negative maker fees',
    },
  }
}

export default adapter;
