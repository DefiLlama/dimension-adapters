import { SimpleAdapter, FetchOptions } from "../../adapters/types"
import { CHAIN } from "../../helpers/chains"
import { METRIC } from "../../helpers/metrics"
import { getERC4626VaultsYieldByVault } from "../../helpers/erc4626"
import ADDRESSES from "../../helpers/coreAssets.json";

const MPETH = '0x48afbbd342f64ef8a9ab1c143719b63c2ad81710'; // old
const SPETH = '0xd06f6a56c5f599cb375b616df306f32b7f6f4a0e'; // new

// mpETH was exploited at block 22722394 (2025-06-17 06:18 UTC): 9,785 mpETH were minted through
// ERC4626 mint() without any ETH. Its rate keeps moving, so after that point its yield is computed
// on a supply that is ~93% unbacked. The real stake was reissued as spETH on 2025-06-24.
const MPETH_EXPLOIT_TS = 1750141139;

// spETH proxy deployment, there is nothing to read before it:
// https://etherscan.io/tx/0x7d55e4d15b4aa5cc0f88edba95cc269522474be8492cdf00adf2cef4e19a26af
const SPETH_DEPLOY_BLOCK = 22776239;

// Both fees are admin-settable storage of the Staking contract, in bps (rewardsFee is capped at 20%, depositFee at 1%):
// https://github.com/Meta-Pool/metapool-ethereum/blob/main/contracts/Staking.sol
const BPS = 10000;
const abi = {
    rewardsFee: 'uint16:rewardsFee',
    depositFee: 'uint16:depositFee',
    liquidUnstakePool: 'address:liquidUnstakePool',
    deposit: 'event Deposit (address indexed sender, address indexed owner, uint256 assets, uint256 shares)',
}

const fetch = async (options: FetchOptions) => {
    const dailyFees = options.createBalances()
    const dailyUserFees = options.createBalances()
    const dailyRevenue = options.createBalances()
    const dailySupplySideRevenue = options.createBalances()

    const spethDeployed = await options.getToBlock() >= SPETH_DEPLOY_BLOCK
    const vaults: string[] = []
    if (options.endTimestamp <= MPETH_EXPLOIT_TS) vaults.push(MPETH)
    if (spethDeployed) vaults.push(SPETH)

    const yields = await getERC4626VaultsYieldByVault({ options, vaults })
    const rewardsFees = await options.toApi.multiCall({ abi: abi.rewardsFee, calls: vaults })

    yields.forEach(({ asset, yieldAmount }, i) => {
        if (!asset || !yieldAmount) return
        // reportEpochs mints the fee as new shares, so the share price only grows by what is left for holders.
        // No fee is taken when a report lowers the balance.
        const feeRate = Number(rewardsFees[i]) / BPS
        const protocolFee = yieldAmount > 0 ? yieldAmount * feeRate / (1 - feeRate) : 0
        dailyFees.add(asset, yieldAmount + protocolFee, METRIC.STAKING_REWARDS)
        dailyRevenue.add(asset, protocolFee, METRIC.STAKING_REWARDS)
        dailySupplySideRevenue.add(asset, yieldAmount, METRIC.STAKING_REWARDS)
    })

    if (spethDeployed) {
        const depositFee = Number(await options.toApi.call({ target: SPETH, abi: abi.depositFee }))
        if (depositFee > 0) {
            // _deposit charges no fee when the protocol's own unstake pool is the caller
            const liquidUnstakePool = String(await options.toApi.call({ target: SPETH, abi: abi.liquidUnstakePool })).toLowerCase()
            const deposits = await options.getLogs({ target: SPETH, eventAbi: abi.deposit })
            for (const { sender, assets } of deposits) {
                if (String(sender).toLowerCase() === liquidUnstakePool) continue
                const fee = BigInt(assets) * BigInt(depositFee) / BigInt(BPS)
                dailyFees.add(ADDRESSES.ethereum.WETH, fee, METRIC.DEPOSIT_WITHDRAW_FEES)
                dailyUserFees.add(ADDRESSES.ethereum.WETH, fee, METRIC.DEPOSIT_WITHDRAW_FEES)
                dailyRevenue.add(ADDRESSES.ethereum.WETH, fee, METRIC.DEPOSIT_WITHDRAW_FEES)
            }
        }
    }

    return { dailyFees, dailyUserFees, dailyRevenue, dailyProtocolRevenue: dailyRevenue.clone(), dailySupplySideRevenue }
}

const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    adapter: {
        [CHAIN.ETHEREUM]: {
            fetch: fetch,
            start: '2023-07-14',
        },
    },
    methodology: {
        Fees: 'Total ETH staking rewards, plus the deposit fee when one is set.',
        UserFees: 'Deposit fee paid by users, at the rate set in the staking contract (up to 1%, can be 0).',
        Revenue: 'Protocol share of ETH staking rewards and the deposit fee, at the rates set in the staking contract.',
        ProtocolRevenue: 'Protocol share of ETH staking rewards and the deposit fee, at the rates set in the staking contract.',
        SupplySideRevenue: 'ETH staking rewards left to mpETH and spETH holders after the protocol share.',
    },
    breakdownMethodology: {
        Fees: {
            [METRIC.STAKING_REWARDS]: 'ETH staking rewards',
            [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Fee charged on deposits, at the rate set in the staking contract.',
        },
        UserFees: {
            [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Fee charged on deposits, at the rate set in the staking contract.',
        },
        Revenue: {
            [METRIC.STAKING_REWARDS]: 'Protocol share of ETH staking rewards, at the rate set in the staking contract.',
            [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Fee charged on deposits, at the rate set in the staking contract.',
        },
        ProtocolRevenue: {
            [METRIC.STAKING_REWARDS]: 'Protocol share of ETH staking rewards, at the rate set in the staking contract.',
            [METRIC.DEPOSIT_WITHDRAW_FEES]: 'Fee charged on deposits, at the rate set in the staking contract.',
        },
        SupplySideRevenue: {
            [METRIC.STAKING_REWARDS]: 'ETH staking rewards left to mpETH and spETH holders.',
        },
    },
    allowNegativeValue: true, // yields can be negative
}

export default adapter
