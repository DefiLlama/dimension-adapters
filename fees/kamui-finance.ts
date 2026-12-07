import { CHAIN } from "../helpers/chains";
import { lagoonCuratorAdapter } from "../helpers/lagoon";

// The Lagoon vaults the Kamui TVL adapter lists; all four run Lagoon v0.6.0 with every fee rate at 0
export default lagoonCuratorAdapter({
  curator: 'Kamui',
  chainConfig: {
    [CHAIN.ETHEREUM]: {
      start: '2026-08-26',
      vaults: [
        { address: '0xcda323c2df692d989b24ba51d0acca924cf9a344', initializedAt: 1787763527 }, // Kamui Stable Vault (USDst)
        { address: '0xa5ae405242f42c47996a0c6857ff10a77f9bdee6', initializedAt: 1787780975 }, // Kamui Balanced Vault (USDbl)
        { address: '0x9e0db8f43bb91e2148b0db920e21370525cf3aab', initializedAt: 1787781047 }, // Kamui Boosted Vault (USDbt)
        { address: '0xe9fc51df9168361c9cf00383c644ae9dcf2ad6b0', initializedAt: 1792577903 }, // Kamui kGear (leveraged, Gearbox)
      ],
    },
  },
  rates: {
    performance: '0%',
    management: '0%',
    entryExit: '0%',
    lagoon: '10%',
  },
});
