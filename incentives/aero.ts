import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Canonical AERO token on Base used for pricing across all chains
// Source: https://app.aero.xyz/docs/security/
const AERO_PRICE_TOKEN = "base:0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
const VOTER_BASE = "0x49d7d4f17ec56ef8fa04e464af5d1a4942cc31e6";

// Unindexed spoke chains (Ink: 57073, Robinhood: 4663, Arc: 5042) are counted when redeemed for AERO on Base
const UNINDEXED_CHAIN_IDS = [57073, 4663, 5042];

const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");
const ZERO_TOPIC = ethers.ZeroHash;
const REDEEM_PROCESSED_ABI =
  "event RedeemProcessed(uint256 indexed _chainId, address indexed _recipient, uint256 _amount, uint256 _surplusReported)";
const REDEEM_PROCESSED_TOPIC = ethers.id("RedeemProcessed(uint256,address,uint256,uint256)");

const LABEL_GAUGE = "LP Gauge Emissions";

// xAERO (ReceiptToken) minted by LeafVoter.mintEmissions on each indexed chain
const chainConfig: Record<string, { xAero: string; start: string }> = {
  [CHAIN.BASE]: {
    xAero: "0x6cdda0e730744dc6ff67654b35350adad05ecee7",
    start: "2026-10-22",
  },
  [CHAIN.OPTIMISM]: {
    xAero: "0xbdeaea5205d16f34cb40038052d91235d87b4c54",
    start: "2026-10-22",
  },
  [CHAIN.ARBITRUM]: {
    xAero: "0x436a085b2751cb87db270ffa66f8d698f87bec82",
    start: "2026-10-22",
  },
  [CHAIN.ETHEREUM]: {
    xAero: "0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2",
    start: "2026-10-22",
  },
};

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();
  const { xAero } = chainConfig[options.chain];

  // Every LP gauge claim mints xAERO from the zero address via LeafVoter.mintEmissions
  const mintLogs = await options.getLogs({
    target: xAero,
    eventAbi: TRANSFER_ABI,
    topics: [TRANSFER_TOPIC, ZERO_TOPIC],
  });

  for (const log of mintLogs) {
    const value = BigInt(log.value);
    if (value > 0n) {
      dailyTokenIncentives.add(AERO_PRICE_TOKEN, value, LABEL_GAUGE, { skipChain: true });
    }
  }

  // On Base, also count AERO redeemed from unindexed spoke chains (Ink, Robinhood, Arc)
  if (options.chain === CHAIN.BASE) {
    for (const chainId of UNINDEXED_CHAIN_IDS) {
      const chainIdTopic = ethers.zeroPadValue(ethers.toBeHex(chainId), 32);
      const redeemLogs = await options.getLogs({
        target: VOTER_BASE,
        eventAbi: REDEEM_PROCESSED_ABI,
        topics: [REDEEM_PROCESSED_TOPIC, chainIdTopic],
      });

      for (const log of redeemLogs) {
        const amount = BigInt(log._amount);
        if (amount > 0n) {
          dailyTokenIncentives.add(AERO_PRICE_TOKEN, amount, LABEL_GAUGE, { skipChain: true });
        }
      }
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    TokenIncentives:
      "Tracks AERO gauge emissions when LPs claim them. Gauges pay xAERO receipts on each chain, which are redeemed for AERO minted on Base by the Minter.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_GAUGE]:
        "xAERO minted by LeafVoter.mintEmissions on Base, Optimism, Arbitrum, and Ethereum, plus Voter RedeemProcessed amounts on Base for Ink, Robinhood, and Arc.",
    },
  },
};

export default adapter;
