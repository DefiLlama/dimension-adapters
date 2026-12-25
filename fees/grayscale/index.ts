import { Dependencies, FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { METRIC } from "../../helpers/metrics";
import pLimit from "p-limit";
import { httpGet } from "../../utils/fetchURL";

const limit = pLimit(5);

const GRAYSCALE_ETP_IDS = [
    "798c92cb-8d1b-4acc-afe8-3bffff68a68a", //BTC
    "84e97fa9-1e3a-4517-9d23-2785739ac061", //GBTC
    "5d118ad2-3579-4def-b4ca-48aa3c1cec82", //GLNK
    "f4cc74ed-fc93-4299-82c9-298b82dc9786", //GDOG
    "03bd9e70-4592-49c2-bd8b-a177e570e7c3", //ETHE
    "073ab6ce-fa46-446e-b4e7-5239f2817954", //ETH
    "96299a8d-7395-4b16-a318-650d2907f0ef", //GSOL
    "66737f7b-eba9-46e1-bd57-80d618c77fca", //GXRP
];

// ETPs without Robinhood etp-details: their Robinhood market cap stands in for AUM
const MARKET_CAP_ETPS_EXPENSE_RATIO: Record<string, number> = {
    "GDLC": 0.59
}

const ROBINHOOD_API_URL = "https://bonfire.robinhood.com/instruments";
const ROBINHOOD_FUNDAMENTALS_URL = "https://api.robinhood.com/fundamentals";
const AUM_SNAPSHOT_MAX_AGE = 2 * 24 * 60 * 60;
const BEACON_DAY_SUMMARY_DELAY = 10 * 60 * 60; // beacon.validator_day_summaries lands ~05:14 UTC the next day
const BEACON_GENESIS = 1606824023; // slot 0; slots are 12 seconds

// ETHE (CIK 1725210) and ETH (CIK 2020455) Statements of Operations, three months ended, $ thousands: Staking Reward Income (net of
// Validator Fees) and Sponsor's Staking Fee; Sponsor's Staking Fee + Validator Fees = 23% (ETHE) / 6% (ETH) of gross staking rewards
const STAKING_AGGREGATE_FEE = { ETHE: 0.23, ETH: 0.06 };
const STAKING_QUARTERS = [
  { from: "2025-10-01", ETHE: { income: 12_167, fee: 2_509 }, ETH: { income: 8_057, fee: 249 } }, // 10-Ks 0001193125-26-071965, 0001193125-26-071961
  { from: "2026-01-01", ETHE: { income: 10_522, fee: 2_170 }, ETH: { income: 8_375, fee: 259 } }, // 10-Qs 0001193125-26-214610, 0001193125-26-214599
  { from: "2026-04-01", ETHE: { income: 8_286, fee: 1_708 }, ETH: { income: 8_521, fee: 264 } }, // 10-Qs 0001725210-26-000016, 0002020455-26-000016
  { from: "2026-07-01", ETHE: { income: 8_660, fee: 1_786 }, ETH: { income: 9_809, fee: 303 } }, // 10-Qs 0001725210-26-000018, 0002020455-26-000018
];

function sponsorStakingFeeShare(day: string): number {
  const quarter = STAKING_QUARTERS.filter(q => q.from <= day).pop();
  if (!quarter) throw new Error(`No Sponsor's Staking Fee filing covers ${day}`);
  const trusts = ["ETHE", "ETH"] as const;
  const gross = trusts.reduce((sum, t) => sum + (quarter[t].income - quarter[t].fee) / (1 - STAKING_AGGREGATE_FEE[t]), 0);
  const fee = trusts.reduce((sum, t) => sum + quarter[t].fee, 0);
  return fee / gross;
}
// ETHE/ETH staking wallets, each the depositor (through batch depositor 0x8ebda19ddee719dab78def3e22c3d37970e35217) and 0x02 withdrawal address
// of its validators: first deposit on 2025-10-06..08, plus later depositors funded by these wallets or moving ETH to or from the trusts'
// settlement counterparties 0x28bbba938befa30269a565edf6443656cbba50e7, 0x0d2b7a85b12904ab5332bae47096759edda01e3c,
// 0x599fb2d792a9d15086f79b691dc3634ae55c0c4c and 0xc2da4559dc9f5b27182fbdf6248cd8323af5060d
// and depositors in the same deposit runs as listed wallets (2025-12-11..2026-09-24) that were funded alongside them or send ETH to listed
// wallets or the trusts' collection wallets 0xf3465725725771b6959b5cb5d0ad8d17abd298b7, 0x1c5e2ba38db80d516d76ba298925781b48cc3d51 and
// 0x081f78799e8923abba466a227ddab152c6e055e4
const STAKING_WALLETS = [
  "0x012cb8a48fd1915cda9f45ee0f94fb423ffd206b", "0x017153f5d91af9e70a3d99ba843618669f7c83b7", "0x02073f743b99afad10d46ae5c4fcca1a0b689354",
  "0x02801146861afdc0d2b86880f2c68a787d3361d0", "0x02a0439c69dc140857905e8e9a08e00c8ddf015e", "0x02ed06c00dee12306ff701acb8b764cbca59ea5d",
  "0x03d0baae8135da90b4fa5f913d760550b05594ed", "0x03f986b98fb922d299ceff13111fb0d18472502a", "0x0423bafe07230c12b97316fac8a98540aa9033e0",
  "0x04a8bc63aea6ddacfd2ebc594ab6420cc66faf2e", "0x054a15f8774c2f344896cb40d173cb22654513b8", "0x066986937a2643e7f8070769020d8b57af50b9fe",
  "0x081252eed2e714fa3966ec101386e7b520c70c36", "0x0872103880fd2d36d5a81c3b0dbba122a8cded73", "0x096bc969d2776dccb436d484cf7be3d778a46c21",
  "0x096de932cc4e406bd907a1a64e1fb0e9f1b5acdf", "0x0995874d50d66f4b6fb39fc65b8edb524801a280", "0x09b1cfee19b51e654c6ec5069c3b253b2022d7ce",
  "0x09f70b309689f4c1883a19e6779fe52cf4940f31", "0x0aac47759b77cc4112ef82ec91132c6b910f6be0", "0x0af70b79ab7ed6dc92931c0f06f6a665bb9a93be",
  "0x0c0779ea1c75930112c6ddfbaf5858b867ed5f5c", "0x0c8542a14d329172d0fd95593a228c22e4ca2fc9", "0x0cd87a1f2da77eb5dd39256c5ba35bc06da39246",
  "0x0f5441f8c2401d3da1ed3695ae009aefd34c627b", "0x0f73bd866e3ddd5f58d79d4a28f27a8dae121723", "0x0fb4c4cfca0311967da81c648ca78a553c762ae6",
  "0x10892f1ff2184066e52fc388efcbfd88a3b24190", "0x1104648ed856c68dd09e35a42230f01e34f6f760", "0x130e2b182abfa6331b14e51d571008d9b3053852",
  "0x13213647bb6a470c72037a25141a8673a2a40934", "0x143006d229ee999e706e698432b1f686314342e0", "0x151e4a5c40275d5d4a3fe8cd6a825c3499e76a44",
  "0x161477f8f3293c28e246c57a4a21185fb565e27c", "0x166eaaddc2b449578469479332618f09301fa2cf", "0x16be4aa789f97e6f6640aa6263ede8b8e0aa4f8d",
  "0x16c33c16abd85d4d8ff257f32dd96c28bfdb594f", "0x16eec2ceb075a448ff2ca556c020502f412a354e", "0x1887b8ece67f4faf4a1e27e91ed90d23ea46a03a",
  "0x19b7e2ffbe2cccdbbfd8b5c387b90e0f949d3c55", "0x19b8f7f93b1cf2e12be651dce7e593592517741e", "0x1a96eefcec619df5034746f714c2dcc224ce7cc5",
  "0x1aa3d69442d01cd0888e917f5096f24ebd2a223c", "0x1aa5467fdad55dc8399e3dd5509ec12fc4bbb8db", "0x1abf7bd745cfc458252b918d40ab12a078e3b86c",
  "0x1cb8a1884e0ab8d789861eb46a96070f1df0f6e8", "0x1d9fea2656bfe2de3d84391e03ebe7aaa9b1dc7a", "0x1e742b0aaa5f7e53dd75caebaa0ae466b6c79d02",
  "0x1eae31de5e95ac2e4b03cc32308231742cd7a5fe", "0x1f3f7189d2eca8e2d5e79d997adcdd1eca16cc06", "0x201c1312f1db2f4b0ddfad551990b7bc5672b99b",
  "0x20829bba48be45961eff32985c5bc77d6d6a31c4", "0x213c16f5d5953febffd2e4d66c0228b6f1078df2", "0x21975475b5c84f6fc409ee14693496f9828cee01",
  "0x23534820c96dad9d0e616398e307aada6688066c", "0x235fd261c1c4c8797656f43d691a864aad089798", "0x2387caae573692414d90332b5ebeabd55f9c99fe",
  "0x24483591736d6e1ae489d728ef2ce581fbc181ea", "0x251b3812fb75d36db2e7088b4299436a6469ad66", "0x25330222995a0791b82e16144b4dec94cf1f4c6f",
  "0x25c501b342d745b7e0908a84e3062654ed8e4a1a", "0x26075f2a1c99f70512cffc73391d49ffe49ccf48", "0x28afd0dbc0399ae3d67c1be1ab3c84fc75636074",
  "0x292236aea4a755b540ff79e45caedd47e20bc602", "0x296b471d25042dea9d6675ae7e90f2cfba4f426e", "0x2975cb1ed663907cb0167e64ea55761506f08cf8",
  "0x2a21ef7dc2cac9ccbd2262ee290d8c28a22a5b07", "0x2a40bc6b01953cdeec9d61fb41c5ad87a1d07311", "0x2a453232f4d8dc68572fbb454d0bcdf9b423d4c6",
  "0x2ba64306d422d8aa2e277156d3c951e557fb4070", "0x2bc99cb4be5d8949b14f0439d3f89d3432967f64", "0x2c0dfbd04047485369d15324867f656b85114767",
  "0x2c1b28ac4899f18212a6fb48b631e1ed1fb5331f", "0x2cff207937381665a7beb4448c26e07a5c602ebd", "0x2d82f61bb561ca126e79179fb0afff04781bc01c",
  "0x2d874686e0371964c0c95cfde65be99ea14d2421", "0x2eba823c192ff7c53b81d011407208f7d360fd09", "0x2ebac465ab18b6fcd96777b4b26bccedba4e6e3e",
  "0x3016dc48ced129813c6b25059edac0dfb8223b11", "0x307bc2b1eb1bb8e219c6d7eb61b3c248e04fe1c9", "0x323cfc769624ddc0cec013b2bfed592a0c1a0768",
  "0x3248bc94d922a71568911a243ca9aed7249d9837", "0x32ffbf5e9057fc2462314b963830681f218af5d5", "0x3339893f011322f99f2944a28cb791334651a2d2",
  "0x33557e39b3a6a45ba19e6c2983b51b5d364eeb23", "0x336d034d5aa28eecc3002b84b82a874679763510", "0x3430c1f825c57594f740d9da5caf1ab6271eb3cf",
  "0x346857a45c21a6e4a857d006185c21000edcb2f4", "0x352804829d237e7d54c8f3ba04562236c0a560f4", "0x3579e14131d151e9248351d8a9d21f315c52ccab",
  "0x36d85f0a3386e7752217036fbbaa3f21b76e94ec", "0x370a18ca7cef3f6efd96896e4a3cd2371d45d725", "0x37144ef19d5d3df781081c51b424ee93774440d9",
  "0x38562ae705405026652d6657a8155c96f94df639", "0x38b6e732af121e5908af802eba650a2757893310", "0x390a91a7a79cb9599bcde2f63d18e4bea82c3f45",
  "0x3a5ceec89b83ff32b0c0abc85769b3af066f3a5b", "0x3a6d8f26086a236d83af4d7f11780f45c9621959", "0x3b422a71b65aaf5798a64305f577d423b5f34962",
  "0x3bb967604b55862ee24e8999376b4f98bd6e61ae", "0x3be01d99a055569c82a8de467f13285e47797055", "0x3ebe6060509978c85899ac09a6fb1b8253b765eb",
  "0x3ecfa9fd9b0e6c807b0fc142f812765ca41d6c74", "0x3fe58001e83651ba6cecc4724fed956322f06af1", "0x4099423be04d4d53e0f07e5799ea28173b15951b",
  "0x40d3b8e92bca22cdab897b91f2600111c04904ff", "0x412ebee8bcb2e74328f9da5b8bea78265b5ac96d", "0x41cb72b58c67664463df05b27f0d1e7b7dec3fc8",
  "0x43b18b94843e11b2cb781de72e8737c1f971a861", "0x452634f0a279baff7da3796c2fd48d0d4adb58ab", "0x46400ba066304435d8880140f7d19e3a01e52093",
  "0x467b4d158bb3639eab31a640079b9a25eca6bb9c", "0x4698a71cafd91600a78f8db820105f27f8fd611e", "0x469a04232c6915bb7c5a07f6083ec9084c93b964",
  "0x47110ea4a40ed9a339947bec709d467e9d14334d", "0x4764767f479c8869aa6520698d319d081b16152a", "0x485e411e06d911f99eb166e0689e109803ccc692",
  "0x490af6da014ca4afce4d946c286543fd0d190be2", "0x495ea60afdd378ab2d9a7dc181354ca96f037d79", "0x49c6de23cd1134595a0339488b3a806a9c522f15",
  "0x4a4c7efaa74f661d099232d41ac326e5d6cef73f", "0x4bcfdba0649b3535bcb26a0e3c8b7c48d9c9c189", "0x4c4f434ca26ac674c70e635abbfcc24753d9c106",
  "0x4c5fac62ba55c87c8b5469c3e73f730a6ca51f54", "0x4cc085d3309506138edb02b6abed23d44125185b", "0x4e5a2bee7af5d987cd3172bcef71fe9b38155acd",
  "0x501f39ba18167c3a5f9fd89766e63a44c80685c8", "0x505fdd9df92c42d6e75c32a4b3ef53b893159beb", "0x51c68da86bc587bf0ecb506c517fc5455371119c",
  "0x51f90ab1a8a0e7ce698902c254f6396b5f7f43a1", "0x522ad22226a1144ea2c80f05ecba46756d69db09", "0x5242329ec33b68d91da7f2049ab919bc0faadd12",
  "0x52654f707a9364f8f2b06838b03c7e0da7334214", "0x52e4bc9496c8580a829dc7cd9fde48141952c705", "0x5524f5b231d215d8c27fef3c835d6dda703ff1f2",
  "0x55f343da486e90c66914b27f49a8b8cf64434e8a", "0x56b2e86e3e980d3289d8d51552028afcdcb4a0b3", "0x56ebc86e0f29b38e35384048aa313f586ed93bb8",
  "0x5702f06ee437282fc1cede8874bb50990574b0c0", "0x572e886a2b0a63078fa470acf8e1350d56b5c33a", "0x59977209954d828225b68d7aed7d8039e4b14fa1",
  "0x59b958c9a0570e0051417379411fb52f508f505e", "0x59bf03561b9443142baee3edd51206e8a3f59c11", "0x5ae67f144f7009b784a50bdf39c28c667a2b501f",
  "0x5cb17c6543c5edafaa1f6c04d491b69c39a9f171", "0x5d209192942f7b74708a0aa02191455007dc3005", "0x5d933fc4294e4252edec1fe9387fcd93515d77fa",
  "0x5dd2e3d18d81b593e87abdae983a8a77b72b5a05", "0x5e378e08bb4719447e8b2883df945894d67cd188", "0x5f46b4985a76a9da0d5ee3a0bc6d4c02657f0e33",
  "0x5fb065c1655a74d6d26dbe5d76f4a7177ff97355", "0x5ffebc0742b1b47f1b676d7014322b1eb5b21933", "0x60587a80e6636230e31aecd3389f79e0031ec884",
  "0x60acd7114c2c03aa37afad8de29548a7a5901930", "0x60c285b66caf4c1f863f352a16ae18b1d51843c9", "0x61c27ef71e1e29b7a5d51e5900c0b512e3325b00",
  "0x61e8fc49eac3187a42e4541aab604a99e3792eb6", "0x62af233f8755422766f3398ffb9fbf98c24fc5eb", "0x62d336b17fecc8633eef5d760ceac2ee4bd15ed2",
  "0x63b1ec79da54698772bebd7703581976159b6d7c", "0x63b459e6d38d94b50854272182b557af42dddfb1", "0x63d230f787f507a918c23cf5e056361f774a49bd",
  "0x64eff38c0bc5d0a1ef21cdfa0c661aa436564488", "0x65e7782c7bee420804b1c65404b77215eed8185c", "0x666b65b56cd448b6f3714129ec260682787b64e5",
  "0x667deb799ae0fc2237f6f1c27c42ee689cfc0815", "0x66df9ecb173fec86bae5fb9da382118d01af2c8c", "0x67814e428ca53ea94923cd008ee0e4159813be09",
  "0x67e2a7804419b1deb4c89f87c06e6de332a7efc4", "0x68fd1e56923e7a0e13fb702cbb81b9ba7b8581d1", "0x692b23c0da1bf7c023baf6ce6d77c8f2a78eba66",
  "0x69360b527ade29f2eb2014de775df44bba3ea52a", "0x6ae1ee4eaa34dc87a81c7a7903584d95b9ee1d43", "0x6af52c8e17f52c2b547618046e27e5e7e00ac7d0",
  "0x6b29a0a075cc226c7feaf5d5a6d87935c894ce73", "0x6b437fc148851289dc3a353fbdd82556b1d1e73b", "0x6c07241492d3deacdc6e77b5b528f9e1436f5239",
  "0x6c83b56edec79fd6adf19467b320bbaa3a12ce09", "0x6d7e419214fbe0f62fe93ac482f434dba529b432", "0x7055bf283e7573a849f25bbf9f8d71ebd4749c97",
  "0x705f02eb882b9deb19e43d4c9b07f172fb220d0a", "0x70d0f7e2faffc70a2d7119972772ce3ae79b5911", "0x70dc668ba6e9aac8487007117d2e06aa385cf095",
  "0x73299826992d742de4829d2eda98059575dbdf74", "0x73fdc6877f5c0e3b97ace3b762841a5d5524a4c1", "0x747a1145bac74ee657eb39394a47a25c17ac3caf",
  "0x74b048a9c784f00e2d477f1aecc6b816de1d6f56", "0x74c854d31df223c9307507097fcc7ee36cafc230", "0x756dd6f79a7b25c01e4365399fc5af8257d94284",
  "0x758847842508d1061e7b399122a57715a1a9f5a0", "0x761a413817de22e6e000249e41b0fda801ac395b", "0x7718cc0837e389de8dc172a7b90424ae8c136127",
  "0x775d70b5d5475446acb693b3e75b417034d0cca9", "0x77c271a246415fb3123167116c42617846369af9", "0x77dbdd57c00f804ddab234e3a61abde9a738962a",
  "0x7916a4deeb4e7dbe79da0111d94b88252712157d", "0x79565abb44a7d36abacc4d9467c2494fcf0c2a23", "0x79b968b156ba12b57ecf8e36541bd3d959680aa8",
  "0x79dad7b26e75b2bbe29dc4ce859b82b16a6bd3a5", "0x7a16898e1b40cdb095f4e080e0645d74ddbcf5b6", "0x7aa85727d283458500b95a10fe769f3ce3ab130f",
  "0x7b42d5c93c3247731a450ee5beef76d6aca8b0d7", "0x7b79c6292ad1fa00d13353d513a7a43d801e1873", "0x7b9196ab67feb3338f2fb1321318d6c940411ccb",
  "0x7b9256e7130b22aef32176f0b2046f1a21b42d67", "0x7bb2f1bc8efdb9c161924b13d77154b8cbee4425", "0x7c2324e1e878893572265e33918dde6734e6c3c4",
  "0x7de57c203b0f8adaa2d4cf019aa6b89cf9a57560", "0x7fbb35c779f7a73edf57c5f050492b47a044385f", "0x803c6d61ab65cd947dd2189dc45bb5d4a56504d2",
  "0x8054d90b64b16536484d6e17fdc6855fd8d9a7c3", "0x80ac2277c7c221b951fe01ca5ba94f8053472714", "0x8146cf21d54bdd36c38dbc4dd254daa22fbe4162",
  "0x8237d44c350e8889c123292b75cd259da6783508", "0x825340e3c2a2886f83d04770a138c58d1f2de1fd", "0x83ef2c04ecf27d1d1d160df1bf1c5fc0aeebe726",
  "0x83fa4b3a65285e6e5b5a4058c2bf874150df6b67", "0x840ea3f625861f60ead3cd63b79edfcf47c01555", "0x8497924d03ab4e1865cc29f3d32b51eb857da2be",
  "0x856bf3cd47fe08ff48199975653105ed847776dc", "0x87485e04d5dfbb2f9ff45261dc7c6041b5291996", "0x877658d7c12059c371f59a4459a56338f85d14f9",
  "0x87ea8b9756e4b54fc7824343feca1d2ea11f4906", "0x892aed36febe96b04e87c4a6578710e3a14bf571", "0x894691eaa8c4cf8aa8b365cd3b2677aa3add8507",
  "0x899f115b209ccde0bb4e33b028aa96f92be70ee2", "0x8a80f358ef762ca27a19582d22657855ce2c1bfa", "0x8ab4a29aff50975c82f1273b53e78272a8396b45",
  "0x8bafc73462fc6bb405680a3cc7792fbde48cc201", "0x8bc5241b9045b4107cba1a4f6a0adcd7f1a6219e", "0x8ec543c27477579370414966764a06eefdc817f5",
  "0x8f45ecf77114ae642a571dbe5ee2a140bdbdb927", "0x91228bae7f6d64651b9a816a797dc3815513ff13", "0x91a18fce5deeed5d35c566a12060ea2800cd0996",
  "0x91c3e2020f6fd67b3e2aea4960d7eae3f8035cf9", "0x923ed1b6f21fe4f77fc21e810796d13e4aaafcf1", "0x9345edef55046b7d7ce8ee9a75243329058d075d",
  "0x9375bbff2c36b4626201830a43b323f1ebd303f6", "0x9399ea8a0289718ef52124b7cbb67798c8797d40", "0x94add1de5b2743016126e05c414e151209259856",
  "0x950e848975b281638b0818aedb388bb91c7e4f23", "0x9572207a8d1e5ec6b9c374d7872fcd24ce4d55c4", "0x96e56309669951ab01ad0833c4ccf1307555af47",
  "0x974cfc0bf1309c8608211350e7cc44c6e74a95f3", "0x9891addfc6e1f42599df118678f06599006fe608", "0x9959bad0f56ce452a99155b75d4a3e96306cab6e",
  "0x9a6c9b1621d776151a6f81a52e110cea10092cbb", "0x9afe201ed17d46c1a51707f9bc58f20877504f4a", "0x9bf65ea938fc9101fd3f7acf16fdf18bc1d672c0",
  "0x9e71e7a205e1fa80b5b546336f99da06f5d19539", "0x9f27027b7c380c4f758796c4448fb853851641ce", "0x9f7054cc34f58a848f03f5f947193aaf60f63f4d",
  "0x9fe35fa9671441082453f4e4dcf95cb3ebd21522", "0xa083cabdee482e4d62c2fba93366cace0b3c99e8", "0xa0ce17dfbff8f851f82fddab70dfccb9dbac322d",
  "0xa0e30562c2ceff27a10f5e23ebb2f47ed8b9bf98", "0xa1ad67db1de75cb71cc2f5b64e86cf19ca437ca9", "0xa2188214a57e1fb1340c643096213c47484499f3",
  "0xa251d61558c2b1d765c25372207eeec1aa9a5777", "0xa27d16ff0a968e1c0635f830d1396a6e7c011103", "0xa37125def5a7fdbb40dc2653fa7e21ef552e60c0",
  "0xa385c4fc4887ef80b53b920009655a5b76aebb1a", "0xa39dd6d4fc2015ffa207d9563e0d86ba38903a9b", "0xa3d7f2c5184b1045de03699939fac09be3105bd9",
  "0xa42e4c1ea08c936501c4a3cfd6987bf2f11e7184", "0xa48883e489d4a221c8aafb7c870872b084a5be9f", "0xa50ea29412fd75e1c3437b6330efa9fb73d59fb1",
  "0xa60f82d3273ee439497cc7441c8d2bf0dfa33fb7", "0xa7a3e22199394c983f314bec338cc0ea6f96ac69", "0xa826ae4dcdd090e4c16f9eb03f7ac6d0d0768d8b",
  "0xa8567f7cb5632e6a1ad20395d4d79879e12b19d1", "0xa93d10266fdbe357b008660f99d9d1820d59e9b7", "0xa96fb7e0a3153e4c654b44acd1d936381c8e7a01",
  "0xa9f77cc752fef04de44943ad63def05db0fef8fc", "0xaa04d034cc1f2060c73e01de6717bcafd2f905fc", "0xaa17b2dd647b3b5971ea9472e282fccd90086e26",
  "0xaae063d5459ac64d991e0579f8e82101b1c985d3", "0xaaf466248d3656022e56966df840ca06d45b28d6", "0xab35d46d2b5d95b9636b0ab52901a406dc7c96f2",
  "0xac552568e3f8677a69f67cd42190e2d4b30f1964", "0xac5ab5887d5c4431deed16c9630b458e41f031ab", "0xad8f935ea23b04f550a9c652a3f056429f2b09f4",
  "0xae5489f2cdaa834ccbd2a8b628a7768bf82607a3", "0xaf060624c5c590bbdf2e1bf8ba45b1052337d829", "0xaf150a1e419e0d41144578e196954dd2368fc31d",
  "0xaf2ac6bdd07e025e1e1a752cc5dad875f4e6ea62", "0xb013186168dc0efa37abc9a1660041247bdc47d0", "0xb076a39bc5095ae08bfd1b9121bce8df8c37f9f4",
  "0xb10edff0ad082ee930750dfe6974f529af02ef16", "0xb1241d13f8d0dd40f55f2bbacc58d3574ba75ce9", "0xb1287848cb6ecab34d543cfad8cc1e0f7d080170",
  "0xb168184fe777c0ca65b74c3dee5cd42ffda8c7bf", "0xb17ab6aba29b2f02e5a6b0d9df81e9f6ca5c4120", "0xb1a26748d611891773ff11c5d5028862273cc7f9",
  "0xb1c42f19623d5066640f6d82e06be6f8964b40dc", "0xb1fb0eda8503eab72bebcbd7079179f8aeef453e", "0xb28b96a553acdd7e3e04e2e06429b10732c1bea0",
  "0xb3336adddb4f7e1cea50edd8982cf8a56155535c", "0xb3825f69a3da3f00da788ae942e2008f09507aca", "0xb3be0ec1b982606564f45ff4380444b336628c0d",
  "0xb3c8d4ba05cea9e39f8e0b18ee60d6b2a5290bd5", "0xb3d70c9f9ddc27b964f04f5ce9a8fbc8863753e2", "0xb47e6df069d96edaa170eb713a20ffa708ca1337",
  "0xb4fbd0e3929a81bcd56b53402b86a5f8312245b1", "0xb7195c9fe6c7876824694ced9decb989f3951689", "0xb761b6bd89506c18a13abc3c6b154b258fae78a8",
  "0xb79a2fcebe39fc3370eae1cae9fb12e8e1f744eb", "0xb7b02aba1ff44ceef7a1152268c798d1275a247a", "0xb804c06dfa1582e762b2a66696d03c008b5f3901",
  "0xb8ae3c8331b43bff69a64d6d3e81135a05c7ca98", "0xb8e6e9245efea84c73fd282392877aad1cf9a070", "0xb90343e51430534ded2669eb934c57dba138ea2f",
  "0xb929e7784277b1e59bea0f4402962b3c28b45e57", "0xbab8cca3a7261edc3a406d652865128c0bb0340c", "0xbac1a495493b0f6b2df89c6dcfbc9ebcd331c9fe",
  "0xbb298856e7fe8cab057a3e77c3991c32f20995dd", "0xbb3377871084f1bae555f3968341b4b7132f45e5", "0xbb6c93585492be9091fdd5c197e2e9d41a39285e",
  "0xbc42933bb0eda69a8834a1397d57924a83ce2235", "0xbd42a525e093502e49b101ef5242a00a553b16dd", "0xbd7d48a1c7c469e0ed01571703ab241a77290847",
  "0xbdb82b0780f2b1e0d3a111d48d31b550bd44da18", "0xbdde45ed97be3da43538eacf9793954cfb4ed6e9", "0xbe91273870e8af4b2e8aa443e20319ac03db1a3b",
  "0xbf04af7708977a2ff2a473a94a66b5a56737b3ec", "0xbf480c4b1148f690eb964afc841f97da486cfb75", "0xbf63a778d6ddfbefa06c77f65194ac743192d63e",
  "0xbfbce4e19f07115f88bbdf397630c25db967fa45", "0xc20f72806f688945927ac80125f3d722550b39ea", "0xc22cfac08c116b8102bfc269195102bd75eff5bd",
  "0xc28e9ae539a6b235ef338f01f54ff1622462b4b7", "0xc39a21c3c2e0b9d3e3f7f036f241714ad1e3bf42", "0xc3f420e5039a03c68cab05796e0c56c6b312aef5",
  "0xc41cf9e8fc1755466e945df1824f315a2d4f004f", "0xc439de1b3d9bc7b1958eea0a2a9fc97771bfb856", "0xc568c3977620ab9a0a58c712349421cf97b2c897",
  "0xc5f42918f08168e96482ae823b66fe9adab11a2d", "0xc659883cd4a7078fa912d3187068401338c83d25", "0xc7bea154c972222bb36a579c2d9ec6e489a10c6c",
  "0xc83ddb01ce2848231c258ff0afbf426244489e38", "0xc840b536e9ba6ad32701ebc97de443a35d489840", "0xc92b0b832d74b2601c0fd194b6d3c7801cefb1ec",
  "0xca73cfcd42b4fba695fb6592616100b71b9dae6f", "0xcb5c18c0964fa5917e55c98ea629811f17f502af", "0xcd01c57e0e274727f740218c424708c4f2d06eb7",
  "0xce22242a1bee661e0e82e4765ed5af169a4bdccf", "0xcfd6a9a32f748fb47547afcb3963dae5730ff83f", "0xcfe1eeb08809f0ba84c052cdd62f9a79b3f61880",
  "0xcfe63431868389fa4cce3a188dd0864e2884a0be", "0xd0fbfd514113ce47581e1bd2e91b8dbabf35b5bc", "0xd15e038bfd35ba11dfa1c0b57b34abaf59d282bb",
  "0xd2587fb2d93f3a3502a99d534628610f032948e5", "0xd29c68c891a5c55b4987b2d2f2bb441c09a122fc", "0xd3a208f74f0bf21407935e6d4221f0c1257f496a",
  "0xd403dc8342ac24db2ed71c71d907578baee4c9d0", "0xd421da77611ee43e08ad4d7304032800a843b922", "0xd43fe3e60b4c7d2ae5655710a3277fca4f98a45a",
  "0xd50c8c70c6a6efe875fd633eed80b718257da68c", "0xd52869c1746905268acaf47834e2e23406098709", "0xd8ef6b2f34c04c71822c760eef92a482b808405e",
  "0xd9662c37041400b37b2b66e7751f21157df80995", "0xdb3ce035d79af0383d08063b6cef8a119ec14792", "0xdb4033ce417a85f70f97ed107de4b61f8cfc7691",
  "0xdc7b1bd1d3a8489be762cba7f117f52d047c0a04", "0xdca72d66828852641f63d0497190ff9d1afdf198", "0xdd89a408eb4a1cc53dc807e0c3874f727a98b697",
  "0xdd8cb1b882bb259c7c83b24dd82a0c33a5a04972", "0xdde8556dd1d518738a5d87ddb3b26df3f97ad1c8", "0xde02e92184ce69be6edecb446a937a94803a99bd",
  "0xde8475345ae697ded831dda91f8b1eb832f781a5", "0xdf9c0ef1bb355aca91f59d6a92ab398c1b973a09", "0xe0838ca96c4607ead4f04a59dffa36afa364dd13",
  "0xe13affb5ad75d1e9e83b7944442328132c2a3521", "0xe1c185769df8923e6fa028c7b5e196f1014885fd", "0xe1e1522d9127dc802bdb93a82fbf09774443975e",
  "0xe2676a164c7a508ae33fbf5c0d327fa402b9bc47", "0xe29855781b4c964e9f6e3ed54fcb557ea040fae1", "0xe54950de0e2d9368dfeec9f86971089ff5584ae4",
  "0xe6747ec84b529567d0c9965bcbeada67ebce559c", "0xe6f93b5ee6e14bb81e98117989ad1793ab52c989", "0xe715dd3d6f8f3a0732124fb9730d3b7f76d73eda",
  "0xe74f5a67439ac21b1f48ecbf8cfe7dfdc29008a5", "0xe9b828cbb7328c0313f2695ef2d093c41652c9b4", "0xe9ebd4b466faa037d727012c7a761532f1e5576c",
  "0xea25a364014444f77fcc9e059ec60995eb11c716", "0xeb1ce536fbb5fe021ff07ad5366a4dee949c1619", "0xebf5ae94d4adf1317229311213acdb63297eed16",
  "0xec33db96ca082c0f9ae93fd08590e6fc90cbb33f", "0xec9ae146a0a14b6d828d76f5348f96836c59c0c2", "0xec9d42a54f2510f9bdddf13a058892204ebc4992",
  "0xed036ef68b2628e8744ef6c544fcd2b4cd1fa182", "0xed964a463b25543010625e4407910b54fd091529", "0xee2d7c4fd92a5c0ee2f6ac5e97eab249528ad8f6",
  "0xeeb9b5799082959698a49b4ed0fd91ae9316b22a", "0xef0d91cebcb45afa3287f5e5e85ee9b61859250c", "0xf0e9bf8727823c61502cc82c72b2b3a32ae86862",
  "0xf165a6ac4d093464b2d1d27d0af1b653c14b70f5", "0xf2db4c038bd1c0cef1dba6f9045a29e1e7c36094", "0xf5bd7f6378cf2e9fbfc392216d175683ced228c6",
  "0xf63818ffb91d68aaa2073223f2d54674137d6ee5", "0xf6db23f669efda01a4b8df936c5e2fa4d527f4ce", "0xf7cbc4857910b34aa2e9aaf2ed30557caf8c6726",
  "0xf9aa45d2f38065d753b1a7d98a411ba09bf0c07e", "0xfa292ccfbcfb5ef6f2aab5f001ad476870c008ba", "0xfb487b826f0b15701a42498fbaa8ecca98e63b8d",
  "0xfb4d180368d4f1c6ec11ce3ee5bf10cd834ea845", "0xfb73145cb8e334e7e2f4e9db1aeecc783135faef", "0xfbb543b2648977c5bca5b8d80705790b124e63c0",
  "0xfc49f76eac812cb8d9b90e10fe92f89a46f48460", "0xfd702fa7b1e82472c5b451289cbac4eb26cb9dfa", "0xffcea095c339a667e4fe5fc3735ffc3f66559319",
  "0x0120a99bf949e0ab8252fa09a860920191f9545b", "0x0c092182cd1172e799f5e0fc361f65ca36b2339c", "0x0cb6ddd2282bd1fe3ed0d1b04c96509dd2826cc5",
  "0x0e795c8a8a852c1e5b31316100e978a6a508475e", "0x182b4c6ec752fd67d50b18882efb99206dd368b3", "0x24943ddc3430b080020b0b41637e69bf37b57058",
  "0x3666d59291ccf799276937bb242a97dbd55d11a7", "0x4dfbe85058fc0beb01102c8ed0ee0d83b94e0652", "0x6e277704d7bbd650ccbc235d53f4057202e8a6c4",
  "0x6f71dfeebd263dbc3f8cc0bf2ea5504f252a39f4", "0x7dbd4d792565b020fb19b1a7023afc8c03c1c852", "0x83add1acc7365ebb8bc81197c77aba59f90a6442",
  "0x9fe711fd33d96514ba01628b1b50ae0b07c825f1", "0xa27a654292c72ed5f882a012d724272a01fa4fa7", "0xa32260764b88b356ce97d3c33c2fcc72494d983f",
  "0xa8f1835b28347f3021c879255d7731dd662a4978", "0xaccb710c6bae1545b1e89e7ae34ea8589f3e8dee", "0xb124c04eff96058ae1acaeb10c8c936eb8351f16",
  "0xbb3f89b824ef972fa3da5f309627d8071cb2b8da", "0xc8b269d17f7b30da6d206cdc2c1e844e824d543e", "0xcab249b0f3ba9a16ba57434b9a092ad5383ea43c",
  "0xcadb4f6c946e494db23d6c430010c1d89043e520", "0xcaea5129e8042857dcab56d1ca30fa3cf9e8cee7", "0xe8735a671da5fe145efc55b8e7c261b1b78f5851",
  "0xe87afbba6d1df3d4ce8f811ce03c53cbe66d8cb0", "0xeb108dcba9a4a6c48a8a3aed73bee9143751e6f1", "0xf6ab2cd72424309ffdc99a3f81e274b6d5553be9",
  "0xf843e4896b880375908d8e36aad53dc406bf1138", "0xfb3b3d97146fc52fa771f11721711e66a6374dde",
  "0x020570bc4bcd1d330bce405013362c70d34dbef5", "0x0d703d1922513e16b0bac29cbba70810a12e8032", "0x10cb13b8c0519e460e402961bf5d9a2cfbe63737",
  "0x14f64cbf984ae608b345878dca3d47c371c2194e", "0x1b20d191ab5c2b509fd935d3868412ef80ed0889", "0x1e99f58969cd914045506b8593121d9e075f03cf",
  "0x27f5584b06a209696331eb0158f23c78b52d09d1", "0x2da0f250c2ddd70e5f762c16f2c0c30eaafb0dec", "0x394af75a22fe446b189b12eeeca2ca61d52a0fd2",
  "0x3ed6dd6fe40ce5fcc276b7f806fa938a67c03c13", "0x3f532630af5d7467c827566bab261a7eb5579807", "0x4441fd03c6097f1853821aa20086f3c640ffe98d",
  "0x46e23e8129a95d62e834d185083f0009a3b6c0b7", "0x58e3c6f3265d3c48219e3050ac0b52e9315822a4", "0x5e9bddf73b822d0144531e9501c8e712ff4d7f23",
  "0x6cccb7fb1ec645c18981f72612aaa6433532478d", "0x6f1c1c9f7301223785132bb30ff9b6748eb93760", "0x8d31c03da5868ab41af30fe6d9ec0a1b92cfd366",
  "0x8d8474c17aa1741ad0011ad6f1dd90caa6fec6da", "0x92b96b5be23952089addff5cde8ad062994dd5b0", "0x95f1acd2a900c4fa326863d750d5e424e3de8d74",
  "0x9836da8a3bfe3e62fc9f5487b7dda152c641036e", "0x9905c8db3e8e9d266ca4f853e6d80fa9ccf09f33", "0xb6e40724beffb41e6019799fbfa5ab079c9713e5",
  "0xc4dce55d9671b44589e32e33ef5bc4d08e1f282c", "0xcd06a6ec1693dd0d000abeb83031681459e75834", "0xe58c1f910f7bbfdd22e0f86c633c368ae695dec0",
  "0xf0d87333b7dcb4c64fea2a02ab3f7f3fcbdf284e",
];

const STAKING_REWARDS_TO_HOLDERS = "Staking Rewards To Trust Shareholders And Validators";
const STAKING_FEES_TO_GRAYSCALE = "Sponsor's Staking Fee To Grayscale";

async function fetch(options: FetchOptions): Promise<FetchResult> {
    if (Date.now() / 1e3 - options.endTimestamp > AUM_SNAPSHOT_MAX_AGE)
        throw new Error(`Robinhood AUM is a live snapshot, ${options.dateString} can't be refilled`);
    const durationWrtYear = (options.toTimestamp - options.fromTimestamp) / (365 * 24 * 60 * 60);

    const etpsInfo = await Promise.all(GRAYSCALE_ETP_IDS.map(etp => limit(() => httpGet(`${ROBINHOOD_API_URL}/${etp}/etp-details`))));

    const marketCapEtpsInfo = await Promise.all(Object.entries(MARKET_CAP_ETPS_EXPENSE_RATIO).map(([symbol, expenseRatio]) => limit(async () => {
        const { market_cap } = await httpGet(`${ROBINHOOD_FUNDAMENTALS_URL}/${symbol}/`);
        if (!Number(market_cap)) throw new Error(`No Robinhood market cap for ${symbol}`);
        return { aum: market_cap, gross_expense_ratio: expenseRatio };
    })));
    etpsInfo.push(...marketCapEtpsInfo);

    const feeAmount = etpsInfo.reduce((acc, curr) => acc + +curr.aum * +curr.gross_expense_ratio * durationWrtYear / 100, 0);
    const dailyFees = options.createBalances();
    dailyFees.addUSDValue(feeAmount, METRIC.MANAGEMENT_FEES);

    return {
        dailyFees,
        dailyRevenue: dailyFees,
        dailyProtocolRevenue: dailyFees,
    };
}

async function fetchEthStaking(options: FetchOptions): Promise<FetchResult> {
    const day = options.dateString;
    if (Date.now() / 1e3 < options.endTimestamp + BEACON_DAY_SUMMARY_DELAY)
        throw new Error(`beacon.validator_day_summaries for ${day} lands ~05:14 UTC the next day, waiting before querying Dune`);
    const rows = await queryDuneSql(options, `
      WITH trust_validators AS (
        SELECT index FROM beacon.validators
        WHERE bytearray_substring(withdrawal_credentials, 13, 20) IN (${STAKING_WALLETS.join(", ")})
      )
      SELECT COUNT(*) AS validators, SUM(reward_change) / 1e9 AS eth,
        (SELECT MAX(slot) FROM beacon.blocks WHERE date = DATE '${day}') AS last_slot
      FROM beacon.validator_day_summaries
      WHERE block_date = DATE '${day}'
        AND validator_index IN (SELECT index FROM trust_validators)
        AND consolidation_count = 0 -- Dune books a consolidated balance above the 2,048 ETH cap as reward_change
        AND NOT (capital_change > 0 AND capital_change = start_balance) -- Dune books a first deposit in both start_balance and capital_change, giving a reward_change of minus the deposit
    `);
    const row = rows[0];
    if (!row || !Number(row.validators) || row.eth === null) throw new Error(`No beacon chain data for Grayscale's ETH validators on ${day}`);
    const dayLastSlot = Math.floor((options.endTimestamp - 1 - BEACON_GENESIS) / 12);
    if (!(Number(row.last_slot) >= dayLastSlot - 32)) throw new Error(`Beacon blocks not fully loaded for ${day}`);

    const rewards = Number(row.eth) * 1e18;
    const dailyFees = options.createBalances();
    const dailyRevenue = options.createBalances();
    const dailySupplySideRevenue = options.createBalances();
    dailyFees.addGasToken(rewards, METRIC.STAKING_REWARDS);
    const sponsorShare = sponsorStakingFeeShare(day);
    dailyRevenue.addGasToken(rewards * sponsorShare, STAKING_FEES_TO_GRAYSCALE);
    dailySupplySideRevenue.addGasToken(rewards * (1 - sponsorShare), STAKING_REWARDS_TO_HOLDERS);

    return {
        dailyFees,
        dailyRevenue,
        dailyProtocolRevenue: dailyRevenue.clone(),
        dailySupplySideRevenue,
    };
}

const methodology = {
    Fees: "Management fees paid by ETP holders, plus the consensus-layer staking rewards of the validators of the Grayscale Ethereum Staking ETF and Ethereum Staking Mini ETF.",
    Revenue: "All management fees, plus the Sponsor's Staking Fee the two Ethereum trusts pay Grayscale out of their staking rewards.",
    ProtocolRevenue: "All management fees, plus the Sponsor's Staking Fee the two Ethereum trusts pay Grayscale out of their staking rewards; all of it goes to Grayscale.",
    SupplySideRevenue: "The staking rewards of the two Ethereum trusts other than the Sponsor's Staking Fee: the Validator Fees paid to the trusts' staking providers and the rewards kept by the trusts for their shareholders.",
};

const breakdownMethodology = {
    Fees: {
        [METRIC.MANAGEMENT_FEES]: "Management fees paid by ETP holders",
        [METRIC.STAKING_REWARDS]: "Consensus-layer rewards of every validator withdrawing to the Grayscale Ethereum Staking ETF's and Ethereum Staking Mini ETF's staking wallets, from their daily beacon-chain balances.",
    },
    Revenue: {
        [METRIC.MANAGEMENT_FEES]: "All management fees are revenue",
        [STAKING_FEES_TO_GRAYSCALE]: "Sponsor's Staking Fee paid to Grayscale out of the trusts' staking rewards (20% of ETHE's and 3% of ETH's gross rewards), applied as its share of the two trusts' combined gross rewards in each quarter's 10-K or 10-Q; days after the latest filing use that quarter's share.",
    },
    ProtocolRevenue: {
        [METRIC.MANAGEMENT_FEES]: "All revenue goes to Grayscale",
        [STAKING_FEES_TO_GRAYSCALE]: "Sponsor's Staking Fee paid to Grayscale out of the trusts' staking rewards (20% of ETHE's and 3% of ETH's gross rewards), applied as its share of the two trusts' combined gross rewards in each quarter's 10-K or 10-Q; days after the latest filing use that quarter's share.",
    },
    SupplySideRevenue: {
        [STAKING_REWARDS_TO_HOLDERS]: "The rest of the trusts' staking rewards: Validator Fees paid to the staking providers and the rewards kept by the trusts for their shareholders.",
    },
};

const adapter: SimpleAdapter = {
    version: 1,
    adapter: {
        [CHAIN.OFF_CHAIN]: { fetch, start: "2025-12-13" }, // Robinhood AUM is a live snapshot, so history starts at the first stored day
        [CHAIN.ETHEREUM]: { fetch: fetchEthStaking, start: "2025-10-09" },
    },
    dependencies: [Dependencies.DUNE],
    methodology,
    breakdownMethodology,
};

export default adapter;
