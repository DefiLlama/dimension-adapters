import { CHAIN } from "../helpers/chains";
import { lagoonCuratorAdapter } from "../helpers/lagoon";

export default lagoonCuratorAdapter({
  curator: '1212 Capital',
  chainConfig: {
    [CHAIN.ETHEREUM]: {
      start: '2025-11-28',
      vaults: [
        { address: '0xbb30c3b6046debcbe941281218d18dec8ecebeb5', initializedAt: 1764354311 }, // 1212.Stable
        { address: '0xc35ce0c1acfc448d18ddacbf641b09f2a18e1958', initializedAt: 1780585835 }, // 1212.Alpha
      ],
    },
  },
  rates: {
    performance: '20%',
    management: '2% on 1212.Alpha, 0% on 1212.Stable',
    entryExit: '0%',
    lagoon: '10%',
  },
});
