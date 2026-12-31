// SynFutures V3 exploit on Base, 2026-12-21 16:46-18:59 UTC (blocks 73405936-73446006): flash-loaned trades between the attackers' own accounts
export const EXPLOIT_TXS = new Set([
  "0xf489ddbfb77b787671ed698a72f978b278bf355f3929c14bbf8cf93e9711055a",
  "0x1a29b79b716a692d4fd9758a6f01dc88395ad95059f4ea2d27f643c6f645f894",
  "0x217b4c62b3bfd74d280f469016ec1cbf0fe8d8216601102cca11ebfa09eb8577",
  "0x0d2bb3e3a24ef1f90fcd94e46cc66de5fdb6b5a31164319b33982a43edabb54b",
  "0x0a134ab64656e31902e98d0efa5cc46d3c137a39433bb3f43826b3c05da6b770",
  "0x7d36b8ef40569b3e159d837a8bb437391ffee7184682a90972c03b93157e1e17",
  "0x675967de104f99a042bdd1d46e3b663178537317bbc4745a5e9b756ab8190a5c",
  "0x4f3d8b13f1adb6dc72b31c6cee7dca90cd7c2de67f427141efdb576ea4c463cf",
  "0x495be708e1358df93c9242988905f892208fd1168ffa26a8381ec8a411d424bb",
  "0x23acba2046e96f9eca49d0ce1b8db4346f316c7b7a2524bf90ae2200220293f1",
]);

export const EXPLOIT_END = Date.UTC(2026, 11, 21, 19) / 1000;

// Open interest (18 decimals) those trades left in each instrument, frozen on-chain since the contracts were paused
export const EXPLOIT_OPEN_INTEREST: Record<string, bigint> = {
  "0xec6c44e704eb1932ec5fe1e4aba58db6fee71460": 67520254945746725966100n, // BTC-USDC
  "0x04d72fb4803b4e02f14971e5bd092375eb330749": 1221834946622182449879415n, // ETH-USDC
};
