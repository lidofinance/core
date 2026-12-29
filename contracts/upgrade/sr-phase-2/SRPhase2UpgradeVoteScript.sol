// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {Strings} from "@openzeppelin/contracts-v5.2/utils/Strings.sol";

import {OmnibusBase} from "../utils/OmnibusBase.sol";
import {UpgradeTemplateBase} from "../utils/UpgradeTemplateBase.sol";
import {VoteItems} from "../utils/VoteItems.sol";

import {SRPhase2StakingModulesChecks} from "./SRPhase2StakingModulesChecks.sol";
import {SRPhase2StakingModulesUpgrade} from "./SRPhase2StakingModulesUpgrade.sol";
import {SRPhase2UpgradeConfig} from "./SRPhase2UpgradeConfig.sol";
import {SRPhase2UpgradeTemplate} from "./SRPhase2UpgradeTemplate.sol";
import {
    EXIT_ITERATION_CHUNK,
    GatewayConsumerLimits,
    IAccountingOracle,
    IHashConsensus,
    IOracleDaemonConfig,
    IStakingRouter,
    ITriggerableWithdrawalsGateway,
    IWithdrawalsOracle,
    IWithdrawalsManagerProxy
} from "./SRPhase2UpgradeTypes.sol";

/// @title SRPhase2UpgradeVoteScript
/// @notice Omnibus for the SR phase 2 (LIP-38) upgrade: replaces the TriggerableWithdrawalsGateway,
///         plugs in the TriggerableWithdrawalsBus, moves the WithdrawalsOracle onto it and removes
///         the exit delay penalties. It also switches to the DepositSecurityModule with optimistic top-ups,
///         retires the TopUpGateway, switches to the replacement OracleReportSanityChecker of LIP-39, upgrades
///         the WithdrawalQueueERC721 to the implementation of LIP-45, and upgrades CSM, CSM 0x02 and CMv2 (LIP-42).
/// @dev The calls of the Dual Governance proposal, in this order, all in one transaction:
///      - the Agent actions, split between several `forward` calls to save gas, see `VoteItems.addForward`: two calls
///        for core, then one for each staking module. The first action is `startUpgrade`;
///      - the new gateway replaces the old one among the tiebreaker sealable withdrawal blockers: only the
///        Dual Governance admin executor may change them, so these calls cannot go through the Agent;
///      - `finishUpgrade` through the Agent, so the template checks the blockers too;
///      - the daily UTC window of the execution, as in earlier votes: the vote moves the oracle consensus versions,
///        so it must run after the AccountingOracle report of the day, and the post-upgrade checks accept the new
///        WithdrawalsOracle frame only in the WithdrawalsOracle frame that starts with the AccountingOracle frame.
///      Two Aragon Voting items remove the Easy Track factories of the exit request hash delivery: only the
///      Voting may change Easy Track factories. They run when the vote is enacted, before the proposal.
///      Numbers follow the Aragon vote: item `1` submits the proposal, `1.N` are its calls, `1.N.M` are the Agent
///      actions of call `1.N`, and the Voting items start from `2`.
contract SRPhase2UpgradeVoteScript is OmnibusBase {
    using VoteItems for VoteItems.List;
    using VoteItems for VoteItem[];

    error ZeroTimeConstraints();
    error InvalidDayTimeWindow(uint256 startDayTime, uint256 endDayTime);

    uint256 public constant VOTING_ITEMS_COUNT = 2;
    /// @notice Dual Governance calls that hold the Agent actions between `startUpgrade` and `finishUpgrade`
    uint256 public constant AGENT_CALLS_COUNT = 5;
    /// @notice The Agent calls, two for the tiebreaker blockers, `finishUpgrade` and the time window
    uint256 public constant DG_ITEMS_COUNT = AGENT_CALLS_COUNT + 4;
    uint256 public constant CONTRACTS_ACTIONS_COUNT = 22;
    uint256 public constant ORACLES_ACTIONS_COUNT = 16;

    address public immutable TEMPLATE;
    address public immutable CONFIG;
    /// @notice Builds the Agent actions of the staking modules; the checks of the template read the same contract
    address public immutable STAKING_MODULES_UPGRADE;
    address internal immutable AGENT;
    /// @notice Dual Governance TimeConstraints that checks the daily execution window
    address public immutable TIME_CONSTRAINTS;
    /// @notice Inclusive daily execution window, seconds since 00:00 UTC
    uint32 public immutable ENABLED_DAY_SPAN_START;
    uint32 public immutable ENABLED_DAY_SPAN_END;

    /// @dev One `Agent.forward` call of the proposal
    struct AgentCall {
        string description;
        VoteItem[] actions;
    }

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
        STAKING_MODULES_UPGRADE =
            address(SRPhase2StakingModulesChecks(template.STAKING_MODULES_CHECKS()).STAKING_MODULES_UPGRADE());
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
    function getVotingVoteItems() public view override returns (VoteItem[] memory) {
        SRPhase2UpgradeConfig config = SRPhase2UpgradeConfig(CONFIG);
        address easyTrack = config.EASY_TRACK();

        VoteItems.List memory list = VoteItems.create(VOTING_ITEMS_COUNT);
        list.removeEasyTrackFactory(
            easyTrack,
            VoteItems.Named(
                "the CuratedSubmitExitRequestHashes factory", config.CURATED_SUBMIT_EXIT_REQUEST_HASHES_FACTORY()
            )
        );
        list.removeEasyTrackFactory(
            easyTrack,
            VoteItems.Named(
                "the SDVTSubmitExitRequestHashes factory", config.SDVT_SUBMIT_EXIT_REQUEST_HASHES_FACTORY()
            )
        );
        return list.done().number("", 2);
    }

    /// @notice The calls of the Dual Governance proposal.
    function getVoteItems() public view override returns (VoteItem[] memory) {
        SRPhase2UpgradeConfig config = SRPhase2UpgradeConfig(CONFIG);
        AgentCall[] memory agentCalls = _getAgentCalls(config);

        VoteItems.List memory list = VoteItems.create(DG_ITEMS_COUNT);
        for (uint256 i = 0; i < agentCalls.length; ++i) {
            list.addForward(agentCalls[i].description, AGENT, agentCalls[i].actions);
        }
        list.replaceTiebreakerBlocker(address(DUAL_GOVERNANCE), _oldGateway(config), _newGateway(config));
        VoteItem[] memory finish = new VoteItem[](1);
        finish[0].call = ScriptCall({to: TEMPLATE, data: abi.encodeCall(UpgradeTemplateBase.finishUpgrade, ())});
        list.addForward("Call SRPhase2UpgradeTemplate.finishUpgrade", AGENT, finish);
        list.addDayTimeWindow(TIME_CONSTRAINTS, ENABLED_DAY_SPAN_START, ENABLED_DAY_SPAN_END);
        return list.done().number("1.", 1);
    }

    /// @notice The Agent actions one by one, in the order of the proposal: `1.N.M` is action `M` of its call `1.N`.
    /// @dev `finishUpgrade` is not here: it is the only action of its own call.
    function getVoteItemsRaw() external view returns (VoteItem[] memory items) {
        AgentCall[] memory agentCalls = _getAgentCalls(SRPhase2UpgradeConfig(CONFIG));

        uint256 count = 0;
        for (uint256 i = 0; i < agentCalls.length; ++i) {
            count += agentCalls[i].actions.length;
        }

        items = new VoteItem[](count);
        uint256 index = 0;
        for (uint256 i = 0; i < agentCalls.length; ++i) {
            VoteItem[] memory actions =
                agentCalls[i].actions.number(string.concat("1.", Strings.toString(i + 1), "."), 1);
            for (uint256 j = 0; j < actions.length; ++j) {
                items[index++] = actions[j];
            }
        }
    }

    function _getAgentCalls(SRPhase2UpgradeConfig config) private view returns (AgentCall[] memory calls) {
        calls = new AgentCall[](AGENT_CALLS_COUNT);
        calls[0] = AgentCall({
            description: "Upgrade the core contracts, switch to the new DepositSecurityModule and OracleReportSanityChecker, and move triggerable withdrawals to the new gateway and bus",
            actions: _getContractsActions(config)
        });
        calls[1] = AgentCall({
            description: "Move the oracles and Accounting to the new report rules, upgrade the WithdrawalQueueERC721, and switch consolidations inside CMv2 to the ConsolidationController",
            actions: _getOraclesActions(config)
        });
        SRPhase2StakingModulesUpgrade modules = SRPhase2StakingModulesUpgrade(STAKING_MODULES_UPGRADE);
        calls[2] = AgentCall({
            description: "Upgrade CSM and replace its Verifier and Ejector",
            actions: modules.getVoteItems(modules.CSM())
        });
        calls[3] = AgentCall({
            description: "Upgrade CSM 0x02 and replace its Verifier and Ejector",
            actions: modules.getVoteItems(modules.CSM0X02())
        });
        calls[4] = AgentCall({
            description: "Upgrade CMv2 and replace its Verifier and Ejector",
            actions: modules.getVoteItems(modules.CMV2())
        });
    }

    /// @dev Starts the upgrade, switches the contracts and sets up the new gateway and the bus.
    function _getContractsActions(SRPhase2UpgradeConfig config) private view returns (VoteItem[] memory) {
        VoteItems.List memory list = VoteItems.create(CONTRACTS_ACTIONS_COUNT);
        VoteItems.Named memory stakingRouter = VoteItems.Named("the StakingRouter", config.STAKING_ROUTER());
        VoteItems.Named memory withdrawalsOracle = _withdrawalsOracle(config);
        VoteItems.Named memory oldGateway = _oldGateway(config);
        VoteItems.Named memory newGateway = _newGateway(config);

        list.add(
            "Call SRPhase2UpgradeTemplate.startUpgrade",
            TEMPLATE,
            abi.encodeCall(UpgradeTemplateBase.startUpgrade, ())
        );

        // --- Implementations behind proxies ---
        // The locator goes first, so every contract resolving the gateway or the bus through it sees the
        // new address book in the same transaction.
        list.upgradeTo(
            VoteItems.Named(
                "the LidoLocator, which lists the new DepositSecurityModule, OracleReportSanityChecker, TriggerableWithdrawalsGateway and TriggerableWithdrawalsBus",
                config.LOCATOR()
            ),
            config.NEW_LOCATOR_IMPLEMENTATION()
        );
        // Plain upgradeTo: removing the exit hooks leaves the storage layout untouched, nothing to finalize.
        list.upgradeTo(stakingRouter, config.NEW_STAKING_ROUTER_IMPL());
        // `StakingRouter.topUp` needs the new module implementations, whose allocateDeposits takes no public keys
        // (LIP-44). They come later in the same transaction.

        // --- DepositSecurityModule: the locator already lists the new DSM, so it takes the unvetting role ---
        list.revokeRole(
            "STAKING_MODULE_UNVETTING_ROLE",
            stakingRouter,
            VoteItems.Named("the old DepositSecurityModule", config.OLD_DEPOSIT_SECURITY_MODULE())
        );
        list.grantRole(
            "STAKING_MODULE_UNVETTING_ROLE",
            stakingRouter,
            VoteItems.Named("the new DepositSecurityModule", config.NEW_DEPOSIT_SECURITY_MODULE())
        );

        // LIP-38 allows partial withdrawals for CMv2 only; the upgrade leaves the flag false for every module.
        list.add(
            "Allow partial withdrawals for the CMv2 staking module",
            stakingRouter.addr,
            abi.encodeCall(
                IStakingRouter.setStakingModulePartialWithdrawalsAllowed, (config.CMV2_STAKING_MODULE_ID(), true)
            )
        );

        // Empty setupCalldata: only the TRIGGERABLE_WITHDRAWALS_GATEWAY immutable changes, nothing to finalize.
        // The vault sits behind an Aragon style proxy, not an OssifiableProxy.
        list.add(
            "Upgrade the implementation of the WithdrawalVault",
            config.WITHDRAWAL_VAULT(),
            abi.encodeCall(IWithdrawalsManagerProxy.proxy_upgradeTo, (config.NEW_WITHDRAWAL_VAULT_IMPL(), ""))
        );

        // The v4 finalizer switches the report format, so it sets the new consensus version in the same call.
        // The new implementation publishes to the bus through the upgraded locator.
        list.upgradeToAndCall(
            VoteItems.Named("the WithdrawalsOracle (former ValidatorsExitBusOracle)", withdrawalsOracle.addr),
            config.NEW_WITHDRAWALS_ORACLE_IMPL(),
            "finalizeUpgrade_v4",
            abi.encodeCall(IWithdrawalsOracle.finalizeUpgrade_v4, (config.WITHDRAWALS_ORACLE_CONSENSUS_VERSION()))
        );

        // --- StakingRouter roles of the removed exit hooks ---
        list.revokeRole("REPORT_VALIDATOR_EXIT_TRIGGERED_ROLE", stakingRouter, oldGateway);
        list.revokeRole(
            "REPORT_VALIDATOR_EXITING_STATUS_ROLE",
            stakingRouter,
            VoteItems.Named("the ValidatorExitDelayVerifier", config.VALIDATOR_EXIT_DELAY_VERIFIER())
        );

        // --- New TriggerableWithdrawalsGateway ---
        // DEFAULT_ADMIN_ROLE needs no item because the gateway is deployed with the Agent as its admin.
        {
            VoteItems.Named memory resealManager = VoteItems.Named("the ResealManager", config.RESEAL_MANAGER());
            list.grantRole(
                "PAUSE_ROLE", newGateway, VoteItems.Named("the CircuitBreaker", config.CIRCUIT_BREAKER())
            );
            list.grantRole("PAUSE_ROLE", newGateway, resealManager);
            list.grantRole("RESUME_ROLE", newGateway, resealManager);
            list.grantRole("TW_EXIT_LIMIT_MANAGER_ROLE", newGateway, _agent());
        }

        // A consumer without limits cannot submit requests, so these items also decide who may call the gateway.
        // The config holds exactly these four consumers in this order.
        {
            GatewayConsumerLimits[] memory consumers = config.getGatewayConsumers();
            _addConsumerLimits(list, newGateway.addr, "the TriggerableWithdrawalsBus", consumers[0]);
            // The new ejectors, which the module upgrades wire in. The live ones call triggerFullWithdrawals, which
            // the new gateway lacks.
            _addConsumerLimits(list, newGateway.addr, "the new CSM Ejector", consumers[1]);
            _addConsumerLimits(list, newGateway.addr, "the new CSM 0x02 Ejector", consumers[2]);
            _addConsumerLimits(list, newGateway.addr, "the new CMv2 Ejector", consumers[3]);
        }

        {
            address circuitBreaker = config.CIRCUIT_BREAKER();
            list.registerPauser(circuitBreaker, newGateway, config.CIRCUIT_BREAKER_COMMITTEE());
            list.unregisterPauser(circuitBreaker, oldGateway);
            // The new StakingRouter accepts top-ups only from the DSM. The same item works where the TopUpGateway
            // was never registered.
            list.unregisterPauser(circuitBreaker, VoteItems.Named("the TopUpGateway", config.TOP_UP_GATEWAY()));
        }

        // --- TriggerableWithdrawalsBus ---
        list.grantRole(
            "ADD_WITHDRAWAL_INTENTS_ROLE",
            VoteItems.Named("the TriggerableWithdrawalsBus", config.TRIGGERABLE_WITHDRAWALS_BUS()),
            withdrawalsOracle
        );

        return list.done();
    }

    /// @dev Moves the oracles, Accounting, the WithdrawalQueueERC721 and the consolidations to the new rules.
    function _getOraclesActions(SRPhase2UpgradeConfig config) private view returns (VoteItem[] memory) {
        VoteItems.List memory list = VoteItems.create(ORACLES_ACTIONS_COUNT);

        // --- WithdrawalsOracle: the exit request hash delivery is removed ---
        // The grant stays in the proxy storage, so the revoke does not depend on the WithdrawalsOracle implementation.
        list.revokeRole(
            "SUBMIT_REPORT_HASH_ROLE",
            _withdrawalsOracle(config),
            VoteItems.Named("the Easy Track EVMScriptExecutor", config.EASY_TRACK_EVM_SCRIPT_EXECUTOR())
        );

        // --- LIP-39: the locator already lists the replacement OracleReportSanityChecker ---
        // The checker carries the LIP-38 sanity limit from its constructor. The new Accounting calls the new checker
        // interface, and the AccountingOracle moves to the consensus version of the new report rules.
        list.upgradeTo(VoteItems.Named("Accounting", config.ACCOUNTING()), config.NEW_ACCOUNTING_IMPL());

        // Nobody holds the setter roles below, or the holder keeps its own grant: the Agent holds them only within
        // this vote.
        list.addWithTemporaryRole(
            "MANAGE_CONSENSUS_VERSION_ROLE",
            VoteItems.Named("the AccountingOracle", config.ACCOUNTING_ORACLE()),
            _agent(),
            "Set the consensus version of the AccountingOracle",
            abi.encodeCall(IAccountingOracle.setConsensusVersion, (config.ACCOUNTING_ORACLE_CONSENSUS_VERSION()))
        );
        // 9 reports a day of at most MAX_REQUESTS_PER_REPORT records. The new frame starts at the start of the current
        // one, so the current reference slot stays or moves forward.
        list.addWithTemporaryRole(
            "MANAGE_FRAME_CONFIG_ROLE",
            VoteItems.Named("the WithdrawalsOracle HashConsensus", config.WITHDRAWALS_ORACLE_HASH_CONSENSUS()),
            _agent(),
            "Set the frame config of the WithdrawalsOracle HashConsensus",
            abi.encodeCall(
                IHashConsensus.setFrameConfig,
                (config.WITHDRAWALS_ORACLE_EPOCHS_PER_FRAME(), config.WITHDRAWALS_ORACLE_FAST_LANE_LENGTH_SLOTS())
            )
        );
        // The key of the new oracle algorithm
        list.addWithTemporaryRole(
            "CONFIG_MANAGER_ROLE",
            VoteItems.Named("the OracleDaemonConfig", config.ORACLE_DAEMON_CONFIG()),
            _agent(),
            "Set EXIT_ITERATION_CHUNK on the OracleDaemonConfig",
            abi.encodeCall(IOracleDaemonConfig.set, (EXIT_ITERATION_CHUNK, config.getExitIterationChunk()))
        );

        // --- ConsolidationController (LIP-42): intra-module consolidations for CMv2 ---
        // The CMC already holds REMOVE_ROLE on the bus, so it removes pending batches of the controller there.
        VoteItems.Named memory consolidationBus =
            VoteItems.Named("the ConsolidationBus", config.CONSOLIDATION_BUS());
        {
            VoteItems.Named memory controller =
                VoteItems.Named("the ConsolidationController", config.CONSOLIDATION_CONTROLLER());
            VoteItems.Named memory committee =
                VoteItems.Named("the Curated Module Committee", config.CURATED_MODULE_COMMITTEE());
            list.grantRole("PUBLISH_ROLE", consolidationBus, controller);
            list.grantRole("ALLOW_OPERATOR_ROLE", controller, committee);
            list.grantRole("DISALLOW_OPERATOR_ROLE", controller, committee);
        }

        // --- WithdrawalQueueERC721 (LIP-45): one finalization batch per report period, priced exactly ---
        // Plain upgradeTo: the storage layout and the contract version stay the same, nothing to finalize.
        list.upgradeTo(
            VoteItems.Named("the WithdrawalQueueERC721", config.WITHDRAWAL_QUEUE()), config.NEW_WITHDRAWAL_QUEUE_IMPL()
        );

        // --- CMv2 to CMv2 ConsolidationMigrator: the ConsolidationController replaces it (LIP-42) ---
        // The CMv1 to CMv2 migrator stays a publisher. Batches already in the bus stay executable.
        list.revokeRole(
            "PUBLISH_ROLE",
            consolidationBus,
            VoteItems.Named("the CMv2 to CMv2 ConsolidationMigrator", config.CONSOLIDATION_MIGRATOR_CMV2())
        );

        return list.done();
    }

    function _addConsumerLimits(
        VoteItems.List memory list,
        address gateway,
        string memory consumerName,
        GatewayConsumerLimits memory limits
    ) private pure {
        list.add(
            string.concat("Set the limits of ", consumerName, " on the new TriggerableWithdrawalsGateway"),
            gateway,
            abi.encodeCall(
                ITriggerableWithdrawalsGateway.setConsumerLimits, (limits.consumer, limits.pwrLimit, limits.fwrLimit)
            )
        );
    }

    //
    // Contracts named in several items
    //

    function _agent() private view returns (VoteItems.Named memory) {
        return VoteItems.Named("the Agent", AGENT);
    }

    function _oldGateway(SRPhase2UpgradeConfig config) private view returns (VoteItems.Named memory) {
        return
            VoteItems.Named("the old TriggerableWithdrawalsGateway", config.OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY());
    }

    function _newGateway(SRPhase2UpgradeConfig config) private view returns (VoteItems.Named memory) {
        return
            VoteItems.Named("the new TriggerableWithdrawalsGateway", config.NEW_TRIGGERABLE_WITHDRAWALS_GATEWAY());
    }

    function _withdrawalsOracle(SRPhase2UpgradeConfig config) private view returns (VoteItems.Named memory) {
        return VoteItems.Named("the WithdrawalsOracle", config.WITHDRAWALS_ORACLE());
    }
}
