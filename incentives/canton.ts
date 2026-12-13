import { FetchOptions, ProtocolType, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

const API_URL =
  "https://fossil-outlook-levitate-gloomy.cantonscan.com/api/mining-rounds/timeseries?interval=day";
// Canton Coin was listed on CoinGecko on 2025-11-12; prior days use avgAmuletPrice from CantonScan.
const CANTON_ADDED_TO_CG_TOKEN_ON = "2025-11-12";

const LABEL_APP_REWARDS = "App Rewards";
const LABEL_VALIDATOR_REWARDS = "Validator Rewards";
const LABEL_SUPER_VALIDATOR_REWARDS = "Super Validator Rewards";

const REWARD_FIELDS: { field: string; label: string }[] = [
  { field: "appRewards", label: LABEL_APP_REWARDS },
  { field: "validatorRewards", label: LABEL_VALIDATOR_REWARDS },
  { field: "superValidatorRewards", label: LABEL_SUPER_VALIDATOR_REWARDS },
];

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const response = await fetchURL(API_URL);
  const rows: any[] = response?.data;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("Canton incentives: CantonScan API returned no data");
  }

  const row = rows.find((d: any) => d.date === options.dateString);
  if (!row) {
    throw new Error(`Canton incentives: no data found for ${options.dateString}`);
  }

  const useApiPrice =
    options.dateString <= CANTON_ADDED_TO_CG_TOKEN_ON && Number(row.avgAmuletPrice) > 0;
  const apiPrice = Number(row.avgAmuletPrice);

  for (const { field, label } of REWARD_FIELDS) {
    const amount = Number(row[field] || 0);
    if (amount <= 0) continue;

    if (useApiPrice) {
      dailyTokenIncentives.addUSDValue(amount * apiPrice, label);
    } else {
      dailyTokenIncentives.addCGToken("canton-network", amount, label);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 1,
  protocolType: ProtocolType.CHAIN,
  fetch,
  chains: [CHAIN.CANTON],
  start: "2024-06-26",
  methodology: {
    TokenIncentives:
      "Tracks daily Canton Coin (CC) minting rewards distributed across applications, validators, and super validators on the Canton Network.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_APP_REWARDS]:
        "Canton tokens distributed daily to applications participating in the network.",
      [LABEL_VALIDATOR_REWARDS]:
        "Canton tokens minted daily for validators earning proof-of-life and transaction rewards.",
      [LABEL_SUPER_VALIDATOR_REWARDS]:
        "Canton tokens minted daily for institutional super validators running the Global Synchronizer.",
    },
  },
};

export default adapter;
