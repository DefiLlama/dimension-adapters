import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

const FARMING_CONTRACT = "0xd5B5f1CA0fa5636ac54b0a0007BA374A1513346e";

const LABEL_B2_HIVE = "B2 Hive";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const b2PerBlock = await options.api.call({
    target: FARMING_CONTRACT,
    abi: "function b2PerBlock() view returns (uint256)",
  });
  const startBlock = Number(
    await options.api.call({
      target: FARMING_CONTRACT,
      abi: "function startBlock() view returns (uint256)",
    }),
  );
  const endBlock = Number(
    await options.api.call({
      target: FARMING_CONTRACT,
      abi: "function endBlock() view returns (uint256)",
    }),
  );

  const fromBlock = await options.getFromBlock();
  const toBlock = await options.getToBlock();

  const overlapStart = Math.max(fromBlock, startBlock);
  const overlapEnd = Math.min(toBlock, endBlock);

  if (overlapEnd > overlapStart) {
    const emittedWei = BigInt(b2PerBlock) * BigInt(overlapEnd - overlapStart);
    const amount = Number(emittedWei) / 1e18;
    if (amount > 0) {
      dailyTokenIncentives.addCGToken("bsquared-network", amount, LABEL_B2_HIVE);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BSQUARED],
  start: "2025-04-29",
  methodology: {
    TokenIncentives:
      "Tracks B2 liquidity mining rewards from the B2 Hive farming contract on B-Squared based on b2PerBlock across blocks mined within [startBlock, endBlock].",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_B2_HIVE]:
        "B2 rewards emitted per block by the B2 Hive farming contract (0xd5B5...346e) on B-Squared.",
    },
  },
};

export default adapter;
