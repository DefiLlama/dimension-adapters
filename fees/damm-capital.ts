import { CHAIN } from "../helpers/chains";
import { lagoonCuratorAdapter } from "../helpers/lagoon";

export default lagoonCuratorAdapter({
  curator: 'DAMM Capital',
  // flagship vaults only, the Algo vaults they invest in charge no fees
  chainConfig: {
    [CHAIN.ETHEREUM]: {
      start: '2025-09-30',
      vaults: [
        { address: '0x3c63f3ce75dc83735745cf4e86b63414d95ee355', initializedAt: 1759271171 }, // DAMMeth
        { address: '0x7ededf832b5c9d8afa8f7365936100581a6db756', initializedAt: 1785446495 }, // DAMMbtc
      ],
    },
    [CHAIN.ARBITRUM]: {
      start: '2025-08-12',
      vaults: [
        { address: '0xe5d6eb448ac5a762c1ebe8cd1692b9cd08025176', initializedAt: 1755004942 }, // DAMMstable
      ],
    },
  },
  rates: {
    performance: '15% on DAMMeth and DAMMbtc, 17.5% on DAMMstable',
    management: '0.25% on DAMMstable, 0% on DAMMeth and DAMMbtc',
    entryExit: '0%',
    lagoon: '7.5%',
  },
});
