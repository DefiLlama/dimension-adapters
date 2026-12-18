// MIP-22: SAM settlements split fees 90% DAO / 10% to the MNDE buyback wallet BBaQsiRo744NAYaqL3nKRfgeJayoqVicEQsEnLpfsJ6x (validator-bonds settlement-config.yaml)
export const SAM_MNDE_BUYBACK_SHARE = 0.1

// SAM MNDE buyback allocations to BBaQsiRo744NAYaqL3nKRfgeJayoqVicEQsEnLpfsJ6x, newest first.
// Pause and restart dates use the UTC start day of the affected fee epoch.
const SAM_MNDE_BUYBACK_SHARES: [string, number][] = [
  ['2026-07-02', 0.1], // epoch 996, MIP-22, settlement EqmdZnEub9eJQmXCpSDPN5qTEs3oR7xeJPaNoMpnxyeg
  ['2026-01-05', 0], // epoch 906, MIP-17 pause; epoch 905 (Bs3WAiASkEPEj7BrpXpX2CFomgdbyyn3pfQDCTq5xUpw) was the last 50/50
  ['2025-09-05', 0.5], // MIP-13
]

export const getSamMndeBuybackShare = (dateString: string): number =>
  SAM_MNDE_BUYBACK_SHARES.find(([start]) => dateString >= start)?.[1] ?? 0

export const SAM_HOLDERS_REVENUE_METHODOLOGY = 'Revenue the Marinade DAO spends buying MNDE on the open market. The adapter counts 50% from 2025-09-05 through 2026-01-04 under MIP-13, none while MIP-17 kept the buybacks paused from 2026-01-05 through 2026-07-01, and 10% from 2026-07-02 under MIP-22, distributed quarterly to eligible MNDE voters in Marinade Realms.'
