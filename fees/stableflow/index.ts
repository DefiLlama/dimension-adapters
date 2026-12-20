import { formatUnits } from 'ethers';
import { Dependencies, FetchOptions, SimpleAdapter } from '../../adapters/types';
import { CHAIN } from '../../helpers/chains';
import { getSqlFromFile, queryDuneSql } from '../../helpers/dune';
import { httpGet } from '../../utils/fetchURL';

// StableFlow's 1Click app fee recipient and referral tag: https://github.com/stableflow-ai/stableflow-app-frontend/blob/main/src/services/oneclick/index.ts
const FEE_RECIPIENT = 'reffer.near';
const REFERRAL = '1click-stableflow';
const APP_FEES = 'NEAR Intents App Fees';

type IntentsToken = { assetId: string; decimals: number; coingeckoId?: string };

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const sql = getSqlFromFile('fees/stableflow/near.sql', { day: options.dateString, recipient: FEE_RECIPIENT, referral: REFERRAL });
  const rows: { indexed: boolean; token: string | null; amount: string | null }[] = await queryDuneSql(options, sql);
  if (!rows[0]?.indexed) throw new Error(`StableFlow: Dune has not indexed NEAR past ${options.dateString} yet`);

  const feeRows = rows.filter(row => row.token);
  if (feeRows.length) {
    const tokens: IntentsToken[] = await httpGet('https://1click.chaindefuser.com/v0/tokens');
    const tokenById = new Map(tokens.map(token => [token.assetId, token]));
    for (const { token, amount } of feeRows) {
      const asset = tokenById.get(token!);
      if (!asset?.coingeckoId) throw new Error(`StableFlow: no price for ${token}`);
      dailyFees.addCGToken(asset.coingeckoId, Number(formatUnits(amount!, asset.decimals)), APP_FEES);
    }
  }

  return { dailyFees, dailyRevenue: dailyFees.clone(), dailyProtocolRevenue: dailyFees.clone() };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  // Fees from every 1Click route settle on intents.near; CCTP wrapper deposits keep only 1 raw USDC unit each and are left out.
  chains: [CHAIN.NEAR],
  start: '2025-10-10',
  dependencies: [Dependencies.DUNE],
  doublecounted: true, // near-intents counts every integrator's app fees in its gross fees
  methodology: {
    Fees: 'App fees users pay on StableFlow bridges and swaps routed through NEAR Intents (1Click). CCTP routes are excluded: StableFlow keeps only 0.000001 USDC per deposit there.',
    Revenue: 'All NEAR Intents app fees, kept by StableFlow.',
    ProtocolRevenue: "All NEAR Intents app fees, credited to StableFlow's reffer.near account.",
  },
  breakdownMethodology: {
    Fees: { [APP_FEES]: 'App fees users pay on StableFlow routes through NEAR Intents (1Click).' },
    Revenue: { [APP_FEES]: 'All NEAR Intents app fees, kept by StableFlow.' },
    ProtocolRevenue: { [APP_FEES]: "All NEAR Intents app fees, credited to StableFlow's reffer.near account." },
  },
};

export default adapter;
