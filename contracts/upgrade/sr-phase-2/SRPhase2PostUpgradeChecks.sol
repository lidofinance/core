// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {IAccessControlEnumerable} from "@openzeppelin/contracts-v5.2/access/extensions/IAccessControlEnumerable.sol";

import {ILidoLocator} from "contracts/common/interfaces/ILidoLocator.sol";

import {SRPhase2UpgradeChecksBase} from "./SRPhase2UpgradeChecksBase.sol";
import {SRPhase2UpgradeConfig} from "./SRPhase2UpgradeConfig.sol";
import {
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
    IWithdrawalsOracle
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
        _assertImplementation("locator-implementation", locatorAddr, config.NEW_LOCATOR_IMPLEMENTATION());

        // The pre-upgrade checks tie the new implementation to the live locator and to the new gateway, bus and DSM;
        // its members are immutables, so the pinned implementation is enough here.
        ILidoLocator locator = ILidoLocator(locatorAddr);

        // --- Proxies that got a new implementation ---
        address stakingRouterAddr = config.STAKING_ROUTER();
        _assertImplementation(
            "staking-router-implementation", stakingRouterAddr, config.NEW_STAKING_ROUTER_IMPL()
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
        _assertImplementation(
            "withdrawal-queue-implementation", config.WITHDRAWAL_QUEUE(), config.NEW_WITHDRAWAL_QUEUE_IMPL()
        );
        _assertImplementation("wo-implementation", withdrawalsOracle, config.NEW_WITHDRAWALS_ORACLE_IMPL());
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
        _assertNoRoleHolder("sr-exit-triggered-role", stakingRouter, REPORT_VALIDATOR_EXIT_TRIGGERED_ROLE);
        _assertNoRoleHolder("sr-exiting-status-role", stakingRouter, REPORT_VALIDATOR_EXITING_STATUS_ROLE);

        // --- Deposit security module: the new DSM holds the unvetting role and the TopUpGateway is retired ---
        // The pre-upgrade checks verify its owner and top-up depositor; no vote item calls it.
        _assertSingleRoleHolder(
            "sr-unvetting-role", stakingRouter, STAKING_MODULE_UNVETTING_ROLE, config.NEW_DEPOSIT_SECURITY_MODULE()
        );
        _assertPauser("top-up-gateway-pauser-cleared", circuitBreaker, config.TOP_UP_GATEWAY(), address(0));

        // --- WithdrawalsOracle: the roles of the removed exit request hash delivery and VEBO limits are gone ---
        // The vote revokes the hash role from its live holder; LIP-38 removes the limit role, which has no
        // holder: a Gloas vote grants it to the Agent only within that vote. No pre-check: a wrong or second holder
        // leaves a member here. The Easy Track factories need no check: removing an unknown factory reverts, and
        // the Aragon Voting removes them in the transaction that submits this proposal.
        IAccessControlEnumerable woAcl = IAccessControlEnumerable(withdrawalsOracle);
        _assertNoRoleHolder("wo-hash-role", woAcl, SUBMIT_REPORT_HASH_ROLE);
        _assertNoRoleHolder("wo-limit-role", woAcl, EXIT_REQUEST_LIMIT_MANAGER_ROLE);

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
            _assertNoRole(
                "wo-frame-config-agent",
                IAccessControlEnumerable(address(withdrawalsOracleConsensus)),
                MANAGE_FRAME_CONFIG_ROLE,
                agent
            );
        }

        // --- OracleDaemonConfig: the new key holds the configured value ---
        // No pre-check of the key: setting a present key reverts. The role keeps any other live holder.
        address daemonConfig = config.ORACLE_DAEMON_CONFIG();
        _assertDaemonConfigValue(
            IOracleDaemonConfig(daemonConfig), EXIT_ITERATION_CHUNK, config.getExitIterationChunk()
        );
        _assertNoRole("daemon-config-agent", IAccessControlEnumerable(daemonConfig), CONFIG_MANAGER_ROLE, agent);

        // --- New gateway ---
        IAccessControlEnumerable gatewayAcl = IAccessControlEnumerable(newGateway);
        _assertSingleRoleHolder("new-gateway-admin", gatewayAcl, DEFAULT_ADMIN_ROLE, agent);
        _assertTwoRoleHolders("new-gateway-pause", gatewayAcl, PAUSE_ROLE, circuitBreaker, resealManager);
        _assertSingleRoleHolder("new-gateway-resume", gatewayAcl, RESUME_ROLE, resealManager);
        _assertSingleRoleHolder("new-gateway-limit-manager", gatewayAcl, TW_EXIT_LIMIT_MANAGER_ROLE, agent);
        _assertPauser("new-gateway-pauser", circuitBreaker, newGateway, config.CIRCUIT_BREAKER_COMMITTEE());
        _assertPauser("old-gateway-pauser-cleared", circuitBreaker, oldGateway, address(0));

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
        _assertNoRoleHolder("bus-clear-members", busAcl, CLEAR_WITHDRAWAL_INTENTS_ROLE);
    }

    /// @dev The controller publishes to the bus in place of the CMv2 to CMv2 migrator, next to the other publishers,
    ///      and the CMC is its only operator manager.
    function _assertConsolidationController(SRPhase2UpgradeConfig config) private view {
        address controller = config.CONSOLIDATION_CONTROLLER();
        address committee = config.CURATED_MODULE_COMMITTEE();

        IAccessControlEnumerable controllerAcl = IAccessControlEnumerable(controller);
        _assertSingleRoleHolder("cons-controller-allow-role", controllerAcl, ALLOW_OPERATOR_ROLE, committee);
        _assertSingleRoleHolder("cons-controller-disallow-role", controllerAcl, DISALLOW_OPERATOR_ROLE, committee);

        IAccessControlEnumerable busAcl = IAccessControlEnumerable(config.CONSOLIDATION_BUS());
        _assertRole("cons-bus-controller-publisher", busAcl, PUBLISH_ROLE, controller);
        _assertNoRole("cons-bus-cmv2-migrator", busAcl, PUBLISH_ROLE, config.CONSOLIDATION_MIGRATOR_CMV2());
    }

    /// @dev The locator lists the replacement checker. It carries the sanity limit of LIP-38 and the rebase limits of
    ///      LIP-39, keeps the live values of all other limits, and reads the new SecondOpinionOracle. The Accounting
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
        // the outgoing smoother would count as CL growth in the first report under the new ranges (LIP-39)
        _assertUint("old-checker-deferred-vault", oldChecker.lastVaultBalanceAfterTransfer(), 0);
        _assertUint(
            "checker-withdrawal-limit",
            limits.maxBalanceWithdrawalRequestedPerReportInEth,
            config.MAX_BALANCE_WITHDRAWAL_REQUESTED_PER_REPORT_IN_ETH()
        );
        _assertUint(
            "checker-increase-soft",
            limits.annualCLRebaseIncreaseSoftBPLimit,
            config.ANNUAL_CL_REBASE_INCREASE_SOFT_BP_LIMIT()
        );
        _assertUint(
            "checker-increase-hard",
            limits.annualCLRebaseIncreaseHardBPLimit,
            config.ANNUAL_CL_REBASE_INCREASE_HARD_BP_LIMIT()
        );
        _assertUint(
            "checker-decrease-soft", limits.clRebaseDecreaseSoftBPLimit, config.CL_REBASE_DECREASE_SOFT_BP_LIMIT()
        );
        _assertUint(
            "checker-decrease-hard", limits.clRebaseDecreaseHardBPLimit, config.CL_REBASE_DECREASE_HARD_BP_LIMIT()
        );
        _assertUint(
            "checker-decrease-daily-hard",
            limits.dailyCLRebaseDecreaseHardBPLimit,
            config.DAILY_CL_REBASE_DECREASE_HARD_BP_LIMIT()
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
        _assertImplementation("accounting-implementation", config.ACCOUNTING(), config.NEW_ACCOUNTING_IMPL());
        address accountingOracle = config.ACCOUNTING_ORACLE();
        _assertAddress("locator-accounting-oracle", locator.accountingOracle(), accountingOracle);
        _assertUint(
            "ao-consensus-version",
            IAccountingOracle(accountingOracle).getConsensusVersion(),
            config.ACCOUNTING_ORACLE_CONSENSUS_VERSION()
        );
        _assertNoRole(
            "ao-consensus-version-agent",
            IAccessControlEnumerable(accountingOracle),
            MANAGE_CONSENSUS_VERSION_ROLE,
            agent
        );
    }

    function _assertDaemonConfigValue(
        IOracleDaemonConfig daemonConfig,
        string memory key,
        bytes memory expected
    ) private view {
        if (keccak256(daemonConfig.get(key)) != keccak256(expected)) revert InvalidOracleDaemonConfigValue(key);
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
