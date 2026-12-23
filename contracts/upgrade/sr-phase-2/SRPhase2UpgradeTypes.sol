// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* solhint-disable one-contract-per-file */

pragma solidity 0.8.25;

import {ModuleStateConfig, StakingModule} from "contracts/0.8.25/sr/SRTypes.sol";

// OracleDaemonConfig keys the vote adds (LIP-38)
string constant EXIT_ITERATION_CHUNK = "EXIT_ITERATION_CHUNK";
string constant ACTIVE_REBALANCING_ENABLED = "ACTIVE_REBALANCING_ENABLED";
string constant ACTIVE_REBALANCING_RATE_LIMIT = "ACTIVE_REBALANCING_RATE_LIMIT";
string constant ACTIVE_REBALANCING_OPERATOR_EXCESS_BP = "ACTIVE_REBALANCING_OPERATOR_EXCESS_BP";
string constant ACTIVE_REBALANCING_MODULE_EXCESS_BP = "ACTIVE_REBALANCING_MODULE_EXCESS_BP";
string constant ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS = "ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS";
string constant ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT = "ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT";

/// @notice Every address the SR phase 2 (LIP-38) upgrade touches.
/// @dev `old*` entries are the live contracts the vote replaces; `new*` entries and the bus are deployed by
///      `0600-deploy-sr-phase-2-contracts` before the vote script is built.
struct SRPhase2UpgradeParameters {
    uint256 chainId;
    // governance
    address voting;
    address agent;
    address dualGovernance;
    // locator
    address locator;
    address locatorAdmin;
    address oldLocatorImplementation;
    address newLocatorImplementation;
    // the oracle gets an implementation that publishes to the bus, finalized to v4 with a new consensus version
    address withdrawalsOracle;
    address newWithdrawalsOracleImpl;
    uint256 withdrawalsOracleConsensusVersion;
    uint256 withdrawalsOracleMaxRequestsPerReport;
    // the oracle reports 9 times a day: the vote sets the frame of its HashConsensus
    address withdrawalsOracleHashConsensus;
    uint256 withdrawalsOracleEpochsPerFrame;
    uint256 withdrawalsOracleFastLaneLengthSlots;
    // LIP-39: the replacement checker with the LIP-38 names, its second-opinion provider and the Accounting
    // implementation that calls it; the AccountingOracle gets the consensus version of the new report rules
    address oldOracleReportSanityChecker;
    address newOracleReportSanityChecker;
    address secondOpinionOracle;
    address secondOpinionCommittee;
    address accounting;
    address newAccountingImpl;
    address accountingOracle;
    uint256 accountingOracleConsensusVersion;
    // untouched contracts the vote reads or grants roles on
    address oracleDaemonConfig;
    address circuitBreaker;
    address circuitBreakerCommittee;
    address resealManager;
    // proxies that only get a new implementation
    address stakingRouter;
    address newStakingRouterImpl;
    address withdrawalVault;
    address newWithdrawalVaultImpl;
    address withdrawalQueue;
    address newWithdrawalQueueImpl;
    // triggerable withdrawals
    address oldTriggerableWithdrawalsGateway;
    address newTriggerableWithdrawalsGateway;
    address triggerableWithdrawalsBus;
    // removed from the protocol
    address validatorExitDelayVerifier;
    // optimistic top-ups: the new DSM replaces the old one and the TopUpGateway retires
    address oldDepositSecurityModule;
    address newDepositSecurityModule;
    address topUpDepositor;
    address topUpGateway;
    // exit request hash delivery removed from the WithdrawalsOracle:
    // the role holder and the Easy Track factories using it
    address easyTrack;
    address easyTrackEvmScriptExecutor;
    address curatedSubmitExitRequestHashesFactory;
    address sdvtSubmitExitRequestHashesFactory;
    // limits the vote sets on the new gateway: the bus, then the CSM, CSM 0x02 and CMv2 ejectors
    GatewayConsumerLimits[] gatewayConsumers;
    // the only staking module with partial withdrawals allowed after the vote
    uint256 cmv2StakingModuleId;
    // sanity limit of the new checker, in whole ETH; LIP-38 makes it equal to the bus PWR maxLimit
    uint256 maxBalanceWithdrawalRequestedPerReportInEth;
    // values of the keys the vote adds to the OracleDaemonConfig
    OracleDaemonConfigValues oracleDaemonConfigValues;
    // the only CONFIG_MANAGER_ROLE holder the vote adds: the CMC updates the ACTIVE_REBALANCING_* keys through it
    address activeRebalancingConfigManager;
    // the CM Committee multisig (CMC): the immutable manager of the ActiveRebalancingConfigManager and the operator
    // of the ConsolidationController
    address curatedModuleCommittee;
    // bounds the manager must carry, checked before the vote
    IActiveRebalancingConfigManager.KeyBounds activeRebalancingBounds;
    // intra-module consolidations for CMv2 (LIP-42): the vote makes the controller a publisher on the bus
    // and grants the CMC its operator roles
    address consolidationBus;
    address consolidationController;
    // the CMv2 to CMv2 migrator the controller replaces: the vote revokes its publisher role on the bus
    address consolidationMigratorCMv2;
}

/// @notice Encoded values of the new OracleDaemonConfig keys, one field per key.
/// @dev `OracleDaemonConfig.set` rejects an empty value, so a false or a zero is one zero byte.
struct OracleDaemonConfigValues {
    bytes exitIterationChunk;
    bytes activeRebalancingEnabled;
    bytes activeRebalancingRateLimit;
    bytes activeRebalancingOperatorExcessBp;
    bytes activeRebalancingModuleExcessBp;
    bytes activeRebalancingGracePeriodEpochs;
    bytes activeRebalancingMaxEthInTransit;
}

/// @notice Limits the vote sets for one consumer of the new TriggerableWithdrawalsGateway (LIP-38 "Initial limits").
struct GatewayConsumerLimits {
    address consumer;
    ITriggerableWithdrawalsGateway.LimitConfig pwrLimit; // in gwei
    ITriggerableWithdrawalsGateway.LimitConfig fwrLimit; // in validators
}

/// @dev `WithdrawalVault` sits behind `WithdrawalsManagerProxy`, not an `OssifiableProxy`.
interface IWithdrawalsManagerProxy {
    function proxy_getAdmin() external view returns (address);
    function implementation() external view returns (address);
    function proxy_upgradeTo(address newImplementation, bytes memory setupCalldata) external;
}

/// @dev The live locator before the vote still exposes the verifier this upgrade removes.
interface ILidoLocatorWithVerifier {
    function validatorExitDelayVerifier() external view returns (address);
}

/// @dev The live locator before the vote still exposes the TopUpGateway this upgrade retires.
interface ILidoLocatorWithTopUpGateway {
    function topUpGateway() external view returns (address);
}

/// @dev Read on both DSM versions, except `VERSION` and `getTopUpDepositor`, which only the new DSM is asked for.
interface IDepositSecurityModule {
    function VERSION() external view returns (uint256);

    function STAKING_ROUTER() external view returns (address);

    function DEPOSIT_CONTRACT() external view returns (address);

    function getOwner() external view returns (address);

    function getGuardians() external view returns (address[] memory);

    function getGuardianQuorum() external view returns (uint256);

    function getPauseIntentValidityPeriodBlocks() external view returns (uint256);

    function getMaxOperatorsPerUnvetting() external view returns (uint256);

    function getTopUpDepositor() external view returns (address);

    function isDepositsPaused() external view returns (bool);

    function isMinDepositDistancePassed(uint256 stakingModuleId) external view returns (bool);
}

interface IWithdrawalVault {
    function TRIGGERABLE_WITHDRAWALS_GATEWAY() external view returns (address);
    function CONSOLIDATION_GATEWAY() external view returns (address);
}

interface IWithdrawalQueueERC721 {
    function WSTETH() external view returns (address);
}

interface ITriggerableWithdrawalsGateway {
    struct LimitConfig {
        uint256 maxLimit;
        uint256 limitPerFrame;
        uint256 frameDurationInSec;
    }

    struct LimitInfo {
        uint256 maxLimit;
        uint256 limitPerFrame;
        uint256 frameDurationInSec;
        uint256 prevLimit;
        uint256 currentLimit;
    }

    function LOCATOR() external view returns (address);

    function isPaused() external view returns (bool);

    function setConsumerLimits(address consumer, LimitConfig calldata pwrLimit, LimitConfig calldata fwrLimit) external;

    function getConsumerLimitsFullInfo(
        address consumer
    ) external view returns (LimitInfo memory pwrLimit, LimitInfo memory fwrLimit);
}

interface ITriggerableWithdrawalsBus {
    function LOCATOR() external view returns (address);

    function unprocessedIntentsCount() external view returns (uint256);
}

/// @dev The tiebreaker part of DualGovernance; its `Duration` type is a uint32.
interface IDualGovernanceTiebreaker {
    struct TiebreakerDetails {
        bool isTie;
        address tiebreakerCommittee;
        uint32 tiebreakerActivationTimeout;
        address[] sealableWithdrawalBlockers;
    }

    function addTiebreakerSealableWithdrawalBlocker(address sealableWithdrawalBlocker) external;

    function removeTiebreakerSealableWithdrawalBlocker(address sealableWithdrawalBlocker) external;

    function getTiebreakerDetails() external view returns (TiebreakerDetails memory);
}

/// @dev The live implementation returns the module state config without the partial withdrawals flag, so only
///      the post-upgrade checks may read it.
interface IStakingRouter {
    function getContractVersion() external view returns (uint256);

    function getStakingModuleIds() external view returns (uint256[] memory);

    function getStakingModule(uint256 _stakingModuleId) external view returns (StakingModule memory);

    function getStakingModuleStateConfig(uint256 _stakingModuleId) external view returns (ModuleStateConfig memory);

    function setStakingModulePartialWithdrawalsAllowed(uint256 _stakingModuleId, bool _allowed) external;
}

/// @dev Module ejectors keep their staking module in an immutable.
interface IEjector {
    function MODULE() external view returns (address);
}

interface IWithdrawalsOracle {
    function SECONDS_PER_SLOT() external view returns (uint256);

    function GENESIS_TIME() external view returns (uint256);

    function MAX_REQUESTS_PER_REPORT() external view returns (uint256);

    function LOCATOR() external view returns (address);

    function getContractVersion() external view returns (uint256);

    function getConsensusVersion() external view returns (uint256);

    function getConsensusContract() external view returns (address);

    function finalizeUpgrade_v4(uint256 consensusVersion) external;
}

interface IHashConsensus {
    function getFrameConfig()
        external
        view
        returns (uint256 initialEpoch, uint256 epochsPerFrame, uint256 fastLaneLengthSlots);

    function setFrameConfig(uint256 epochsPerFrame, uint256 fastLaneLengthSlots) external;
}

/// @dev The live 0.8.9 checker the vote replaces. `LimitsList` mirrors the deployed one field by field.
interface ILiveOracleReportSanityChecker {
    struct LimitsList {
        uint256 exitedEthAmountPerDayLimit;
        uint256 appearedEthAmountPerDayLimit;
        uint256 annualBalanceIncreaseBPLimit;
        uint256 simulatedShareRateDeviationBPLimit;
        uint256 maxBalanceExitRequestedPerReportInEth;
        uint256 maxEffectiveBalanceWeightWCType01;
        uint256 maxEffectiveBalanceWeightWCType02;
        uint256 maxItemsPerExtraDataTransaction;
        uint256 maxNodeOperatorsPerExtraDataItem;
        uint256 requestTimestampMargin;
        uint256 maxPositiveTokenRebase;
        uint256 maxCLBalanceDecreaseBP;
        uint256 clBalanceOraclesErrorUpperBPLimit;
        uint256 consolidationEthAmountPerDayLimit;
        uint256 exitedValidatorEthAmountLimit;
        uint256 externalPendingBalanceCapEth;
    }

    function getOracleReportLimits() external view returns (LimitsList memory);

    function lastVaultBalanceAfterTransfer() external view returns (uint256);
}

/// @dev The LIP-39 replacement checker with the LIP-38 names. `LimitsList` mirrors its source field by field.
interface IOracleReportSanityChecker {
    struct LimitsList {
        uint256 exitedEthAmountPerDayLimit;
        uint256 annualCLRebaseIncreaseSoftBPLimit;
        uint256 simulatedShareRateDeviationBPLimit;
        uint256 maxBalanceWithdrawalRequestedPerReportInEth;
        uint256 maxEffectiveBalanceWeightWCType01;
        uint256 maxEffectiveBalanceWeightWCType02;
        uint256 maxItemsPerExtraDataTransaction;
        uint256 maxNodeOperatorsPerExtraDataItem;
        uint256 requestTimestampMargin;
        uint256 annualCLRebaseIncreaseHardBPLimit;
        uint256 clRebaseDecreaseSoftBPLimit;
        uint256 clRebaseDecreaseHardBPLimit;
        uint256 consolidationEthAmountPerDayLimit;
        uint256 exitedValidatorEthAmountLimit;
        uint256 externalPendingBalanceCapEth;
        uint256 dailyCLRebaseDecreaseHardBPLimit;
    }

    function getLidoLocator() external view returns (address);

    function secondOpinionOracle() external view returns (address);

    function getOracleReportLimits() external view returns (LimitsList memory);
}

interface IAccountingOracle {
    function getConsensusContract() external view returns (address);

    function getConsensusVersion() external view returns (uint256);

    function setConsensusVersion(uint256 version) external;
}

interface IOracleDaemonConfig {
    function set(string calldata _key, bytes calldata _value) external;

    function get(string calldata _key) external view returns (bytes memory);
}

/// @dev Mirrors `contracts/0.8.25/ActiveRebalancingConfigManager.sol`.
interface IActiveRebalancingConfigManager {
    struct Bounds {
        uint256 min;
        uint256 max;
    }

    struct KeyBounds {
        Bounds rateLimit;
        Bounds operatorExcessBP;
        Bounds moduleExcessBP;
        Bounds gracePeriodEpochs;
        Bounds maxEthInTransit;
    }

    function MANAGER() external view returns (address);

    function ORACLE_DAEMON_CONFIG() external view returns (address);

    function getBounds() external view returns (KeyBounds memory);
}

/// @dev ConsolidationController getters the pre-upgrade checks read.
interface IConsolidationController {
    function getStakingRouter() external view returns (address);

    function getConsolidationBus() external view returns (address);

    function moduleId() external view returns (uint256);
}

/// @dev Dual Governance TimeConstraints; `Duration` is a uint32 of seconds since 00:00 UTC
interface ITimeConstraints {
    function checkTimeWithinDayTimeAndEmit(uint32 startDayTime, uint32 endDayTime) external;
}

/// @dev Factory changes are gated by the Easy Track admin role, which the Aragon Voting holds, not the Agent.
interface IEasyTrack {
    function isEVMScriptFactory(address maybeEVMScriptFactory) external view returns (bool);

    function removeEVMScriptFactory(address evmScriptFactory) external;
}
