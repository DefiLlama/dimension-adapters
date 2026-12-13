import { ethers } from "ethers";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// ENA ERC-20 token on Ethereum
const ENA = "0x57e114b691db790c35207b2e685d4a43181e6061";
// StakedENA (sENA) ERC-4626 vault on Ethereum
const SENA = "0x8be3460a480c80728a8c4d7a5d5303c85ba7b3b9";
// Ethena distribution Gnosis Safe that funds all seasonal claim contracts and receives unclaimed WithdrawTokens sweeps
const TREASURY_SAFE = "0xdedc15fa923d4e147875c63c0a97f85f178dfe96";

const TRANSFER_ABI = "event Transfer(address indexed from, address indexed to, uint256 value)";
const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");

// Season 1 ENA claim contracts (EIP-1167 clones of 0xb7486b5bd2d14714950b082eafebe9822a1d96ee
// deployed by factory 0x341251e680fb0fd4f47ad4dc1ad61c3be5142d0e, funded by TREASURY_SAFE).
// Note: 0x6a5e25fbaf575876f2905eaa11143cbfa29bd443 is intentionally excluded (38 recipients on
// monthly vesting schedules — investor/partner/team vesting, not user incentives).
const ENA_SEASON_1_CLAIM_CONTRACTS = [
  "0x424ed30cce37d8c60e80ae0c4eb898cf85a88440",
  "0xe062995ddec38745bc145e9cc2ff981f6bd08201",
  "0x43cbe9dfe84e2f7451cf2b5caa28f02040e942f5",
  "0x4736808151268507a40eb6ac92d67345e8301a74",
  "0xae3106bce6d895badcd79eb38417b37ee4887b1b",
  "0xfccdb42342c877d161197759642ffb5c0bcc80c8",
  "0xf2dd80ecfab0515e6a8d561ff72a13c499d119cb", // Season 1 vesting
];

// Sablier Merkle Instant campaign ("Ethena Exchange Rewards Distribution | Ethereal"),
// deployed by SablierFactoryMerkleInstant 0xb2855845067e126207de2155ad1c8ad5c495cb3f.
const ENA_ETHEREAL_CLAIM_CONTRACT = "0x68177f9e40fd4dedd2487209820c8d461fd034b7";

const ALL_ENA_CLAIM_CONTRACTS = [
  ...ENA_SEASON_1_CLAIM_CONTRACTS,
  ENA_ETHEREAL_CLAIM_CONTRACT,
];

// Seasons 2-6 sENA claim contracts (same factory 0x341251e680fb0fd4f47ad4dc1ad61c3be5142d0e,
// funded in sENA by TREASURY_SAFE).
const SENA_SEASON_CLAIM_CONTRACTS = [
  "0xb4bbf1edd67752a2ec01b35bc8053429457e0542", // Season 2 instant
  "0x79056e21502bbd62918d12ccbb5d6653439ba207", // Season 2 vesting
  "0xf2c89f386401e2f11fc940bc8d9f7105a46a4bce", // Season 3 instant
  "0x7768a894e6d0160530c0b386c0a963989239f107", // Season 3 vesting
  "0xc3b7d4ada2af58e6dc7b4fb303a0de47ade894c9", // Season 4 instant
  "0xc29e837de8f89a230e29359dcb6ccb86e470a67c", // Season 4 vesting
  "0xa4d47a2ca5f11175323155e1258bb15932f0534c", // Season 5 instant
  "0x42b6d0829f83d3e064ce4c8a1ec044b22ffa05d7", // Season 5 vesting
  "0x00d851badd3432adeeaf65dedc309c9f078f4c5a", // Season 6
];

const LABEL_SEASON_1 = "Season 1 ENA Claims";
const LABEL_EXCHANGE_REWARDS = "Exchange Rewards Distribution";
const LABEL_SENA_SEASONS = "Seasons 2-6 sENA Claims";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const enaLogs = await options.getLogs({
    target: ENA,
    eventAbi: TRANSFER_ABI,
    topics: [
      TRANSFER_TOPIC,
      ALL_ENA_CLAIM_CONTRACTS.map((addr) => ethers.zeroPadValue(addr, 32)),
    ] as any,
  })
  const sENALogs = await options.getLogs({
    target: SENA,
    eventAbi: TRANSFER_ABI,
    topics: [
      TRANSFER_TOPIC,
      SENA_SEASON_CLAIM_CONTRACTS.map((addr) => ethers.zeroPadValue(addr, 32)),
    ] as any,
  })

  for (const log of enaLogs) {
    const to = String(log.to).toLowerCase();
    if (to === TREASURY_SAFE) continue; // Exclude admin sweeps of unclaimed tokens
    const value = BigInt(log.value);
    if (value <= 0n) continue;

    const from = String(log.from).toLowerCase();
    const label = from === ENA_ETHEREAL_CLAIM_CONTRACT ? LABEL_EXCHANGE_REWARDS : LABEL_SEASON_1;
    dailyTokenIncentives.add(ENA, value, label);
  }

  let totalSenaShares = 0n;
  for (const log of sENALogs) {
    const to = String(log.to).toLowerCase();
    if (to === TREASURY_SAFE) continue; // Exclude admin sweeps of unclaimed tokens
    const value = BigInt(log.value);
    if (value > 0n) {
      totalSenaShares += value;
    }
  }

  // Convert sENA shares to underlying ENA at the window's block so historical
  // seasons (prior to sENA's coins API coverage) are accurately priced in ENA.
  if (totalSenaShares > 0n) {
    const enaAmount = await options.api.call({
      target: SENA,
      abi: "function convertToAssets(uint256 shares) view returns (uint256)",
      params: [totalSenaShares.toString()],
    });
    dailyTokenIncentives.add(ENA, BigInt(enaAmount), LABEL_SENA_SEASONS);
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: "2024-04-02",
  methodology: {
    TokenIncentives:
      "Tracks ENA and sENA (converted to underlying ENA via StakedENA.convertToAssets) claimed by users from Ethena's seasonal incentive and exchange reward distributor contracts on Ethereum, excluding unclaimed token sweeps back to Ethena's treasury multisig.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_SEASON_1]:
        "ENA claimed by users from Ethena Season 1 instant and vesting distributor contracts.",
      [LABEL_EXCHANGE_REWARDS]:
        "ENA claimed by users from Ethena's Sablier Merkle Instant campaign (Ethena Exchange Rewards Distribution | Ethereal).",
      [LABEL_SENA_SEASONS]:
        "sENA claimed by users from Ethena Seasons 2-6 instant and vesting distributor contracts, converted to underlying ENA.",
    },
  },
};

export default adapter;
