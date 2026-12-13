import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { LifiFeeCollectors } from "../../helpers/aggregators/lifi";
import { FeeCollectedEvent, FeesForwardedEvent, getFeeForwarders } from "../lifi/feeSources";
import { chainConfig, FeeRouter, getRouterFeePayments, KYBER_ROUTER, normalizeToken, padAddress } from "../../aggregators/trnch";

// TRNCH charges an integrator fee on top of the routers' own fees. Fee grid set server-side by TRNCH
// (capped at 1.5%): 0.5% on a single swap, 1% on a swap of a token picked from the TRNCH Heat ranking,
// 1% on a basket (several swaps signed at once, Heat basket included), 1% on LI.FI bridges, 0.5% on swaps
// built through the TRNCH Bot API and its MCP server for AI agents. Fees are paid to the TRNCH treasury Safe
// on Robinhood Chain and to the TRNCH fee wallet on Elysium.

const FEES_COLLECTED_TOPIC = '0x28a87b6059180e46de5fb9ab35eb043e8fe00ab45afcc7789e3934ecbbcde3ea';
// amounts are bps of totalAmount when isBps, e.g. 50 bps of 0.005 HYPE in 0x479cd39cddf00f48da9115b7f627fa67028abf201478b94325afef04eda59275
const KyberFeeEvent = 'event Fee(address token, uint256 totalAmount, uint256 totalFee, address[] recipients, uint256[] amounts, bool isBps)';

const FeeLabels: Record<'lifi' | FeeRouter, string> = {
  lifi: 'LI.FI Integrator Fees',
  kyberswap: 'KyberSwap Integrator Fees',
  '0x': '0x Integrator Fees',
  uniswap: 'Uniswap Integrator Fees',
  sushiswap: 'SushiSwap Integrator Fees',
  '1inch': '1inch Integrator Fees',
  nordstern: 'Nordstern Integrator Fees',
};
const ToTreasury = 'Integrator Fees To Treasury';

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const { feeRecipient, recipientIsSafe } = chainConfig[options.chain];
  const recipient = feeRecipient.toLowerCase();
  const feeCollector = LifiFeeCollectors[options.chain]?.id;

  // LI.FI: integrator fees credited to the TRNCH recipient in the LI.FI FeeCollector (none on Elysium), and fees the
  // LI.FI FeeForwarders send straight to it. LI.FI's own cut (_lifiFee, other recipients) is not TRNCH's.
  const [collected, forwarded] = await Promise.all([
    feeCollector ? options.getLogs({ target: feeCollector, eventAbi: FeeCollectedEvent, topics: [FEES_COLLECTED_TOPIC, null, padAddress(feeRecipient)], maxBlockRange: 100000 }) : [],
    options.getLogs({ targets: getFeeForwarders(options.chain), eventAbi: FeesForwardedEvent, maxBlockRange: 100000 }),
  ]);
  for (const log of collected) {
    if (String(log._integrator).toLowerCase() === recipient) dailyFees.add(normalizeToken(log._token), log._integratorFee, FeeLabels.lifi);
  }
  for (const log of forwarded) {
    for (const fee of log.fees) {
      if (String(fee.recipient).toLowerCase() === recipient) dailyFees.add(normalizeToken(log.token), fee.amount, FeeLabels.lifi);
    }
  }

  // KyberSwap on Elysium: the fee wallet logs no native receipts, so fees are read from the router's Fee event
  if (!recipientIsSafe) {
    const kyberFees = await options.getLogs({ target: KYBER_ROUTER, eventAbi: KyberFeeEvent, maxBlockRange: 100000 });
    for (const log of kyberFees) {
      log.recipients.forEach((address: string, i: number) => {
        if (address.toLowerCase() !== recipient) return;
        const amount = log.isBps ? BigInt(log.totalAmount) * BigInt(log.amounts[i]) / 10000n : BigInt(log.amounts[i]);
        dailyFees.add(normalizeToken(log.token), amount, FeeLabels.kyberswap);
      });
    }
  }

  // KyberSwap (Robinhood Chain), 0x, Uniswap, SushiSwap, 1inch, Nordstern: fees paid to the recipient inside transactions sent to the router.
  // On Elysium a native fee paid by the 0x or Nordstern router leaves no log and is not counted.
  for (const payment of await getRouterFeePayments(options)) {
    for (const fee of payment.fees) dailyFees.add(fee.token, fee.amount, FeeLabels[payment.router]);
  }

  // TRNCH keeps all the integrator fees it receives
  const dailyRevenue = dailyFees.clone(1, ToTreasury);

  return {
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
  };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  // own copy of the starts: the runner writes fetch onto each chain entry, so sharing chainConfig with the aggregator would mix the two fetches
  adapter: Object.fromEntries(Object.entries(chainConfig).map(([chain, { start }]) => [chain, { start }])),
  methodology: {
    Fees: 'Integrator fee TRNCH adds to swaps and bridges made on TRNCH (0.5% on a single swap, 1% on a swap of a token from the TRNCH Heat ranking or on a basket of swaps, 1% on bridges, 0.5% on swaps built through the TRNCH Bot API and MCP server for AI agents), paid to the TRNCH treasury Safe on Robinhood Chain through LI.FI, KyberSwap, 0x, Uniswap, SushiSwap and 1inch, and to the TRNCH fee wallet on Elysium through LI.FI, KyberSwap, 0x and Nordstern. Native-token fees paid by the 0x and Nordstern routers on Elysium leave no on-chain record and are not counted. Router and DEX fees are excluded.',
    UserFees: 'Users pay the full TRNCH integrator fee.',
    Revenue: 'All integrator fees received by the TRNCH treasury Safe and the TRNCH fee wallet are kept by TRNCH.',
    ProtocolRevenue: 'All integrator fees go to the TRNCH treasury.',
  },
  breakdownMethodology: {
    Fees: {
      [FeeLabels.lifi]: 'TRNCH integrator fees on LI.FI swaps and bridges, credited to the TRNCH Safe by the LI.FI FeeCollector or sent to the TRNCH Safe or fee wallet by the LI.FI FeeForwarder.',
      [FeeLabels.kyberswap]: 'TRNCH integrator fees paid to the TRNCH Safe in KyberSwap router transactions, and on Elysium the fees the KyberSwap router Fee event pays to the TRNCH fee wallet.',
      [FeeLabels['0x']]: 'TRNCH integrator fees paid to the TRNCH Safe or fee wallet in 0x AllowanceHolder transactions.',
      [FeeLabels.uniswap]: 'TRNCH integrator fees paid to the TRNCH Safe in Uniswap Universal Router transactions.',
      [FeeLabels.sushiswap]: 'TRNCH integrator fees paid to the TRNCH Safe in SushiSwap RedSnwapper transactions.',
      [FeeLabels['1inch']]: 'TRNCH integrator fees paid to the TRNCH Safe in 1inch router transactions.',
      [FeeLabels.nordstern]: 'TRNCH integrator fees paid to the TRNCH fee wallet in Nordstern Guard transactions on Elysium.',
    },
    UserFees: {
      [FeeLabels.lifi]: 'TRNCH integrator fees on LI.FI swaps and bridges.',
      [FeeLabels.kyberswap]: 'TRNCH integrator fees on KyberSwap swaps.',
      [FeeLabels['0x']]: 'TRNCH integrator fees on 0x swaps.',
      [FeeLabels.uniswap]: 'TRNCH integrator fees on Uniswap swaps.',
      [FeeLabels.sushiswap]: 'TRNCH integrator fees on SushiSwap swaps.',
      [FeeLabels['1inch']]: 'TRNCH integrator fees on 1inch swaps.',
      [FeeLabels.nordstern]: 'TRNCH integrator fees on Nordstern swaps.',
    },
    Revenue: {
      [ToTreasury]: 'Integrator fees received by the TRNCH treasury Safe and the TRNCH fee wallet.',
    },
    ProtocolRevenue: {
      [ToTreasury]: 'Integrator fees received by the TRNCH treasury Safe and the TRNCH fee wallet.',
    },
  },
};

export default adapter;
