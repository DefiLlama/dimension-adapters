
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { getDefaultDexTokensBlacklisted } from "../../helpers/lists";
import { formatAddress } from "../../utils/utils";

const event_swap = 'event Swap (address sender, uint256 inputAmount, address inputToken, uint256 amountOut, address outputToken, int256 slippage, uint32 referralCode)';
const event_multiswap = 'event SwapMulti(address sender, uint256[] amountsIn, address[] tokensIn, uint256[] amountsOut, address[] tokensOut, uint32 referralCode)';

const ODOS_ROUTER_V3 = "0x0D05a7D3448512B78fa8A9e46c4872C88C4a0D05"

const event_swap_v3 = 'event Swap (address sender, uint256 inputAmount, address inputToken, uint256 amountOut, address outputToken, int256 slippage, uint64 referralCode, uint64 referralFee, address referralFeeRecipient)';
const event_multiswap_v3 = 'event SwapMulti(address sender, uint256[] amountsIn, address[] tokensIn, uint256[] amountsOut, address[] tokensOut, int256[] slippage, uint64 referralCode, uint64 referralFee, address referralFeeRecipient)';

const chainConfig: Record<string, { router: string, start: string }> = {
  [CHAIN.ETHEREUM]: { router: '0xCf5540fFFCdC3d510B18bFcA6d2b9987b0772559', start: '2023-07-14' },
  [CHAIN.ARBITRUM]: { router: '0xa669e7A0d4b3e4Fa48af2dE86BD4CD7126Be4e13', start: '2023-07-14' },
  [CHAIN.OPTIMISM]: { router: '0xCa423977156BB05b13A2BA3b76Bc5419E2fE9680', start: '2023-07-14' },
  [CHAIN.BASE]: { router: '0x19cEeAd7105607Cd444F5ad10dd51356436095a1', start: '2023-07-14' },
  [CHAIN.POLYGON]: { router: '0x4E3288c9ca110bCC82bf38F09A7b425c095d92Bf', start: '2023-07-14' },
  [CHAIN.AVAX]: { router: '0x88de50B233052e4Fb783d4F6db78Cc34fEa3e9FC', start: '2023-07-14' },
  [CHAIN.BSC]: { router: '0x89b8AA89FDd0507a99d334CBe3C808fAFC7d850E', start: '2023-07-14' },
  [CHAIN.FANTOM]: { router: '0xd0c22a5435f4e8e5770c1fafb5374015fc12f7cd', start: '2023-07-14' },
  [CHAIN.ERA]: { router: '0x4bBa932E9792A2b917D47830C93a9BC79320E4f7', start: '2023-07-14' },
  [CHAIN.MODE]: { router: '0x7E15EB462cdc67Cf92Af1f7102465a8F8c784874', start: '2024-03-16' },
  [CHAIN.LINEA]: { router: '0x2d8879046f1559E53eb052E949e9544bCB72f414', start: '2023-07-14' },
  [CHAIN.MANTLE]: { router: '0xD9F4e85489aDCD0bAF0Cd63b4231c6af58c26745', start: '2023-07-14' },
  [CHAIN.SCROLL]: { router: '0xbFe03C9E20a9Fc0b37de01A172F207004935E0b1', start: '2024-06-02' },
  [CHAIN.FRAXTAL]: { router: '0x56c85a254DD12eE8D9C04049a4ab62769Ce98210', start: '2024-11-18' },
  [CHAIN.SONIC]: { router: '0xaC041Df48dF9791B0654f1Dbbf2CC8450C5f2e9D', start: '2024-12-29' },
  [CHAIN.UNICHAIN]: { router: '0x6409722F3a1C4486A3b1FE566cBDd5e9D946A1f3', start: '2025-05-29' },
}

async function fetch({ getLogs, createBalances, chain }: FetchOptions) {
  const routers = [chainConfig[chain].router];
  const blacklistedTokens = getDefaultDexTokensBlacklisted(chain)
  const isBlacklisted = (token: string) => blacklistedTokens.includes(formatAddress(token))

  const dailyVolume = createBalances()
  const dailyFees = createBalances()

  let logs = (await getLogs({ targets: routers, eventAbi: event_swap, }))
    .filter(i => !isBlacklisted(i.outputToken) && !isBlacklisted(i.inputToken))
  let multiswapLogs = (await getLogs({ targets: routers, eventAbi: event_multiswap, }))
    .filter(i => !i.tokensIn.some(isBlacklisted) && !i.tokensOut.some(isBlacklisted))

  // add volume
  logs.forEach(i => dailyVolume.add(i.outputToken, i.amountOut))
  multiswapLogs.forEach(i => dailyVolume.add(i.tokensOut, i.amountsOut))

  // add fees
  logs.forEach(i => dailyFees.add(i.outputToken, Number(i.slippage) > 0 ? i.slippage : 0))
  multiswapLogs.forEach(i => dailyFees.add(i.tokensOut, i.amountsOut.map((a: any) => Number(a) * .01 / 100))) // 0.01% fixed fee

  let logs_v3 = (await getLogs({ targets: [ODOS_ROUTER_V3], eventAbi: event_swap_v3, }))
    .filter(i => !isBlacklisted(i.outputToken) && !isBlacklisted(i.inputToken))
  let multiswapLogs_v3 = (await getLogs({ targets: [ODOS_ROUTER_V3], eventAbi: event_multiswap_v3, }))
    .filter(i => !i.tokensIn.some(isBlacklisted) && !i.tokensOut.some(isBlacklisted))

  // add v3 volume
  logs_v3.forEach(i => dailyVolume.add(i.outputToken, i.amountOut))
  multiswapLogs_v3.forEach(i => dailyVolume.add(i.tokensOut, i.amountsOut))

  // add V3 Odos fees
  function addV3Fees(entry: any) {

    // FE fees will use referral code 1 and keep the funds in the router as revenue
    const isFrontendFee = Number(entry.referralCode) == 1 && entry.referralFeeRecipient == ODOS_ROUTER_V3

    // Single-output case
    if (entry.outputToken) {
      const slippageFee = Number(entry.slippage) > 0 ? Number(entry.slippage) : 0

      const frontendFee = isFrontendFee ? Number(entry.referralFee) * Number(entry.amountOut) / 1e18 : 0

      dailyFees.add(entry.outputToken, slippageFee + frontendFee)
    }

    // Multi-output case
    if (entry.tokensOut && entry.amountsOut) {
      entry.tokensOut.forEach((token: string, idx: number) => {
        const tokenSlippage = Number(entry.slippage[idx])

        const slippageFee = tokenSlippage > 0 ? tokenSlippage : 0

        const frontendFee = isFrontendFee ? Number(entry.referralFee) *  Number(entry.amountsOut[idx]) / 1e18 : 0

        dailyFees.add(token, slippageFee + frontendFee)
      })
    }
  }
  logs_v3.forEach(addV3Fees)
  multiswapLogs_v3.forEach(addV3Fees)
  
  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
    dailyHoldersRevenue: 0,
    dailySupplySideRevenue: 0,
  };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  methodology: {
    Fees: "All fees paid by users for using Odos services.",
    UserFees: "All fees paid by users for using Odos services.",
    Revenue: "Revenue is equal to the fees collected.",
    HoldersRevenue: "No revenue distributed to ODOS holders.",
    SupplySideRevenue: "No revenue distributed to supply side.",
    ProtocolRevenue: "Revenue is equal to the fees collected.",
  },
  fetch,
  deadFrom: '2026-07-30', // Odos shut down on 2026-07-30 (#8647)
  adapter: chainConfig,
};

export default adapter;

/*
Fees adapter for odos.xyz

> what?
swaps (trading) generate fees, taken in the bought token.

> how?
- swaps
  - single-swap
    - Calculate directly from the positive `slippage` param in the Swap event as raw `outputToken` amount.
  - multi-swap
    - delta (increase) of held balances of `tokensOut` in the router.
- referral comissions
  - flat 20% of referral's fee tier. each referral code has its own fee tier.
a delta comparision would cover all of the above as all kinds of fees are held inside the router.
but make sure to only consider txns excluding the `transferRouterFunds` function calls

> which?
- for now, we include only v2
- of that, we include only single swaps

> pls help!
To do:
- add v1 fees,
- add multi-swap fees,
- add fee from referrals

> notes?
- v2 started at 1699121600 (2023-jul-13)

*/
