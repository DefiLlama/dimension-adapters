import { CHAIN } from "../helpers/chains";
import { lagoonCuratorAdapter } from "../helpers/lagoon";

// Lagoon vaults the TVL adapter lists for these chains, except Coinshift Leveraged USPC
// (0x09252d2c4afca9b1479efdd39faa53de9ff23114): Gami USDC holds ~99% of its shares,
// so its yield is already in Gami USDC's share price
export default lagoonCuratorAdapter({
  curator: 'Gami Labs',
  chainConfig: {
    [CHAIN.ETHEREUM]: {
      start: '2025-10-17',
      vaults: [
        { address: '0xdae854d0896ad2fee335689a3f7b4a95fd1a3e46', initializedAt: 1760724647 }, // Gami USDC
        { address: '0x33e1339567c183fbadcb43f72d11c47229d468ab', initializedAt: 1762176815 }, // Gami Stake DAO USDC
        { address: '0x2a676c2744421b4fae65ce86b47adacb620047d4', initializedAt: 1768498907 }, // Gami hemiBTC
        { address: '0x2031eceec018549a2c729cacd6c0bfc4be2524ed', initializedAt: 1769240855 }, // Gami ETH
        { address: '0xfab0f56c28e3f874b15922b213e696f37b670916', initializedAt: 1772442083 }, // Coinshift Conservative USPC
        { address: '0x57e6824a8b15b709cefb4ccef644ba1349057e77', initializedAt: 1779906995 }, // xBTCY
        { address: '0x9ff1883ec71d6f6990cb50575cce8ee83f9b8fed', initializedAt: 1794833099 }, // Gami USDC High Yield
      ],
    },
    [CHAIN.AVAX]: {
      start: '2026-03-13',
      vaults: [
        { address: '0xb3a2bcb30c1460d88db18b42a29fae2399952874', initializedAt: 1773404107 }, // USDC Avalanche Core
      ],
    },
  },
  rates: {
    performance: '20%, 10% on Gami Stake DAO USDC, Coinshift Conservative USPC and xBTCY',
    management: '0%',
    entryExit: '0%',
    lagoon: '7.5%, 10% on xBTCY',
  },
});
