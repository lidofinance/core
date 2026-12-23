// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {IAccessControlEnumerable} from "@openzeppelin/contracts-v5.2/access/extensions/IAccessControlEnumerable.sol";

import {ICircuitBreaker} from "contracts/common/interfaces/ICircuitBreaker.sol";
import {ILidoLocator} from "contracts/common/interfaces/ILidoLocator.sol";
import {IOssifiableProxy} from "contracts/common/interfaces/IOssifiableProxy.sol";

import {SRPhase2UpgradeChecksBase} from "./SRPhase2UpgradeChecksBase.sol";
import {SRPhase2UpgradeConfig} from "./SRPhase2UpgradeConfig.sol";
import {
    ACTIVE_REBALANCING_ENABLED,
    ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS,
    ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT,
    ACTIVE_REBALANCING_MODULE_EXCESS_BP,
    ACTIVE_REBALANCING_OPERATOR_EXCESS_BP,
    ACTIVE_REBALANCING_RATE_LIMIT,
    EXIT_ITERATION_CHUNK,
    GatewayConsumerLimits,
    IAccountingOracle,
    IHashConsensus,
    ILiveOracleReportSanityChecker,
    IOracleDaemonConfig,
    IOracleReportSanityChecker,
    IStakingRouter,
    ITriggerableWithdrawalsGateway,
    IWithdrawalsManagerProxy,
    IWithdrawalsOracle,
    OracleDaemonConfigValues
} from "./SRPhase2UpgradeTypes.sol";

/// @title SRPhase2PostUpgradeChecks
/// @notice State the SR phase 2 (LIP-38) upgrade must leave after its last action.
contract SRPhase2PostUpgradeChecks is SRPhase2UpgradeChecksBase {
    error InvalidConsumerLimits(address consumer);
    error InvalidPartialWithdrawalsAllowed(uint256 moduleId);
    error InvalidOracleDaemonConfigValue(string key);

    function validate(SRPhase2UpgradeConfig config) external view {
        address agent = config.AGENT();
        address locatorAddr = config.LOCATOR();
        address oldGateway = config.OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY();
        address newGateway = config.NEW_TRIGGERABLE_WITHDRAWALS_GATEWAY();
        address bus = config.TRIGGERABLE_WITHDRAWALS_BUS();
        address circuitBreaker = config.CIRCUIT_BREAKER();
        address resealManager = config.RESEAL_MANAGER();
        address withdrawalsOracle = config.WITHDRAWALS_ORACLE();

        // --- Locator ---
        IOssifiableProxy locatorProxy = IOssifiableProxy(locatorAddr);
        _assertAddress(
            "locator-implementation", locatorProxy.proxy__getImplementation(), config.NEW_LOCATOR_IMPLEMENTATION()
        );

        // The pre-upgrade checks tie the new implementation to the live locator and to the new gateway, bus and DSM;
        // its members are immutables, so the pinned implementation is enough here.
        ILidoLocator locator = ILidoLocator(locatorAddr);

        // --- Proxies that got a new implementation ---
        address stakingRouterAddr = config.STAKING_ROUTER();
        _assertAddress(
            "staking-router-implementation",
            IOssifiableProxy(stakingRouterAddr).proxy__getImplementation(),
            config.NEW_STAKING_ROUTER_IMPL()
        );
        _assertUint(
            "staking-router-version",
            IStakingRouter(stakingRouterAddr).getContractVersion(),
            STAKING_ROUTER_CONTRACT_VERSION
        );
        _assertAddress(
            "withdrawal-vault-implementation",
            IWithdrawalsManagerProxy(config.WITHDRAWAL_VAULT()).implementation(),
            config.NEW_WITHDRAWAL_VAULT_IMPL()
        );
        _assertAddress(
            "withdrawal-queue-implementation",
            IOssifiableProxy(config.WITHDRAWAL_QUEUE()).proxy__getImplementation(),
            config.NEW_WITHDRAWAL_QUEUE_IMPL()
        );
        _assertAddress(
            "wo-implementation",
            IOssifiableProxy(withdrawalsOracle).proxy__getImplementation(),
            config.NEW_WITHDRAWALS_ORACLE_IMPL()
        );
        _assertUint(
            "wo-version",
            IWithdrawalsOracle(withdrawalsOracle).getContractVersion(),
            WITHDRAWALS_ORACLE_CONTRACT_VERSION
        );
        _assertUint(
            "wo-consensus-version",
            IWithdrawalsOracle(withdrawalsOracle).getConsensusVersion(),
            config.WITHDRAWALS_ORACLE_CONSENSUS_VERSION()
        );

        // --- StakingRouter: partial withdrawals are allowed for CMv2 and for no other module ---
        uint256 cmv2ModuleId = config.CMV2_STAKING_MODULE_ID();
        uint256[] memory moduleIds = IStakingRouter(stakingRouterAddr).getStakingModuleIds();
        for (uint256 i = 0; i < moduleIds.length; ++i) {
            bool allowed =
                IStakingRouter(stakingRouterAddr).getStakingModuleStateConfig(moduleIds[i]).partialWithdrawalsAllowed;
            if (allowed != (moduleIds[i] == cmv2ModuleId)) revert InvalidPartialWithdrawalsAllowed(moduleIds[i]);
        }

        // --- StakingRouter roles removed with the exit hooks ---
        // The vote revokes them from the old gateway and the verifier of the config; a wrong address or a second
        // holder leaves a member here.
        IAccessControlEnumerable stakingRouter = IAccessControlEnumerable(stakingRouterAddr);
        _assertUint(
            "sr-exit-role-members",
            stakingRouter.getRoleMemberCount(REPORT_VALIDATOR_EXIT_TRIGGERED_ROLE) +
                stakingRouter.getRoleMemberCount(REPORT_VALIDATOR_EXITING_STATUS_ROLE),
            0
        );

        // --- Deposit security module: the new DSM holds the unvetting role and the TopUpGateway is retired ---
        // The pre-upgrade checks verify its owner and top-up depositor; no vote item calls it.
        _assertSingleRoleHolder(
            "sr-unvetting-role", stakingRouter, STAKING_MODULE_UNVETTING_ROLE, config.NEW_DEPOSIT_SECURITY_MODULE()
        );
        _assertAddress(
            "top-up-gateway-pauser-cleared",
            ICircuitBreaker(circuitBreaker).getPauser(config.TOP_UP_GATEWAY()),
            address(0)
        );

        // --- WithdrawalsOracle: the roles of the removed exit request hash delivery and VEBO limits are gone ---
        // The vote revokes the hash role from its live holder; LIP-38 L386 removes the limit role, which has no
        // holder: a Gloas vote grants it to the Agent only within that vote. No pre-check: a wrong or second holder
        // leaves a member here. The Easy Track factories need no check: removing an unknown factory reverts, and
        // the Aragon Voting removes them in the transaction that submits this proposal.
        IAccessControlEnumerable woAcl = IAccessControlEnumerable(withdrawalsOracle);
        _assertUint(
            "wo-removed-role-members",
            woAcl.getRoleMemberCount(SUBMIT_REPORT_HASH_ROLE) + woAcl.getRoleMemberCount(EXIT_REQUEST_LIMIT_MANAGER_ROLE),
            0
        );

        // --- LIP-39: the replacement OracleReportSanityChecker, its Accounting and AccountingOracle ---
        _assertSanityCheckerReplacement(config, locator, agent);

        // --- WithdrawalsOracle HashConsensus: the frame of 9 reports a day ---
        // No pre-check of the role: the setter role keeps any other live holder; only the Agent loses it.
        {
            IHashConsensus withdrawalsOracleConsensus = IHashConsensus(config.WITHDRAWALS_ORACLE_HASH_CONSENSUS());
            _assertAddress(
                "wo-hash-consensus",
                IWithdrawalsOracle(withdrawalsOracle).getConsensusContract(),
                address(withdrawalsOracleConsensus)
            );
            (uint256 initialEpoch, uint256 epochsPerFrame, uint256 fastLaneLengthSlots) =
                withdrawalsOracleConsensus.getFrameConfig();
            _assertUint("wo-epochs-per-frame", epochsPerFrame, config.WITHDRAWALS_ORACLE_EPOCHS_PER_FRAME());
            _assertUint("wo-fast-lane-slots", fastLaneLengthSlots, config.WITHDRAWALS_ORACLE_FAST_LANE_LENGTH_SLOTS());
            // LIP-38: every AccountingOracle reference slot is a WO one. `setFrameConfig` starts the new grid at the
            // start of the current WO frame, so this holds only if the vote runs in the WO frame that starts with an
            // AO frame; at any other time the execution reverts here and a later one in that frame passes.
            (uint256 aoInitialEpoch, uint256 aoEpochsPerFrame, ) =
                IHashConsensus(IAccountingOracle(config.ACCOUNTING_ORACLE()).getConsensusContract()).getFrameConfig();
            _assertUint("wo-frames-in-ao-frame-rest", aoEpochsPerFrame % epochsPerFrame, 0);
            _assertUint(
                "wo-ao-initial-epoch-offset",
                (initialEpoch > aoInitialEpoch ? initialEpoch - aoInitialEpoch : aoInitialEpoch - initialEpoch) %
                    epochsPerFrame,
                0
            );
            if (IAccessControlEnumerable(address(withdrawalsOracleConsensus)).hasRole(MANAGE_FRAME_CONFIG_ROLE, agent)) {
                revert InvalidFlag("wo-frame-config-agent", agent);
            }
        }

        // --- OracleDaemonConfig: the new keys hold the configured values ---
        // No pre-check of the keys: setting a present key reverts. The role keeps any other live holder.
        IOracleDaemonConfig daemonConfig = IOracleDaemonConfig(config.ORACLE_DAEMON_CONFIG());
        OracleDaemonConfigValues memory daemonConfigValues = config.getOracleDaemonConfigValues();
        _assertDaemonConfigValue(daemonConfig, EXIT_ITERATION_CHUNK, daemonConfigValues.exitIterationChunk);
        _assertDaemonConfigValue(daemonConfig, ACTIVE_REBALANCING_ENABLED, daemonConfigValues.activeRebalancingEnabled);
        _assertDaemonConfigValue(daemonConfig, ACTIVE_REBALANCING_RATE_LIMIT, daemonConfigValues.activeRebalancingRateLimit);
        _assertDaemonConfigValue(
            daemonConfig, ACTIVE_REBALANCING_OPERATOR_EXCESS_BP, daemonConfigValues.activeRebalancingOperatorExcessBp
        );
        _assertDaemonConfigValue(
            daemonConfig, ACTIVE_REBALANCING_MODULE_EXCESS_BP, daemonConfigValues.activeRebalancingModuleExcessBp
        );
        _assertDaemonConfigValue(
            daemonConfig, ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS, daemonConfigValues.activeRebalancingGracePeriodEpochs
        );
        _assertDaemonConfigValue(
            daemonConfig, ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT, daemonConfigValues.activeRebalancingMaxEthInTransit
        );
        // The CMC updates the keys only through the manager (LIP-38), so neither the CMC, the Agent nor the
        // EVMScriptExecutor holds the role.
        IAccessControlEnumerable daemonConfigAcl = IAccessControlEnumerable(address(daemonConfig));
        address rebalancingManager = config.ACTIVE_REBALANCING_CONFIG_MANAGER();
        if (daemonConfigAcl.hasRole(CONFIG_MANAGER_ROLE, agent)) revert InvalidFlag("daemon-config-agent", agent);
        if (!daemonConfigAcl.hasRole(CONFIG_MANAGER_ROLE, rebalancingManager)) {
            revert InvalidFlag("daemon-config-ar-manager", rebalancingManager);
        }
        address evmScriptExecutor = config.EASY_TRACK_EVM_SCRIPT_EXECUTOR();
        if (daemonConfigAcl.hasRole(CONFIG_MANAGER_ROLE, evmScriptExecutor)) {
            revert InvalidFlag("daemon-config-executor", evmScriptExecutor);
        }
        address curatedModuleCommittee = config.CURATED_MODULE_COMMITTEE();
        if (daemonConfigAcl.hasRole(CONFIG_MANAGER_ROLE, curatedModuleCommittee)) {
            revert InvalidFlag("daemon-config-cmc", curatedModuleCommittee);
        }

        // --- New gateway ---
        IAccessControlEnumerable gatewayAcl = IAccessControlEnumerable(newGateway);
        _assertSingleRoleHolder("new-gateway-admin", gatewayAcl, DEFAULT_ADMIN_ROLE, agent);
        _assertTwoRoleHolders("new-gateway-pause", gatewayAcl, PAUSE_ROLE, circuitBreaker, resealManager);
        _assertSingleRoleHolder("new-gateway-resume", gatewayAcl, RESUME_ROLE, resealManager);
        _assertSingleRoleHolder("new-gateway-limit-manager", gatewayAcl, TW_EXIT_LIMIT_MANAGER_ROLE, agent);
        _assertAddress(
            "new-gateway-pauser",
            ICircuitBreaker(circuitBreaker).getPauser(newGateway),
            config.CIRCUIT_BREAKER_COMMITTEE()
        );
        _assertAddress("old-gateway-pauser-cleared", ICircuitBreaker(circuitBreaker).getPauser(oldGateway), address(0));

        // Every consumer got exactly the configured limits, and its quota is still full
        GatewayConsumerLimits[] memory consumers = config.getGatewayConsumers();
        for (uint256 i = 0; i < consumers.length; ++i) {
            (
                ITriggerableWithdrawalsGateway.LimitInfo memory pwrLimit,
                ITriggerableWithdrawalsGateway.LimitInfo memory fwrLimit
            ) = ITriggerableWithdrawalsGateway(newGateway).getConsumerLimitsFullInfo(consumers[i].consumer);
            if (!_isFullLimit(pwrLimit, consumers[i].pwrLimit) || !_isFullLimit(fwrLimit, consumers[i].fwrLimit)) {
                revert InvalidConsumerLimits(consumers[i].consumer);
            }
        }

        // --- Dual Governance: the new gateway replaced the old one as a tiebreaker sealable withdrawal blocker ---
        _assertTiebreakerBlocker("tiebreaker-old-gateway", config.DUAL_GOVERNANCE(), oldGateway, false);
        _assertTiebreakerBlocker("tiebreaker-new-gateway", config.DUAL_GOVERNANCE(), newGateway, true);

        _assertConsolidationController(config);

        // --- Bus ---
        IAccessControlEnumerable busAcl = IAccessControlEnumerable(bus);
        _assertSingleRoleHolder("bus-publisher", busAcl, ADD_WITHDRAWAL_INTENTS_ROLE, withdrawalsOracle);
        // Only a DAO vote that clears the queue may hold this role, and only within that vote
        _assertUint("bus-clear-members", busAcl.getRoleMemberCount(CLEAR_WITHDRAWAL_INTENTS_ROLE), 0);
    }

    /// @dev The roles the vote grants: the controller publishes to the bus next to the other publishers,
    ///      and the CMC is its only operator manager.
    function _assertConsolidationController(SRPhase2UpgradeConfig config) private view {
        address controller = config.CONSOLIDATION_CONTROLLER();
        address committee = config.CURATED_MODULE_COMMITTEE();

        IAccessControlEnumerable controllerAcl = IAccessControlEnumerable(controller);
        _assertSingleRoleHolder("cons-controller-allow-role", controllerAcl, ALLOW_OPERATOR_ROLE, committee);
        _assertSingleRoleHolder("cons-controller-disallow-role", controllerAcl, DISALLOW_OPERATOR_ROLE, committee);

        IAccessControlEnumerable busAcl = IAccessControlEnumerable(config.CONSOLIDATION_BUS());
        if (!busAcl.hasRole(PUBLISH_ROLE, controller)) revert InvalidFlag("cons-bus-controller-publisher", controller);
    }

    /// @dev The locator lists the replacement checker. It carries the LIP-38 sanity limit, keeps the live values of
    ///      the limits that neither LIP-39 nor LIP-38 sets, and reads the new SecondOpinionOracle. The Accounting
    ///      calls it, and the AccountingOracle runs the consensus version of the new report rules.
    function _assertSanityCheckerReplacement(SRPhase2UpgradeConfig config, ILidoLocator locator, address agent)
        private
        view
    {
        address checker = config.NEW_ORACLE_REPORT_SANITY_CHECKER();
        _assertAddress("locator-sanity-checker", locator.oracleReportSanityChecker(), checker);
        _assertAddress("checker-locator", IOracleReportSanityChecker(checker).getLidoLocator(), config.LOCATOR());
        _assertAddress(
            "checker-second-opinion",
            IOracleReportSanityChecker(checker).secondOpinionOracle(),
            config.SECOND_OPINION_ORACLE()
        );
        _assertSingleRoleHolder("checker-admin", IAccessControlEnumerable(checker), DEFAULT_ADMIN_ROLE, agent);

        IOracleReportSanityChecker.LimitsList memory limits = IOracleReportSanityChecker(checker)
            .getOracleReportLimits();
        ILiveOracleReportSanityChecker oldChecker = ILiveOracleReportSanityChecker(
            config.OLD_ORACLE_REPORT_SANITY_CHECKER()
        );
        ILiveOracleReportSanityChecker.LimitsList memory live = oldChecker.getOracleReportLimits();
        // The vote does not touch the old checker, so this reads its last report: Withdrawal Vault value deferred by
        // the outgoing smoother would count as CL growth in the first report under the new ranges (LIP-39 L194)
        _assertUint("old-checker-deferred-vault", oldChecker.lastVaultBalanceAfterTransfer(), 0);
        _assertUint(
            "checker-withdrawal-limit",
            limits.maxBalanceWithdrawalRequestedPerReportInEth,
            config.MAX_BALANCE_WITHDRAWAL_REQUESTED_PER_REPORT_IN_ETH()
        );
        _assertUint("checker-exited-per-day", limits.exitedEthAmountPerDayLimit, live.exitedEthAmountPerDayLimit);
        _assertUint(
            "checker-share-rate-deviation",
            limits.simulatedShareRateDeviationBPLimit,
            live.simulatedShareRateDeviationBPLimit
        );
        _assertUint("checker-weight-wc01", limits.maxEffectiveBalanceWeightWCType01, live.maxEffectiveBalanceWeightWCType01);
        _assertUint("checker-weight-wc02", limits.maxEffectiveBalanceWeightWCType02, live.maxEffectiveBalanceWeightWCType02);
        _assertUint(
            "checker-extra-data-items", limits.maxItemsPerExtraDataTransaction, live.maxItemsPerExtraDataTransaction
        );
        _assertUint(
            "checker-extra-data-operators",
            limits.maxNodeOperatorsPerExtraDataItem,
            live.maxNodeOperatorsPerExtraDataItem
        );
        _assertUint("checker-request-margin", limits.requestTimestampMargin, live.requestTimestampMargin);
        _assertUint(
            "checker-consolidation-per-day",
            limits.consolidationEthAmountPerDayLimit,
            live.consolidationEthAmountPerDayLimit
        );
        _assertUint(
            "checker-exited-validator-eth", limits.exitedValidatorEthAmountLimit, live.exitedValidatorEthAmountLimit
        );
        _assertUint(
            "checker-external-pending-cap", limits.externalPendingBalanceCapEth, live.externalPendingBalanceCapEth
        );

        IAccessControlEnumerable secondOpinion = IAccessControlEnumerable(config.SECOND_OPINION_ORACLE());
        _assertSingleRoleHolder("second-opinion-admin", secondOpinion, DEFAULT_ADMIN_ROLE, agent);
        _assertSingleRoleHolder(
            "second-opinion-committee", secondOpinion, SUBMIT_REPORT_HASH_ROLE, config.SECOND_OPINION_COMMITTEE()
        );

        _assertAddress("locator-accounting", locator.accounting(), config.ACCOUNTING());
        _assertAddress(
            "accounting-implementation",
            IOssifiableProxy(config.ACCOUNTING()).proxy__getImplementation(),
            config.NEW_ACCOUNTING_IMPL()
        );
        address accountingOracle = config.ACCOUNTING_ORACLE();
        _assertAddress("locator-accounting-oracle", locator.accountingOracle(), accountingOracle);
        _assertUint(
            "ao-consensus-version",
            IAccountingOracle(accountingOracle).getConsensusVersion(),
            config.ACCOUNTING_ORACLE_CONSENSUS_VERSION()
        );
        if (IAccessControlEnumerable(accountingOracle).hasRole(MANAGE_CONSENSUS_VERSION_ROLE, agent)) {
            revert InvalidFlag("ao-consensus-version-agent", agent);
        }
    }

    function _assertDaemonConfigValue(
        IOracleDaemonConfig daemonConfig,
        string memory key,
        bytes memory expected
    ) private view {
        if (keccak256(daemonConfig.get(key)) != keccak256(expected)) revert InvalidOracleDaemonConfigValue(key);
    }

    function _assertTwoRoleHolders(
        bytes32 field,
        IAccessControlEnumerable acl,
        bytes32 role,
        address first,
        address second
    ) private view {
        _assertUint(field, acl.getRoleMemberCount(role), 2);
        if (!acl.hasRole(role, first)) revert InvalidFlag(field, first);
        if (!acl.hasRole(role, second)) revert InvalidFlag(field, second);
    }

    function _isFullLimit(
        ITriggerableWithdrawalsGateway.LimitInfo memory actual,
        ITriggerableWithdrawalsGateway.LimitConfig memory expected
    ) private pure returns (bool) {
        return
            actual.maxLimit == expected.maxLimit &&
            actual.limitPerFrame == expected.limitPerFrame &&
            actual.frameDurationInSec == expected.frameDurationInSec &&
            actual.currentLimit == expected.maxLimit;
    }
}
