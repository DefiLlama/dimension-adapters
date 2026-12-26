import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import ADDRESSES from "../helpers/coreAssets.json";

// Valid8 — ERC-8004 trust layer and pre-payment circuit breaker for Base agents.
// Paid routes settle in Base USDC to payTo 0xB303c98412fDE07780D574BFcbB8Be650745D8c7.
// https://quicksilveralgo.com/valid8
// https://valid8tion.xyz
// https://quicksilveralgo.com/valid8/methodology
//
// payTo is a mixed-use wallet. Live scan of USDC Transfer logs into payTo
// (blocks 65,000,000 through 75,608,947, checked 2026-12-26) found 30 incoming
// transfers totaling 219.247167 USDC. Only 8 of those were gasless EIP-3009
// settlements (same tx emits AuthorizationUsed). The rest are swaps, Mint Club
// bond flows, pool flows, and a 195 USDC plain transfer. Counting every USDC
// transfer to payTo would overstate Valid8 fees.
//
// Method follows the merged x402 API precedent fees/miroshark-x402.ts:
// a USDC Transfer to payTo counts only when the same transaction emits
// AuthorizationUsed(authorizer = payer).
//
// Own-wallet test payments are excluded:
// - 0x86fd018b4b4a9e944e80e37479e672e98691e69b secondary wallet, 0.05 USDC,
//   tx 0x819b3e3a7d04447067c46c23e31ed6d8b9bf325db2dbd171ac69b834f83c80d6
// - 0x9dd4f35db441de4ad0a23e4862f273ab80737730 assistant wallet, 0.05 + 0.25 + 0.05 + 0.05,
//   txs 0x839e4b41add4767e60c575ce9e2ec4f3e2440108d4cb930748fa7b9c9b8fa289,
//   0xca1f5788b5543480835fbbda8618c4fb9d54d353ade4cc9a52a17656340b7f50,
//   0x926221f2ff5dbfc5af842ddeb0828d88d01afca8179d75a826dea3bc37b59d32,
//   0xc418e67e836dd2bfc9245a9072dbf60ce01355314c05f992e5ff31b372620b6c
//
// External EIP-3009 settlements observed:
// - 0.05 from 0xeda6e1203f26d0e68a0d57c10317ae03a093d776
//   tx 0x11b97c9192432ade8b31b26450cb73ad23d318c4a9243fd5e77c498df4ebb7d7
// - 0.05 from 0xa1d1c0cf717402ff3651aa4873ccf96410b01978
//   tx 0x4b1a2b115ed48b57891cc13d7b8cd7587ff97e291730f39827a61c6e1d5ed163
// - 0.05 from 0xb9148cd4157ad89691f86b762e9e1a166b788d45
//   tx 0x26f66e793d975a924e0531a05b49e37b7bcfbef462b83192e3a1b63e449a675e
//
// Facilitators charge no on-chain cut in these settlements. All counted fees
// stay with the payTo wallet. No supply-side split.
//

const USDC = ADDRESSES.base.USDC;
const PAY_TO = "0xb303c98412fde07780d574bfcbb8be650745d8c7";

const OWN_WALLETS = new Set([
  PAY_TO,
  "0x86fd018b4b4a9e944e80e37479e672e98691e69b",
  "0x9dd4f35db441de4ad0a23e4862f273ab80737730",
]);

const TRANSFER_EVENT = "event Transfer(address indexed from, address indexed to, uint256 value)";
const AUTHORIZATION_USED_EVENT = "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)";

const LABEL = "x402 API usage fees";

const padAddress = (address: string) => "0x000000000000000000000000" + address.slice(2).toLowerCase();

const topicToAddress = (topic: string) => "0x" + topic.slice(26).toLowerCase();

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances();

  const transfers = await options.getLogs({
    targets: [USDC],
    eventAbi: TRANSFER_EVENT,
    topics: [
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      null,
      padAddress(PAY_TO),
    ],
    entireLog: true,
  });

  const payers = [
    ...new Set(
      transfers
        .map((log: any) => topicToAddress(log.topics[1]))
        .filter((payer: string) => !OWN_WALLETS.has(payer))
    ),
  ];

  const authorizedPayerTxs = new Set<string>();
  for (const payer of payers) {
    const auths = await options.getLogs({
      targets: [USDC],
      eventAbi: AUTHORIZATION_USED_EVENT,
      topics: [
        "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5",
        padAddress(payer),
      ],
      entireLog: true,
    });
    auths.forEach((log: any) => authorizedPayerTxs.add(`${String(log.transactionHash).toLowerCase()}:${payer}`));
  }

  for (const log of transfers) {
    const payer = topicToAddress(log.topics[1]);
    if (OWN_WALLETS.has(payer)) continue;
    if (!authorizedPayerTxs.has(`${String(log.transactionHash).toLowerCase()}:${payer}`)) continue;
    dailyFees.add(USDC, BigInt(log.data).toString(), LABEL);
  }

  return {
    dailyFees,
    dailyRevenue: dailyFees.clone(),
    dailyProtocolRevenue: dailyFees.clone(),
  };
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BASE],
  start: "2026-12-18",
  methodology: {
    Fees: "USDC paid by external callers for Valid8 x402 routes, settled on Base as gasless EIP-3009 transfers to payTo 0xB303c98412fDE07780D574BFcbB8Be650745D8c7. A transfer counts only when the same transaction emits AuthorizationUsed for that payer. Plain USDC transfers to the mixed-use payTo wallet are excluded.",
    Revenue: "All counted x402 API fees accrue to Valid8. Facilitators charge no on-chain cut, and there is no supply-side split.",
    ProtocolRevenue: "All counted x402 API fees accrue to the Valid8 payTo wallet.",
  },
  breakdownMethodology: {
    Fees: {
      [LABEL]: "External EIP-3009 USDC settlements to the Valid8 payTo wallet for paid x402 routes.",
    },
    Revenue: {
      [LABEL]: "External EIP-3009 USDC settlements retained by Valid8.",
    },
    ProtocolRevenue: {
      [LABEL]: "External EIP-3009 USDC settlements retained by the Valid8 payTo wallet.",
    },
  },
};

export default adapter;
