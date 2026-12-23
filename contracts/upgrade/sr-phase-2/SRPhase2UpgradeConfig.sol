// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {
    GatewayConsumerLimits,
    IActiveRebalancingConfigManager,
    OracleDaemonConfigValues,
    SRPhase2UpgradeParameters
} from "./SRPhase2UpgradeTypes.sol";

/// @title SRPhase2UpgradeConfig
/// @notice Immutable address book for the SR phase 2 (LIP-38) upgrade, validated once at deployment.
/// @dev The gateway consumer limits are an array, the OracleDaemonConfig values are `bytes` and the rebalancing
///      bounds are a struct; none can be `immutable`, so they live in storage. Nothing changes them after deployment.
contract SRPhase2UpgradeConfig {
    error ZeroAddress(string field);
    error ZeroValue(string field);
    error InvalidChainId(uint256 chainId);
    error NotReplaced(string field, address value);
    error BusLimitsMissing();
    error InvalidGatewayConsumersCount(uint256 count);
    error DuplicateGatewayConsumer(address consumer);
    error DuplicateEasyTrackFactory(address factory);
    error SanityLimitMismatch(uint256 limitInEth, uint256 busPwrMaxLimit);

    /// @notice The bus and three staking module ejectors; the vote script has one explicit item per consumer
    uint256 public constant GATEWAY_CONSUMERS_COUNT = 4;

    uint256 internal constant GWEI_PER_ETH = 1e9;

    uint256 public immutable CHAIN_ID;

    address public immutable VOTING;
    address public immutable AGENT;
    address public immutable DUAL_GOVERNANCE;

    address public immutable LOCATOR;
    address public immutable LOCATOR_ADMIN;
    address public immutable OLD_LOCATOR_IMPLEMENTATION;
    address public immutable NEW_LOCATOR_IMPLEMENTATION;

    address public immutable WITHDRAWALS_ORACLE;
    address public immutable NEW_WITHDRAWALS_ORACLE_IMPL;
    /// @notice The consensus version of the new report format, set by `finalizeUpgrade_v4`
    uint256 public immutable WITHDRAWALS_ORACLE_CONSENSUS_VERSION;
    /// @notice The record cap the new implementation must carry in its immutable
    uint256 public immutable WITHDRAWALS_ORACLE_MAX_REQUESTS_PER_REPORT;
    /// @notice The HashConsensus of the WithdrawalsOracle; the vote sets its frame
    address public immutable WITHDRAWALS_ORACLE_HASH_CONSENSUS;
    /// @notice The WithdrawalsOracle frame after the vote: 25 epochs give 9 reports a day instead of 5 (LIP-38)
    uint256 public immutable WITHDRAWALS_ORACLE_EPOCHS_PER_FRAME;
    /// @notice The fast lane length the vote passes with the new frame
    uint256 public immutable WITHDRAWALS_ORACLE_FAST_LANE_LENGTH_SLOTS;
    address public immutable ORACLE_DAEMON_CONFIG;

    /// @notice LIP-39: the checker the vote replaces; the new locator lists the replacement
    address public immutable OLD_ORACLE_REPORT_SANITY_CHECKER;
    /// @notice The LIP-39 replacement checker with the LIP-38 names, the Agent as admin
    address public immutable NEW_ORACLE_REPORT_SANITY_CHECKER;
    address public immutable SECOND_OPINION_ORACLE;
    /// @notice The only holder of the report hash role on the SecondOpinionOracle: a new committee multisig
    address public immutable SECOND_OPINION_COMMITTEE;
    /// @notice The Accounting proxy gets the implementation that calls the replacement checker
    address public immutable ACCOUNTING;
    address public immutable NEW_ACCOUNTING_IMPL;
    /// @notice The AccountingOracle gets the consensus version of the LIP-39 report rules
    address public immutable ACCOUNTING_ORACLE;
    uint256 public immutable ACCOUNTING_ORACLE_CONSENSUS_VERSION;
    address public immutable CIRCUIT_BREAKER;
    address public immutable CIRCUIT_BREAKER_COMMITTEE;
    address public immutable RESEAL_MANAGER;

    address public immutable STAKING_ROUTER;
    address public immutable NEW_STAKING_ROUTER_IMPL;
    address public immutable WITHDRAWAL_VAULT;
    address public immutable NEW_WITHDRAWAL_VAULT_IMPL;
    address public immutable WITHDRAWAL_QUEUE;
    address public immutable NEW_WITHDRAWAL_QUEUE_IMPL;

    address public immutable OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY;
    address public immutable NEW_TRIGGERABLE_WITHDRAWALS_GATEWAY;
    address public immutable TRIGGERABLE_WITHDRAWALS_BUS;

    address public immutable VALIDATOR_EXIT_DELAY_VERIFIER;

    address public immutable OLD_DEPOSIT_SECURITY_MODULE;
    address public immutable NEW_DEPOSIT_SECURITY_MODULE;
    /// @notice The only address allowed to call `topUpBufferedEther` on the new DSM
    address public immutable TOP_UP_DEPOSITOR;
    /// @notice The retired gateway; the vote unregisters its CircuitBreaker pauser
    address public immutable TOP_UP_GATEWAY;

    address public immutable EASY_TRACK;
    address public immutable EASY_TRACK_EVM_SCRIPT_EXECUTOR;
    address public immutable CURATED_SUBMIT_EXIT_REQUEST_HASHES_FACTORY;
    address public immutable SDVT_SUBMIT_EXIT_REQUEST_HASHES_FACTORY;

    /// @notice The sanity limit of the replacement checker, in whole ETH
    uint256 public immutable MAX_BALANCE_WITHDRAWAL_REQUESTED_PER_REPORT_IN_ETH;

    /// @notice The only staking module with partial withdrawals allowed after the vote
    uint256 public immutable CMV2_STAKING_MODULE_ID;

    /// @notice Gets CONFIG_MANAGER_ROLE on the OracleDaemonConfig; the CMC updates the ACTIVE_REBALANCING_* keys only
    ///         through it (LIP-38)
    address public immutable ACTIVE_REBALANCING_CONFIG_MANAGER;
    /// @notice The CM Committee multisig (CMC): the immutable manager of the ActiveRebalancingConfigManager and the
    ///         operator of the ConsolidationController
    address public immutable CURATED_MODULE_COMMITTEE;

    /// @notice The bus the vote adds the ConsolidationController to as a publisher
    address public immutable CONSOLIDATION_BUS;
    /// @notice Intra-module consolidations for CMv2 (LIP-42); the vote grants its operator roles to the CMC
    address public immutable CONSOLIDATION_CONTROLLER;
    /// @notice The CMv2 to CMv2 ConsolidationMigrator the controller replaces; the CMv1 to CMv2 one stays
    address public immutable CONSOLIDATION_MIGRATOR_CMV2;

    GatewayConsumerLimits[] internal _gatewayConsumers;
    OracleDaemonConfigValues internal _oracleDaemonConfigValues;
    IActiveRebalancingConfigManager.KeyBounds internal _activeRebalancingBounds;

    constructor(SRPhase2UpgradeParameters memory params) {
        if (params.chainId == 0) revert InvalidChainId(params.chainId);
        CHAIN_ID = params.chainId;

        VOTING = _nonZero(params.voting, "voting");
        AGENT = _nonZero(params.agent, "agent");
        DUAL_GOVERNANCE = _nonZero(params.dualGovernance, "dualGovernance");

        LOCATOR = _nonZero(params.locator, "locator");
        LOCATOR_ADMIN = _nonZero(params.locatorAdmin, "locatorAdmin");
        OLD_LOCATOR_IMPLEMENTATION = _nonZero(params.oldLocatorImplementation, "oldLocatorImplementation");
        NEW_LOCATOR_IMPLEMENTATION = _nonZero(params.newLocatorImplementation, "newLocatorImplementation");

        WITHDRAWALS_ORACLE = _nonZero(params.withdrawalsOracle, "withdrawalsOracle");
        NEW_WITHDRAWALS_ORACLE_IMPL =
            _nonZero(params.newWithdrawalsOracleImpl, "newWithdrawalsOracleImpl");
        WITHDRAWALS_ORACLE_CONSENSUS_VERSION =
            _nonZeroUint(params.withdrawalsOracleConsensusVersion, "withdrawalsOracleConsensusVersion");
        WITHDRAWALS_ORACLE_MAX_REQUESTS_PER_REPORT = _nonZeroUint(
            params.withdrawalsOracleMaxRequestsPerReport,
            "withdrawalsOracleMaxRequestsPerReport"
        );
        WITHDRAWALS_ORACLE_HASH_CONSENSUS =
            _nonZero(params.withdrawalsOracleHashConsensus, "withdrawalsOracleHashConsensus");
        WITHDRAWALS_ORACLE_EPOCHS_PER_FRAME =
            _nonZeroUint(params.withdrawalsOracleEpochsPerFrame, "withdrawalsOracleEpochsPerFrame");
        // The HashConsensus accepts a zero fast lane and reverts `setFrameConfig` on one longer than the frame
        WITHDRAWALS_ORACLE_FAST_LANE_LENGTH_SLOTS = params.withdrawalsOracleFastLaneLengthSlots;
        ORACLE_DAEMON_CONFIG = _nonZero(params.oracleDaemonConfig, "oracleDaemonConfig");
        OLD_ORACLE_REPORT_SANITY_CHECKER =
            _nonZero(params.oldOracleReportSanityChecker, "oldOracleReportSanityChecker");
        NEW_ORACLE_REPORT_SANITY_CHECKER =
            _nonZero(params.newOracleReportSanityChecker, "newOracleReportSanityChecker");
        SECOND_OPINION_ORACLE = _nonZero(params.secondOpinionOracle, "secondOpinionOracle");
        SECOND_OPINION_COMMITTEE = _nonZero(params.secondOpinionCommittee, "secondOpinionCommittee");
        ACCOUNTING = _nonZero(params.accounting, "accounting");
        NEW_ACCOUNTING_IMPL = _nonZero(params.newAccountingImpl, "newAccountingImpl");
        ACCOUNTING_ORACLE = _nonZero(params.accountingOracle, "accountingOracle");
        ACCOUNTING_ORACLE_CONSENSUS_VERSION =
            _nonZeroUint(params.accountingOracleConsensusVersion, "accountingOracleConsensusVersion");
        CIRCUIT_BREAKER = _nonZero(params.circuitBreaker, "circuitBreaker");
        CIRCUIT_BREAKER_COMMITTEE = _nonZero(params.circuitBreakerCommittee, "circuitBreakerCommittee");
        RESEAL_MANAGER = _nonZero(params.resealManager, "resealManager");

        STAKING_ROUTER = _nonZero(params.stakingRouter, "stakingRouter");
        NEW_STAKING_ROUTER_IMPL = _nonZero(params.newStakingRouterImpl, "newStakingRouterImpl");
        WITHDRAWAL_VAULT = _nonZero(params.withdrawalVault, "withdrawalVault");
        NEW_WITHDRAWAL_VAULT_IMPL = _nonZero(params.newWithdrawalVaultImpl, "newWithdrawalVaultImpl");
        WITHDRAWAL_QUEUE = _nonZero(params.withdrawalQueue, "withdrawalQueue");
        NEW_WITHDRAWAL_QUEUE_IMPL = _nonZero(params.newWithdrawalQueueImpl, "newWithdrawalQueueImpl");

        OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY =
            _nonZero(params.oldTriggerableWithdrawalsGateway, "oldTriggerableWithdrawalsGateway");
        NEW_TRIGGERABLE_WITHDRAWALS_GATEWAY =
            _nonZero(params.newTriggerableWithdrawalsGateway, "newTriggerableWithdrawalsGateway");
        TRIGGERABLE_WITHDRAWALS_BUS = _nonZero(params.triggerableWithdrawalsBus, "triggerableWithdrawalsBus");

        VALIDATOR_EXIT_DELAY_VERIFIER = _nonZero(params.validatorExitDelayVerifier, "validatorExitDelayVerifier");

        OLD_DEPOSIT_SECURITY_MODULE = _nonZero(params.oldDepositSecurityModule, "oldDepositSecurityModule");
        NEW_DEPOSIT_SECURITY_MODULE = _nonZero(params.newDepositSecurityModule, "newDepositSecurityModule");
        TOP_UP_DEPOSITOR = _nonZero(params.topUpDepositor, "topUpDepositor");
        TOP_UP_GATEWAY = _nonZero(params.topUpGateway, "topUpGateway");

        EASY_TRACK = _nonZero(params.easyTrack, "easyTrack");
        EASY_TRACK_EVM_SCRIPT_EXECUTOR = _nonZero(params.easyTrackEvmScriptExecutor, "easyTrackEvmScriptExecutor");
        CURATED_SUBMIT_EXIT_REQUEST_HASHES_FACTORY =
            _nonZero(params.curatedSubmitExitRequestHashesFactory, "curatedSubmitExitRequestHashesFactory");
        SDVT_SUBMIT_EXIT_REQUEST_HASHES_FACTORY =
            _nonZero(params.sdvtSubmitExitRequestHashesFactory, "sdvtSubmitExitRequestHashesFactory");
        // Removing one factory twice would revert the Aragon vote on enactment
        if (params.curatedSubmitExitRequestHashesFactory == params.sdvtSubmitExitRequestHashesFactory) {
            revert DuplicateEasyTrackFactory(params.curatedSubmitExitRequestHashesFactory);
        }

        _setGatewayConsumers(params.gatewayConsumers, params.triggerableWithdrawalsBus);
        _checkSanityLimit(
            params.maxBalanceWithdrawalRequestedPerReportInEth, params.gatewayConsumers[0].pwrLimit.maxLimit
        );
        MAX_BALANCE_WITHDRAWAL_REQUESTED_PER_REPORT_IN_ETH = params.maxBalanceWithdrawalRequestedPerReportInEth;
        CMV2_STAKING_MODULE_ID = _nonZeroUint(params.cmv2StakingModuleId, "cmv2StakingModuleId");
        _oracleDaemonConfigValues = params.oracleDaemonConfigValues;
        ACTIVE_REBALANCING_CONFIG_MANAGER =
            _nonZero(params.activeRebalancingConfigManager, "activeRebalancingConfigManager");
        CURATED_MODULE_COMMITTEE = _nonZero(params.curatedModuleCommittee, "curatedModuleCommittee");
        _activeRebalancingBounds = params.activeRebalancingBounds;
        CONSOLIDATION_BUS = _nonZero(params.consolidationBus, "consolidationBus");
        CONSOLIDATION_CONTROLLER = _nonZero(params.consolidationController, "consolidationController");
        CONSOLIDATION_MIGRATOR_CMV2 = _nonZero(params.consolidationMigratorCMv2, "consolidationMigratorCMv2");

        // A parameters file that repeats an address on both sides would make the vote a no-op
        // and the template's pre/post checks contradictory, so reject it here.
        _replaced("locatorImplementation", params.oldLocatorImplementation, params.newLocatorImplementation);
        _replaced(
            "triggerableWithdrawalsGateway",
            params.oldTriggerableWithdrawalsGateway,
            params.newTriggerableWithdrawalsGateway
        );
        _replaced("depositSecurityModule", params.oldDepositSecurityModule, params.newDepositSecurityModule);
        _replaced(
            "oracleReportSanityChecker", params.oldOracleReportSanityChecker, params.newOracleReportSanityChecker
        );
    }

    /// @notice Limits the vote sets on the new gateway: the bus, then the CSM, CSM 0x02 and CMv2 ejectors.
    function getGatewayConsumers() external view returns (GatewayConsumerLimits[] memory) {
        return _gatewayConsumers;
    }

    /// @notice Values of the keys the vote adds to the OracleDaemonConfig; the config itself rejects an empty one.
    function getOracleDaemonConfigValues() external view returns (OracleDaemonConfigValues memory) {
        return _oracleDaemonConfigValues;
    }

    /// @notice Bounds the ActiveRebalancingConfigManager must carry; the manager itself rejects min > max.
    function getActiveRebalancingBounds() external view returns (IActiveRebalancingConfigManager.KeyBounds memory) {
        return _activeRebalancingBounds;
    }

    /// @dev The limit values are checked by the gateway itself when the vote sets them.
    function _setGatewayConsumers(GatewayConsumerLimits[] memory consumers, address bus) private {
        if (consumers.length != GATEWAY_CONSUMERS_COUNT) revert InvalidGatewayConsumersCount(consumers.length);
        // The bus is the consumer of the oracle path, and LIP-38 requires its limits
        if (consumers[0].consumer != bus) revert BusLimitsMissing();

        for (uint256 i = 0; i < consumers.length; ++i) {
            address consumer = _nonZero(consumers[i].consumer, "gatewayConsumer");
            for (uint256 j = 0; j < i; ++j) {
                if (consumers[j].consumer == consumer) revert DuplicateGatewayConsumer(consumer);
            }
            _gatewayConsumers.push(consumers[i]);
        }
    }

    /// @dev LIP-38 sizes the bus PWR quota (in gwei) as the most one WithdrawalsOracle report can carry, so it equals
    ///      the sanity limit. The checker keeps the limit in whole ETH in a uint16. Zero would reject every report
    ///      with exit requests.
    function _checkSanityLimit(uint256 limitInEth, uint256 busPwrMaxLimit) private pure {
        if (limitInEth == 0 || limitInEth > type(uint16).max || limitInEth * GWEI_PER_ETH != busPwrMaxLimit) {
            revert SanityLimitMismatch(limitInEth, busPwrMaxLimit);
        }
    }

    function _replaced(string memory field, address oldValue, address newValue) private pure {
        if (oldValue == newValue) revert NotReplaced(field, oldValue);
    }

    function _nonZero(address value, string memory field) private pure returns (address) {
        if (value == address(0)) revert ZeroAddress(field);
        return value;
    }

    function _nonZeroUint(uint256 value, string memory field) private pure returns (uint256) {
        if (value == 0) revert ZeroValue(field);
        return value;
    }
}
