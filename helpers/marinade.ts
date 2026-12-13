// MNDE buyback allocations to BBaQsiRo744NAYaqL3nKRfgeJayoqVicEQsEnLpfsJ6x.
// Keep the existing 2025-09-05 reporting cutoff; it is not the first buyback epoch.
// Pause and restart dates use the UTC start day of the affected fee epoch.
// SAM covers Native and Liquid. Select settles separately.
type MarinadePipeline = 'sam' | 'select'

const MNDE_BUYBACK_SHARES: Record<MarinadePipeline, [string, number][]> = {
  sam: [
    ['2026-07-02', 0.1], // epoch 996, settlement EqmdZnEub9eJQmXCpSDPN5qTEs3oR7xeJPaNoMpnxyeg, paid 10/90
    ['2026-01-05', 0], // epoch 905, settlement Bs3WAiASkEPEj7BrpXpX2CFomgdbyyn3pfQDCTq5xUpw, was the last 50/50
    ['2025-09-05', 0.5],
  ],
  select: [
    // epoch 901, settlement Egu8sio5E9mMYeLbBD4HnmkYTke8avDxCkY29jgq3DRP, was the last to pay the
    // wallet; validator-bonds#300 then set the Select pipeline to 10000 bps to the DAO, where it
    // still is, so this pipeline allocates nothing to BBaQ
    ['2025-12-28', 0],
    ['2025-09-05', 0.5],
  ],
}

/**
 * Buyback share for a pipeline on a UTC `YYYY-MM-DD` reporting date (`options.dateString`).
 * Dates before the first entry return 0.
 */
export const getMndeBuybackShare = (pipeline: MarinadePipeline, dateString: string): number =>
  MNDE_BUYBACK_SHARES[pipeline].find(([start]) => dateString >= start)?.[1] ?? 0

export const MNDE_BUYBACK_METHODOLOGY: Record<MarinadePipeline, string> = {
  sam: 'Revenue the Marinade DAO spends buying MNDE on the open market. The adapter counts 50% from 2025-09-05 through 2026-01-04 under MIP-13, bought into the DAO treasury, none while MIP-17 kept the buybacks paused, and 10% from 2026-07-02 under MIP-22, distributed each quarter to eligible MNDE voters in Marinade Realms.',
  select: 'Revenue the Marinade DAO spends buying MNDE on the open market. The adapter counts 50% from 2025-09-05 through 2025-12-27 under MIP-13, bought into the DAO treasury, and none since, because the Select fee split sends all of it to the DAO.',
}
