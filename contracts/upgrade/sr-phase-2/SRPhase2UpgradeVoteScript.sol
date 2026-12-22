// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {IAccessControl} from "@openzeppelin/contracts-v5.2/access/IAccessControl.sol";

import {ICircuitBreaker} from "contracts/common/interfaces/ICircuitBreaker.sol";
import {IOssifiableProxy} from "contracts/common/interfaces/IOssifiableProxy.sol";

import {IForwarder} from "../interfaces/IForwarder.sol";
import {CallsScriptBuilder} from "../utils/CallScriptBuilder.sol";
import {OmnibusBase} from "../utils/OmnibusBase.sol";

import {SRPhase2UpgradeConfig} from "./SRPhase2UpgradeConfig.sol";
import {SRPhase2UpgradeTemplate} from "./SRPhase2UpgradeTemplate.sol";
import {
    ACTIVE_REBALANCING_ENABLED,
    ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS,
    ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT,
    ACTIVE_REBALANCING_MODULE_EXCESS_BP,
    ACTIVE_REBALANCING_OPERATOR_EXCESS_BP,
    ACTIVE_REBALANCING_RATE_LIMIT,
    EXIT_ITERATION_CHUNK,
    GatewayConsumerLimits,
    IDualGovernanceTiebreaker,
    IAccountingOracle,
    IEasyTrack,
    IHashConsensus,
    IOracleDaemonConfig,
    IStakingRouter,
    ITimeConstraints,
    ITriggerableWithdrawalsGateway,
    IWithdrawalsOracle,
    IWithdrawalsManagerProxy,
    OracleDaemonConfigValues
} from "./SRPhase2UpgradeTypes.sol";

/// @title SRPhase2UpgradeVoteScript
/// @notice Omnibus for the SR phase 2 (LIP-38) upgrade: replaces the TriggerableWithdrawalsGateway,
///         plugs in the TriggerableWithdrawalsBus, moves the WithdrawalsOracle onto it and removes
///         the exit delay penalties. It also switches to the DepositSecurityModule with optimistic top-ups,
///         retires the TopUpGateway, switches to the replacement OracleReportSanityChecker of LIP-39, and upgrades
///         the WithdrawalQueueERC721 to the implementation of LIP-45.
/// @dev The Dual Governance proposal has five calls. The first runs the upgrade through the Agent, starting
///      with `startUpgrade`. The next two replace the gateway among the tiebreaker sealable withdrawal blockers:
///      only the Dual Governance admin executor may change them, so they cannot go through the Agent.
///      The fourth calls `finishUpgrade` through the Agent, so the template checks the blockers too.
///      The last one limits the execution to a daily UTC window through the Dual Governance TimeConstraints,
///      as earlier votes did: the vote moves the oracle consensus versions, so it must run after the
///      AccountingOracle report of the day, and the post-upgrade checks accept the new WithdrawalsOracle frame
///      only in the WithdrawalsOracle frame that starts with the AccountingOracle frame.
///      Two Aragon Voting items remove the Easy Track factories of the exit request hash delivery: only the
///      Voting may change Easy Track factories. They run when the vote is enacted, before the proposal.
///      Numbering follows the Aragon vote: item `1` submits the proposal, `1.1` to `1.5` are its calls,
///      `1.1.N` are the Agent actions of the first call, and `2` and `3` are the Voting items.
contract SRPhase2UpgradeVoteScript is OmnibusBase {
    using CallsScriptBuilder for CallsScriptBuilder.Context;

    error InvalidItemsCount(uint256 actual, uint256 expected);
    error ZeroTimeConstraints();
    error InvalidDayTimeWindow(uint256 startDayTime, uint256 endDayTime);

    uint256 public constant DG_ITEMS_COUNT = 5;
    uint256 public constant VOTING_ITEMS_COUNT = 2;
    /// @notice Agent actions of the first Dual Governance call
    uint256 public constant RAW_ACTIONS_COUNT = 45;

    bytes32 internal constant PAUSE_ROLE = keccak256("PAUSE_ROLE");
    bytes32 internal constant RESUME_ROLE = keccak256("RESUME_ROLE");
    bytes32 internal constant TW_EXIT_LIMIT_MANAGER_ROLE = keccak256("TW_EXIT_LIMIT_MANAGER_ROLE");
    bytes32 internal constant ADD_WITHDRAWAL_INTENTS_ROLE = keccak256("ADD_WITHDRAWAL_INTENTS_ROLE");
    bytes32 internal constant REPORT_VALIDATOR_EXIT_TRIGGERED_ROLE =
        keccak256("REPORT_VALIDATOR_EXIT_TRIGGERED_ROLE");
    bytes32 internal constant REPORT_VALIDATOR_EXITING_STATUS_ROLE =
        keccak256("REPORT_VALIDATOR_EXITING_STATUS_ROLE");
    bytes32 internal constant SUBMIT_REPORT_HASH_ROLE = keccak256("SUBMIT_REPORT_HASH_ROLE");
    bytes32 internal constant MANAGE_CONSENSUS_VERSION_ROLE = keccak256("MANAGE_CONSENSUS_VERSION_ROLE");
    bytes32 internal constant CONFIG_MANAGER_ROLE = keccak256("CONFIG_MANAGER_ROLE");
    bytes32 internal constant MANAGE_FRAME_CONFIG_ROLE = keccak256("MANAGE_FRAME_CONFIG_ROLE");
    bytes32 internal constant STAKING_MODULE_UNVETTING_ROLE = keccak256("STAKING_MODULE_UNVETTING_ROLE");
    bytes32 internal constant PUBLISH_ROLE = keccak256("PUBLISH_ROLE");
    bytes32 internal constant ALLOW_OPERATOR_ROLE = keccak256("ALLOW_OPERATOR_ROLE");
    bytes32 internal constant DISALLOW_OPERATOR_ROLE = keccak256("DISALLOW_OPERATOR_ROLE");

    address public immutable TEMPLATE;
    address public immutable CONFIG;
    address internal immutable AGENT;
    /// @notice Dual Governance TimeConstraints that checks the daily execution window
    address public immutable TIME_CONSTRAINTS;
    /// @notice Inclusive daily execution window, seconds since 00:00 UTC
    uint32 public immutable ENABLED_DAY_SPAN_START;
    uint32 public immutable ENABLED_DAY_SPAN_END;

    struct ScriptParams {
        address upgradeTemplate;
        address timeConstraints;
        uint32 enabledDaySpanStart;
        uint32 enabledDaySpanEnd;
    }

    constructor(ScriptParams memory params)
        OmnibusBase(
            SRPhase2UpgradeConfig(SRPhase2UpgradeTemplate(params.upgradeTemplate).CONFIG()).VOTING(),
            SRPhase2UpgradeConfig(SRPhase2UpgradeTemplate(params.upgradeTemplate).CONFIG()).DUAL_GOVERNANCE()
        )
    {
        SRPhase2UpgradeTemplate template = SRPhase2UpgradeTemplate(params.upgradeTemplate);
        SRPhase2UpgradeConfig config = SRPhase2UpgradeConfig(template.CONFIG());
        TEMPLATE = address(template);
        CONFIG = address(config);
        AGENT = config.AGENT();

        if (params.timeConstraints == address(0)) revert ZeroTimeConstraints();
        // A same-day window; the TimeConstraints contract also accepts an overnight one, this vote does not need it
        if (params.enabledDaySpanStart >= params.enabledDaySpanEnd || params.enabledDaySpanEnd >= 1 days) {
            revert InvalidDayTimeWindow(params.enabledDaySpanStart, params.enabledDaySpanEnd);
        }
        TIME_CONSTRAINTS = params.timeConstraints;
        ENABLED_DAY_SPAN_START = params.enabledDaySpanStart;
        ENABLED_DAY_SPAN_END = params.enabledDaySpanEnd;
    }

    /// @notice Aragon Voting items; numbering starts from `2` as `1` is the Dual Governance proposal submission.
    function getVotingVoteItems() public view override returns (VoteItem[] memory items) {
        SRPhase2UpgradeConfig config = SRPhase2UpgradeConfig(CONFIG);
        address easyTrack = config.EASY_TRACK();

        items = new VoteItem[](VOTING_ITEMS_COUNT);
        items[0] = VoteItem({
            description: "2. Remove the CuratedSubmitExitRequestHashes factory from Easy Track",
            call: _votingCall(
                easyTrack,
                abi.encodeCall(IEasyTrack.removeEVMScriptFactory, (config.CURATED_SUBMIT_EXIT_REQUEST_HASHES_FACTORY()))
            )
        });
        items[1] = VoteItem({
            description: "3. Remove the SDVTSubmitExitRequestHashes factory from Easy Track",
            call: _votingCall(
                easyTrack,
                abi.encodeCall(IEasyTrack.removeEVMScriptFactory, (config.SDVT_SUBMIT_EXIT_REQUEST_HASHES_FACTORY()))
            )
        });
    }

    function getVoteItems() public view override returns (VoteItem[] memory items) {
        SRPhase2UpgradeConfig config = SRPhase2UpgradeConfig(CONFIG);
        address dualGovernance = address(DUAL_GOVERNANCE);

        VoteItem[] memory rawItems = _getVoteItems();
        CallsScriptBuilder.Context memory scriptBuilder = CallsScriptBuilder.create();
        for (uint256 i = 0; i < rawItems.length; ++i) {
            scriptBuilder.addCall(rawItems[i].call.to, rawItems[i].call.data);
        }

        items = new VoteItem[](DG_ITEMS_COUNT);
        items[0] = VoteItem({
            description: "1.1. Upgrade the SR phase 2 (LIP-38) contracts through the Agent",
            call: _votingCall(AGENT, abi.encodeCall(IForwarder.forward, (scriptBuilder.getResult())))
        });
        items[1] = VoteItem({
            description: "1.2. Remove the old TriggerableWithdrawalsGateway from the Dual Governance tiebreaker sealable withdrawal blockers",
            call: _votingCall(
                dualGovernance,
                abi.encodeCall(
                    IDualGovernanceTiebreaker.removeTiebreakerSealableWithdrawalBlocker,
                    (config.OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY())
                )
            )
        });
        items[2] = VoteItem({
            description: "1.3. Add the new TriggerableWithdrawalsGateway to the Dual Governance tiebreaker sealable withdrawal blockers",
            call: _votingCall(
                dualGovernance,
                abi.encodeCall(
                    IDualGovernanceTiebreaker.addTiebreakerSealableWithdrawalBlocker,
                    (config.NEW_TRIGGERABLE_WITHDRAWALS_GATEWAY())
                )
            )
        });
        items[3] = VoteItem({
            description: "1.4. Call SRPhase2UpgradeTemplate.finishUpgrade",
            call: _forwardCall(AGENT, TEMPLATE, abi.encodeCall(SRPhase2UpgradeTemplate.finishUpgrade, ()))
        });
        items[4] = VoteItem({
            description: "1.5. Check that the Dual Governance proposal executes within the daily time window on the Dual Governance TimeConstraints",
            call: _votingCall(
                TIME_CONSTRAINTS,
                abi.encodeCall(
                    ITimeConstraints.checkTimeWithinDayTimeAndEmit, (ENABLED_DAY_SPAN_START, ENABLED_DAY_SPAN_END)
                )
            )
        });
    }

    function _getVoteItems() internal view returns (VoteItem[] memory items) {
        SRPhase2UpgradeConfig config = SRPhase2UpgradeConfig(CONFIG);
        address newGateway = config.NEW_TRIGGERABLE_WITHDRAWALS_GATEWAY();
        GatewayConsumerLimits[] memory consumers = config.getGatewayConsumers();

        items = new VoteItem[](RAW_ACTIONS_COUNT);
        uint256 i = 0;

        items[i++] = _item(
            "1.1.1. Call SRPhase2UpgradeTemplate.startUpgrade",
            TEMPLATE,
            abi.encodeCall(SRPhase2UpgradeTemplate.startUpgrade, ())
        );

        // --- Implementations behind proxies ---
        // The locator goes first, so every contract resolving the gateway or the bus through it sees the
        // new address book in the same transaction.
        items[i++] = _item(
            "1.1.2. Upgrade LidoLocator implementation",
            config.LOCATOR(),
            abi.encodeCall(IOssifiableProxy.proxy__upgradeTo, (config.NEW_LOCATOR_IMPLEMENTATION()))
        );
        // Plain upgradeTo: removing the exit hooks leaves the storage layout untouched, nothing to finalize.
        items[i++] = _item(
            "1.1.3. Upgrade StakingRouter implementation",
            config.STAKING_ROUTER(),
            abi.encodeCall(IOssifiableProxy.proxy__upgradeTo, (config.NEW_STAKING_ROUTER_IMPL()))
        );
        // TODO add the LIP-42 items and upgrade CMv2 and CSM 0x02 to implementations whose allocateDeposits
        // takes no public keys (LIP-44). The new StakingRouter.topUp does not work with the live modules.

        // --- DepositSecurityModule: the locator lists the new DSM since 1.1.2, so it takes the unvetting role ---
        items[i++] = _item(
            "1.1.4. Revoke STAKING_MODULE_UNVETTING_ROLE on the StakingRouter from the old DepositSecurityModule",
            config.STAKING_ROUTER(),
            abi.encodeCall(IAccessControl.revokeRole, (STAKING_MODULE_UNVETTING_ROLE, config.OLD_DEPOSIT_SECURITY_MODULE()))
        );
        items[i++] = _item(
            "1.1.5. Grant STAKING_MODULE_UNVETTING_ROLE on the StakingRouter to the new DepositSecurityModule",
            config.STAKING_ROUTER(),
            abi.encodeCall(IAccessControl.grantRole, (STAKING_MODULE_UNVETTING_ROLE, config.NEW_DEPOSIT_SECURITY_MODULE()))
        );

        // LIP-38 allows partial withdrawals for CMv2 only; the upgrade leaves the flag false for every module.
        items[i++] = _item(
            "1.1.6. Allow partial withdrawals for the CMv2 staking module",
            config.STAKING_ROUTER(),
            abi.encodeCall(IStakingRouter.setStakingModulePartialWithdrawalsAllowed, (config.CMV2_STAKING_MODULE_ID(), true))
        );

        // Empty setupCalldata: only the TRIGGERABLE_WITHDRAWALS_GATEWAY immutable changes, nothing to finalize.
        items[i++] = _item(
            "1.1.7. Upgrade WithdrawalVault implementation",
            config.WITHDRAWAL_VAULT(),
            abi.encodeCall(IWithdrawalsManagerProxy.proxy_upgradeTo, (config.NEW_WITHDRAWAL_VAULT_IMPL(), ""))
        );

        // The v4 finalizer switches the report format, so it sets the new consensus version in the same call.
        // The new implementation publishes to the bus through the locator upgraded in 1.1.2.
        items[i++] = _item(
            "1.1.8. Upgrade WithdrawalsOracle (former ValidatorsExitBusOracle) implementation and finalize it to version 4",
            config.WITHDRAWALS_ORACLE(),
            abi.encodeCall(
                IOssifiableProxy.proxy__upgradeToAndCall,
                (
                    config.NEW_WITHDRAWALS_ORACLE_IMPL(),
                    abi.encodeCall(
                        IWithdrawalsOracle.finalizeUpgrade_v4,
                        (config.WITHDRAWALS_ORACLE_CONSENSUS_VERSION())
                    ),
                    false
                )
            )
        );

        // --- StakingRouter roles of the removed exit hooks ---
        items[i++] = _item(
            "1.1.9. Revoke REPORT_VALIDATOR_EXIT_TRIGGERED_ROLE from the old TriggerableWithdrawalsGateway",
            config.STAKING_ROUTER(),
            abi.encodeCall(
                IAccessControl.revokeRole,
                (REPORT_VALIDATOR_EXIT_TRIGGERED_ROLE, config.OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY())
            )
        );
        items[i++] = _item(
            "1.1.10. Revoke REPORT_VALIDATOR_EXITING_STATUS_ROLE from the ValidatorExitDelayVerifier",
            config.STAKING_ROUTER(),
            abi.encodeCall(
                IAccessControl.revokeRole,
                (REPORT_VALIDATOR_EXITING_STATUS_ROLE, config.VALIDATOR_EXIT_DELAY_VERIFIER())
            )
        );

        // --- New TriggerableWithdrawalsGateway ---
        // DEFAULT_ADMIN_ROLE needs no item because the gateway is deployed with the Agent as its admin.
        items[i++] = _item(
            "1.1.11. Grant PAUSE_ROLE on the new TriggerableWithdrawalsGateway to the CircuitBreaker",
            newGateway,
            abi.encodeCall(IAccessControl.grantRole, (PAUSE_ROLE, config.CIRCUIT_BREAKER()))
        );
        items[i++] = _item(
            "1.1.12. Grant PAUSE_ROLE on the new TriggerableWithdrawalsGateway to the ResealManager",
            newGateway,
            abi.encodeCall(IAccessControl.grantRole, (PAUSE_ROLE, config.RESEAL_MANAGER()))
        );
        items[i++] = _item(
            "1.1.13. Grant RESUME_ROLE on the new TriggerableWithdrawalsGateway to the ResealManager",
            newGateway,
            abi.encodeCall(IAccessControl.grantRole, (RESUME_ROLE, config.RESEAL_MANAGER()))
        );
        items[i++] = _item(
            "1.1.14. Grant TW_EXIT_LIMIT_MANAGER_ROLE on the new TriggerableWithdrawalsGateway to the Agent",
            newGateway,
            abi.encodeCall(IAccessControl.grantRole, (TW_EXIT_LIMIT_MANAGER_ROLE, AGENT))
        );
        // A consumer without limits cannot submit requests, so these items also decide who may call the gateway.
        // The config holds exactly these four consumers in this order.
        items[i++] = _item(
            "1.1.15. Set the limits of the TriggerableWithdrawalsBus on the new TriggerableWithdrawalsGateway",
            newGateway,
            abi.encodeCall(
                ITriggerableWithdrawalsGateway.setConsumerLimits,
                (consumers[0].consumer, consumers[0].pwrLimit, consumers[0].fwrLimit)
            )
        );
        // TODO replace the CSM, CSM 0x02 and CMv2 ejectors with the CSM release ones that call triggerWithdrawals,
        // and wire them into their modules. The live ejectors call triggerFullWithdrawals, which the new gateway lacks.
        items[i++] = _item(
            "1.1.16. Set the limits of the CSM ejector on the new TriggerableWithdrawalsGateway",
            newGateway,
            abi.encodeCall(
                ITriggerableWithdrawalsGateway.setConsumerLimits,
                (consumers[1].consumer, consumers[1].pwrLimit, consumers[1].fwrLimit)
            )
        );
        items[i++] = _item(
            "1.1.17. Set the limits of the CSM 0x02 ejector on the new TriggerableWithdrawalsGateway",
            newGateway,
            abi.encodeCall(
                ITriggerableWithdrawalsGateway.setConsumerLimits,
                (consumers[2].consumer, consumers[2].pwrLimit, consumers[2].fwrLimit)
            )
        );
        items[i++] = _item(
            "1.1.18. Set the limits of the CMv2 ejector on the new TriggerableWithdrawalsGateway",
            newGateway,
            abi.encodeCall(
                ITriggerableWithdrawalsGateway.setConsumerLimits,
                (consumers[3].consumer, consumers[3].pwrLimit, consumers[3].fwrLimit)
            )
        );
        items[i++] = _item(
            "1.1.19. Register CircuitBreaker pauser for the new TriggerableWithdrawalsGateway",
            config.CIRCUIT_BREAKER(),
            abi.encodeCall(ICircuitBreaker.registerPauser, (newGateway, config.CIRCUIT_BREAKER_COMMITTEE()))
        );
        items[i++] = _item(
            "1.1.20. Unregister CircuitBreaker pauser for the old TriggerableWithdrawalsGateway",
            config.CIRCUIT_BREAKER(),
            abi.encodeCall(ICircuitBreaker.registerPauser, (config.OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY(), address(0)))
        );
        // The StakingRouter accepts top-ups only from the DSM since 1.1.3. Unregistering a pausable that has no
        // pauser does not revert, so the same item works where the TopUpGateway was never registered.
        items[i++] = _item(
            "1.1.21. Unregister CircuitBreaker pauser for the TopUpGateway",
            config.CIRCUIT_BREAKER(),
            abi.encodeCall(ICircuitBreaker.registerPauser, (config.TOP_UP_GATEWAY(), address(0)))
        );

        // --- TriggerableWithdrawalsBus ---
        items[i++] = _item(
            "1.1.22. Grant ADD_WITHDRAWAL_INTENTS_ROLE on the TriggerableWithdrawalsBus to the WithdrawalsOracle",
            config.TRIGGERABLE_WITHDRAWALS_BUS(),
            abi.encodeCall(IAccessControl.grantRole, (ADD_WITHDRAWAL_INTENTS_ROLE, config.WITHDRAWALS_ORACLE()))
        );

        // --- WithdrawalsOracle: the exit request hash delivery is removed ---
        // The grant stays in the proxy storage, so the revoke does not depend on the WithdrawalsOracle implementation.
        items[i++] = _item(
            "1.1.23. Revoke SUBMIT_REPORT_HASH_ROLE on the WithdrawalsOracle from the Easy Track EVMScriptExecutor",
            config.WITHDRAWALS_ORACLE(),
            abi.encodeCall(IAccessControl.revokeRole, (SUBMIT_REPORT_HASH_ROLE, config.EASY_TRACK_EVM_SCRIPT_EXECUTOR()))
        );

        // --- LIP-39: the locator lists the replacement OracleReportSanityChecker since 1.1.2 ---
        // The checker carries the LIP-38 sanity limit from its constructor. The new Accounting calls the new checker
        // interface, and the AccountingOracle moves to the consensus version of the new report rules.
        // Nobody holds the consensus version role, so the Agent holds it only within this vote.
        address accountingOracle = config.ACCOUNTING_ORACLE();
        items[i++] = _item(
            "1.1.24. Upgrade Accounting implementation",
            config.ACCOUNTING(),
            abi.encodeCall(IOssifiableProxy.proxy__upgradeTo, (config.NEW_ACCOUNTING_IMPL()))
        );
        items[i++] = _item(
            "1.1.25. Grant MANAGE_CONSENSUS_VERSION_ROLE on the AccountingOracle to the Agent",
            accountingOracle,
            abi.encodeCall(IAccessControl.grantRole, (MANAGE_CONSENSUS_VERSION_ROLE, AGENT))
        );
        items[i++] = _item(
            "1.1.26. Set the consensus version of the AccountingOracle",
            accountingOracle,
            abi.encodeCall(IAccountingOracle.setConsensusVersion, (config.ACCOUNTING_ORACLE_CONSENSUS_VERSION()))
        );
        items[i++] = _item(
            "1.1.27. Revoke MANAGE_CONSENSUS_VERSION_ROLE on the AccountingOracle from the Agent",
            accountingOracle,
            abi.encodeCall(IAccessControl.revokeRole, (MANAGE_CONSENSUS_VERSION_ROLE, AGENT))
        );

        // --- WithdrawalsOracle HashConsensus: 9 reports a day of at most MAX_REQUESTS_PER_REPORT records ---
        // The new frame starts at the start of the current one, so the current reference slot stays or moves
        // forward. The Agent holds the setter role only within this vote.
        address withdrawalsOracleConsensus = config.WITHDRAWALS_ORACLE_HASH_CONSENSUS();
        items[i++] = _item(
            "1.1.28. Grant MANAGE_FRAME_CONFIG_ROLE on the WithdrawalsOracle HashConsensus to the Agent",
            withdrawalsOracleConsensus,
            abi.encodeCall(IAccessControl.grantRole, (MANAGE_FRAME_CONFIG_ROLE, AGENT))
        );
        items[i++] = _item(
            "1.1.29. Set the frame config of the WithdrawalsOracle HashConsensus",
            withdrawalsOracleConsensus,
            abi.encodeCall(
                IHashConsensus.setFrameConfig,
                (config.WITHDRAWALS_ORACLE_EPOCHS_PER_FRAME(), config.WITHDRAWALS_ORACLE_FAST_LANE_LENGTH_SLOTS())
            )
        );
        items[i++] = _item(
            "1.1.30. Revoke MANAGE_FRAME_CONFIG_ROLE on the WithdrawalsOracle HashConsensus from the Agent",
            withdrawalsOracleConsensus,
            abi.encodeCall(IAccessControl.revokeRole, (MANAGE_FRAME_CONFIG_ROLE, AGENT))
        );

        // --- OracleDaemonConfig: the keys of the new oracle algorithm ---
        // The role holders may change every key, so the Agent holds the role only within this vote.
        address daemonConfig = config.ORACLE_DAEMON_CONFIG();
        OracleDaemonConfigValues memory daemonConfigValues = config.getOracleDaemonConfigValues();
        items[i++] = _item(
            "1.1.31. Grant CONFIG_MANAGER_ROLE on the OracleDaemonConfig to the Agent",
            daemonConfig,
            abi.encodeCall(IAccessControl.grantRole, (CONFIG_MANAGER_ROLE, AGENT))
        );
        items[i++] = _item(
            "1.1.32. Set EXIT_ITERATION_CHUNK on the OracleDaemonConfig",
            daemonConfig,
            abi.encodeCall(IOracleDaemonConfig.set, (EXIT_ITERATION_CHUNK, daemonConfigValues.exitIterationChunk))
        );
        items[i++] = _item(
            "1.1.33. Set ACTIVE_REBALANCING_ENABLED on the OracleDaemonConfig",
            daemonConfig,
            abi.encodeCall(IOracleDaemonConfig.set, (ACTIVE_REBALANCING_ENABLED, daemonConfigValues.activeRebalancingEnabled))
        );
        items[i++] = _item(
            "1.1.34. Set ACTIVE_REBALANCING_RATE_LIMIT on the OracleDaemonConfig",
            daemonConfig,
            abi.encodeCall(
                IOracleDaemonConfig.set,
                (ACTIVE_REBALANCING_RATE_LIMIT, daemonConfigValues.activeRebalancingRateLimit)
            )
        );
        items[i++] = _item(
            "1.1.35. Set ACTIVE_REBALANCING_OPERATOR_EXCESS_BP on the OracleDaemonConfig",
            daemonConfig,
            abi.encodeCall(
                IOracleDaemonConfig.set,
                (ACTIVE_REBALANCING_OPERATOR_EXCESS_BP, daemonConfigValues.activeRebalancingOperatorExcessBp)
            )
        );
        items[i++] = _item(
            "1.1.36. Set ACTIVE_REBALANCING_MODULE_EXCESS_BP on the OracleDaemonConfig",
            daemonConfig,
            abi.encodeCall(
                IOracleDaemonConfig.set,
                (ACTIVE_REBALANCING_MODULE_EXCESS_BP, daemonConfigValues.activeRebalancingModuleExcessBp)
            )
        );
        items[i++] = _item(
            "1.1.37. Set ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS on the OracleDaemonConfig",
            daemonConfig,
            abi.encodeCall(
                IOracleDaemonConfig.set,
                (ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS, daemonConfigValues.activeRebalancingGracePeriodEpochs)
            )
        );
        items[i++] = _item(
            "1.1.38. Set ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT on the OracleDaemonConfig",
            daemonConfig,
            abi.encodeCall(
                IOracleDaemonConfig.set,
                (ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT, daemonConfigValues.activeRebalancingMaxEthInTransit)
            )
        );
        items[i++] = _item(
            "1.1.39. Revoke CONFIG_MANAGER_ROLE on the OracleDaemonConfig from the Agent",
            daemonConfig,
            abi.encodeCall(IAccessControl.revokeRole, (CONFIG_MANAGER_ROLE, AGENT))
        );
        // The CMC updates the ACTIVE_REBALANCING_* keys only through the manager, which checks the key list and the
        // bounds (LIP-38). The CMC is its immutable manager, so the vote grants no role on it. The Easy Track
        // EVMScriptExecutor gets no role here.
        items[i++] = _item(
            "1.1.40. Grant CONFIG_MANAGER_ROLE on the OracleDaemonConfig to the ActiveRebalancingConfigManager",
            daemonConfig,
            abi.encodeCall(IAccessControl.grantRole, (CONFIG_MANAGER_ROLE, config.ACTIVE_REBALANCING_CONFIG_MANAGER()))
        );

        // --- ConsolidationController (LIP-42): intra-module consolidations for CMv2 ---
        // The CMC already holds REMOVE_ROLE on the bus, so it removes pending batches of the controller there.
        address consolidationController = config.CONSOLIDATION_CONTROLLER();
        items[i++] = _item(
            "1.1.41. Grant PUBLISH_ROLE on the ConsolidationBus to the ConsolidationController",
            config.CONSOLIDATION_BUS(),
            abi.encodeCall(IAccessControl.grantRole, (PUBLISH_ROLE, consolidationController))
        );
        items[i++] = _item(
            "1.1.42. Grant ALLOW_OPERATOR_ROLE on the ConsolidationController to the Curated Module Committee",
            consolidationController,
            abi.encodeCall(IAccessControl.grantRole, (ALLOW_OPERATOR_ROLE, config.CURATED_MODULE_COMMITTEE()))
        );
        items[i++] = _item(
            "1.1.43. Grant DISALLOW_OPERATOR_ROLE on the ConsolidationController to the Curated Module Committee",
            consolidationController,
            abi.encodeCall(IAccessControl.grantRole, (DISALLOW_OPERATOR_ROLE, config.CURATED_MODULE_COMMITTEE()))
        );

        // --- WithdrawalQueueERC721 (LIP-45): one finalization batch per report period, priced exactly ---
        // Plain upgradeTo: the storage layout and the contract version stay the same, nothing to finalize.
        items[i++] = _item(
            "1.1.44. Upgrade WithdrawalQueueERC721 implementation",
            config.WITHDRAWAL_QUEUE(),
            abi.encodeCall(IOssifiableProxy.proxy__upgradeTo, (config.NEW_WITHDRAWAL_QUEUE_IMPL()))
        );

        // --- CMv2 to CMv2 ConsolidationMigrator: the ConsolidationController of 1.1.41 replaces it (LIP-42) ---
        // The CMv1 to CMv2 migrator stays a publisher. Batches already in the bus stay executable.
        items[i++] = _item(
            "1.1.45. Revoke PUBLISH_ROLE on the ConsolidationBus from the CMv2 to CMv2 ConsolidationMigrator",
            config.CONSOLIDATION_BUS(),
            abi.encodeCall(IAccessControl.revokeRole, (PUBLISH_ROLE, config.CONSOLIDATION_MIGRATOR_CMV2()))
        );

        if (i != RAW_ACTIONS_COUNT) revert InvalidItemsCount(i, RAW_ACTIONS_COUNT);
    }

    function _item(string memory description, address to, bytes memory data) private pure returns (VoteItem memory) {
        return VoteItem({description: description, call: _votingCall(to, data)});
    }
}
