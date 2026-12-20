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
    GatewayConsumerLimits,
    IActiveRebalancingConfigManager,
    IDepositSecurityModule,
    IEjector,
    ILidoLocatorWithTopUpGateway,
    ILidoLocatorWithVerifier,
    IStakingRouter,
    ITriggerableWithdrawalsBus,
    ITriggerableWithdrawalsGateway,
    IWithdrawalsOracle,
    IWithdrawalsManagerProxy,
    IWithdrawalVault
} from "./SRPhase2UpgradeTypes.sol";

/// @title SRPhase2PreUpgradeChecks
/// @notice State the SR phase 2 (LIP-38) upgrade expects before its first action.
contract SRPhase2PreUpgradeChecks is SRPhase2UpgradeChecksBase {
    error LocatorChangedBeyondUpgrade();
    error ConsumerLimitsAlreadySet(address consumer);
    error InvalidActiveRebalancingBounds();

    function validate(SRPhase2UpgradeConfig config) external view {
        address agent = config.AGENT();
        address locatorAddr = config.LOCATOR();
        address oldGateway = config.OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY();
        address newGateway = config.NEW_TRIGGERABLE_WITHDRAWALS_GATEWAY();
        address bus = config.TRIGGERABLE_WITHDRAWALS_BUS();
        address verifier = config.VALIDATOR_EXIT_DELAY_VERIFIER();

        if (block.chainid != config.CHAIN_ID()) revert InvalidChainId(block.chainid, config.CHAIN_ID());

        // --- Locator ---
        IOssifiableProxy locatorProxy = IOssifiableProxy(locatorAddr);
        _assertAddress(
            "locator-implementation", locatorProxy.proxy__getImplementation(), config.OLD_LOCATOR_IMPLEMENTATION()
        );
        _assertAddress("locator-admin", locatorProxy.proxy__getAdmin(), config.LOCATOR_ADMIN());

        ILidoLocator locator = ILidoLocator(locatorAddr);
        _assertAddress("locator-gateway", locator.triggerableWithdrawalsGateway(), oldGateway);
        _assertAddress("locator-verifier", ILidoLocatorWithVerifier(locatorAddr).validatorExitDelayVerifier(), verifier);
        _assertAddress("locator-dsm", locator.depositSecurityModule(), config.OLD_DEPOSIT_SECURITY_MODULE());
        _assertAddress(
            "locator-top-up-gateway", ILidoLocatorWithTopUpGateway(locatorAddr).topUpGateway(), config.TOP_UP_GATEWAY()
        );
        _assertUnchangedLocatorMembers(config, locator);
        // LIP-38 carries the holders of the renamed role over. The replacement checker grants it to nobody,
        // which is right only while the live checker has no holder of the old role.
        {
            address oldChecker = config.OLD_ORACLE_REPORT_SANITY_CHECKER();
            _assertAddress("locator-sanity-checker", locator.oracleReportSanityChecker(), oldChecker);
            _assertUint(
                "old-checker-withdrawal-role",
                IAccessControlEnumerable(oldChecker).getRoleMemberCount(MAX_BALANCE_EXIT_REQUESTED_PER_REPORT_IN_ETH_ROLE),
                0
            );
        }

        // The candidate implementation differs from the live one only in the members this upgrade replaces.
        // Its sanity checker is checked after the upgrade only: the pre-upgrade checks have no room left.
        ILidoLocator candidate = ILidoLocator(config.NEW_LOCATOR_IMPLEMENTATION());
        _assertAddress("candidate-gateway", candidate.triggerableWithdrawalsGateway(), newGateway);
        _assertAddress("candidate-bus", candidate.triggerableWithdrawalsBus(), bus);
        _assertAddress("candidate-withdrawals-oracle", candidate.withdrawalsOracle(), config.WITHDRAWALS_ORACLE());
        _assertAddress("candidate-dsm", candidate.depositSecurityModule(), config.NEW_DEPOSIT_SECURITY_MODULE());
        if (_locatorHashOfUnchangedMembers(locator) != _locatorHashOfUnchangedMembers(candidate)) {
            revert LocatorChangedBeyondUpgrade();
        }

        // --- Proxies that get a new implementation ---
        _assertNotYetUpgraded(
            "staking-router",
            IOssifiableProxy(config.STAKING_ROUTER()).proxy__getImplementation(),
            config.NEW_STAKING_ROUTER_IMPL()
        );
        _assertUint(
            "staking-router-version",
            IStakingRouter(config.STAKING_ROUTER()).getContractVersion(),
            STAKING_ROUTER_CONTRACT_VERSION
        );
        _assertNotYetUpgraded(
            "withdrawal-vault",
            IWithdrawalsManagerProxy(config.WITHDRAWAL_VAULT()).implementation(),
            config.NEW_WITHDRAWAL_VAULT_IMPL()
        );
        _assertAddress("withdrawal-vault-admin", IWithdrawalsManagerProxy(config.WITHDRAWAL_VAULT()).proxy_getAdmin(), agent);
        // The vault holds both gateways in immutables: only the triggerable withdrawals one may change.
        _assertAddress(
            "new-wv-impl-tw-gateway",
            IWithdrawalVault(config.NEW_WITHDRAWAL_VAULT_IMPL()).TRIGGERABLE_WITHDRAWALS_GATEWAY(),
            newGateway
        );
        _assertAddress(
            "new-wv-impl-cons-gateway",
            IWithdrawalVault(config.NEW_WITHDRAWAL_VAULT_IMPL()).CONSOLIDATION_GATEWAY(),
            locator.consolidationGateway()
        );

        // The WithdrawalsOracle candidate keeps the chain spec of the live oracle, carries the configured record cap
        // and reads the live locator
        IWithdrawalsOracle withdrawalsOracle = IWithdrawalsOracle(config.WITHDRAWALS_ORACLE());
        IWithdrawalsOracle candidateWithdrawalsOracle = IWithdrawalsOracle(config.NEW_WITHDRAWALS_ORACLE_IMPL());
        _assertNotYetUpgraded(
            "wo",
            IOssifiableProxy(address(withdrawalsOracle)).proxy__getImplementation(),
            address(candidateWithdrawalsOracle)
        );
        _assertAddress("wo-admin", IOssifiableProxy(address(withdrawalsOracle)).proxy__getAdmin(), agent);
        _assertUint("wo-version", withdrawalsOracle.getContractVersion(), WITHDRAWALS_ORACLE_PREVIOUS_CONTRACT_VERSION);
        _assertUint(
            "wo-candidate-seconds-per-slot",
            candidateWithdrawalsOracle.SECONDS_PER_SLOT(),
            withdrawalsOracle.SECONDS_PER_SLOT()
        );
        _assertUint(
            "wo-candidate-genesis-time", candidateWithdrawalsOracle.GENESIS_TIME(), withdrawalsOracle.GENESIS_TIME()
        );
        _assertUint(
            "wo-candidate-max-requests",
            candidateWithdrawalsOracle.MAX_REQUESTS_PER_REPORT(),
            config.WITHDRAWALS_ORACLE_MAX_REQUESTS_PER_REPORT()
        );
        _assertAddress("wo-candidate-locator", candidateWithdrawalsOracle.LOCATOR(), locatorAddr);

        // The module id allowed partial withdrawals belongs to the CMv2 ejector, consumer 3 of the config
        GatewayConsumerLimits[] memory consumers = config.getGatewayConsumers();
        _assertAddress(
            "cmv2-module",
            IStakingRouter(config.STAKING_ROUTER()).getStakingModule(config.CMV2_STAKING_MODULE_ID()).stakingModuleAddress,
            IEjector(consumers[3].consumer).MODULE()
        );

        // --- StakingRouter roles removed with the exit hooks ---
        IAccessControlEnumerable stakingRouter = IAccessControlEnumerable(config.STAKING_ROUTER());
        _assertSingleRoleHolder("sr-exit-triggered-role", stakingRouter, REPORT_VALIDATOR_EXIT_TRIGGERED_ROLE, oldGateway);
        _assertSingleRoleHolder("sr-exiting-status-role", stakingRouter, REPORT_VALIDATOR_EXITING_STATUS_ROLE, verifier);

        // --- Deposit security module: the vote moves the unvetting role from the old DSM to the new one ---
        _assertSingleRoleHolder(
            "sr-unvetting-role", stakingRouter, STAKING_MODULE_UNVETTING_ROLE, config.OLD_DEPOSIT_SECURITY_MODULE()
        );
        _assertDepositSecurityModules(config);

        // --- Old gateway: the limit manager and the CircuitBreaker pauser move to the new one ---
        _assertSingleRoleHolder(
            "old-gateway-limit-manager", IAccessControlEnumerable(oldGateway), TW_EXIT_LIMIT_MANAGER_ROLE, agent
        );
        _assertAddress(
            "old-gateway-pauser",
            ICircuitBreaker(config.CIRCUIT_BREAKER()).getPauser(oldGateway),
            config.CIRCUIT_BREAKER_COMMITTEE()
        );

        // --- New gateway: deployed with the Agent as its admin and no other role granted yet ---
        ITriggerableWithdrawalsGateway gateway = ITriggerableWithdrawalsGateway(newGateway);
        _assertAddress("new-gateway-locator", gateway.LOCATOR(), locatorAddr);
        if (gateway.isPaused()) revert InvalidFlag("new-gateway-paused", newGateway);

        IAccessControlEnumerable gatewayAcl = IAccessControlEnumerable(newGateway);
        _assertSingleRoleHolder("new-gateway-admin", gatewayAcl, DEFAULT_ADMIN_ROLE, agent);
        _assertUint("new-gateway-pause-members", gatewayAcl.getRoleMemberCount(PAUSE_ROLE), 0);
        _assertUint("new-gateway-resume-members", gatewayAcl.getRoleMemberCount(RESUME_ROLE), 0);
        _assertUint("new-gateway-limit-members", gatewayAcl.getRoleMemberCount(TW_EXIT_LIMIT_MANAGER_ROLE), 0);
        _assertAddress("new-gateway-pauser", ICircuitBreaker(config.CIRCUIT_BREAKER()).getPauser(newGateway), address(0));

        // No consumer has limits yet, so each one the vote configures starts with a full quota
        for (uint256 i = 0; i < consumers.length; ++i) {
            (
                ITriggerableWithdrawalsGateway.LimitInfo memory pwrLimit,
                ITriggerableWithdrawalsGateway.LimitInfo memory fwrLimit
            ) = gateway.getConsumerLimitsFullInfo(consumers[i].consumer);
            if (pwrLimit.maxLimit != 0 || fwrLimit.maxLimit != 0) {
                revert ConsumerLimitsAlreadySet(consumers[i].consumer);
            }
        }

        // --- Dual Governance: the old gateway is a tiebreaker sealable withdrawal blocker, the new one is not ---
        _assertTiebreakerBlocker("tiebreaker-old-gateway", config.DUAL_GOVERNANCE(), oldGateway, true);
        _assertTiebreakerBlocker("tiebreaker-new-gateway", config.DUAL_GOVERNANCE(), newGateway, false);

        // --- Bus: initialized behind a proxy owned by the Agent, empty, no publisher yet ---
        _assertAddress("bus-proxy-admin", IOssifiableProxy(bus).proxy__getAdmin(), agent);
        _assertAddress("bus-locator", ITriggerableWithdrawalsBus(bus).LOCATOR(), locatorAddr);
        _assertUint("bus-queue", ITriggerableWithdrawalsBus(bus).unprocessedIntentsCount(), 0);

        IAccessControlEnumerable busAcl = IAccessControlEnumerable(bus);
        _assertSingleRoleHolder("bus-admin", busAcl, DEFAULT_ADMIN_ROLE, agent);
        _assertUint("bus-publisher-members", busAcl.getRoleMemberCount(ADD_WITHDRAWAL_INTENTS_ROLE), 0);
        _assertUint("bus-clear-members", busAcl.getRoleMemberCount(CLEAR_WITHDRAWAL_INTENTS_ROLE), 0);

        // --- ActiveRebalancingConfigManager: the Agent is its admin, it has the agreed bounds and no manager yet ---
        // The vote gives it CONFIG_MANAGER_ROLE, so its bounds are the only limits on the CMC.
        IActiveRebalancingConfigManager rebalancingManager =
            IActiveRebalancingConfigManager(config.ACTIVE_REBALANCING_CONFIG_MANAGER());
        _assertAddress("ar-manager-daemon-config", rebalancingManager.ORACLE_DAEMON_CONFIG(), config.ORACLE_DAEMON_CONFIG());
        if (keccak256(abi.encode(rebalancingManager.getBounds())) != keccak256(abi.encode(config.getActiveRebalancingBounds()))) {
            revert InvalidActiveRebalancingBounds();
        }
        IAccessControlEnumerable rebalancingManagerAcl = IAccessControlEnumerable(address(rebalancingManager));
        _assertSingleRoleHolder("ar-manager-admin", rebalancingManagerAcl, DEFAULT_ADMIN_ROLE, agent);
        _assertUint(
            "ar-manager-members", rebalancingManagerAcl.getRoleMemberCount(ACTIVE_REBALANCING_MANAGER_ROLE), 0
        );

        // The ConsolidationController check is disabled: with it this contract grows above the EIP-170 limit
        // of 24 576 bytes in force on mainnet and hoodi (Osaka). Until it is re-enabled, the state below is not
        // checked: the post-upgrade checks cover only the roles the vote grants. Re-enable it, with
        // the IConsolidationController import, once the limit is raised (EIP-7954 is planned for Glamsterdam).
        // _assertConsolidationController(config);
    }

    // /// @dev The controller is initialized behind a proxy owned by the Agent, bound to the CMv2 module and the bus,
    // ///      and has no operator role granted yet. The Agent can grant it PUBLISH_ROLE on the bus, and the CMC
    // ///      removes pending batches of the controller through its own REMOVE_ROLE there.
    // function _assertConsolidationController(SRPhase2UpgradeConfig config) private view {
    //     address agent = config.AGENT();
    //     address controller = config.CONSOLIDATION_CONTROLLER();
    //     address consolidationBus = config.CONSOLIDATION_BUS();

    //     _assertAddress("cons-controller-proxy-admin", IOssifiableProxy(controller).proxy__getAdmin(), agent);
    //     _assertAddress(
    //         "cons-controller-staking-router", IConsolidationController(controller).getStakingRouter(), config.STAKING_ROUTER()
    //     );
    //     _assertAddress("cons-controller-bus", IConsolidationController(controller).getConsolidationBus(), consolidationBus);
    //     _assertUint("cons-controller-module-id", IConsolidationController(controller).moduleId(), config.CMV2_STAKING_MODULE_ID());

    //     IAccessControlEnumerable controllerAcl = IAccessControlEnumerable(controller);
    //     _assertSingleRoleHolder("cons-controller-admin", controllerAcl, DEFAULT_ADMIN_ROLE, agent);
    //     _assertUint("cons-controller-allow-members", controllerAcl.getRoleMemberCount(ALLOW_OPERATOR_ROLE), 0);
    //     _assertUint("cons-controller-disallow-members", controllerAcl.getRoleMemberCount(DISALLOW_OPERATOR_ROLE), 0);

    //     IAccessControlEnumerable busAcl = IAccessControlEnumerable(consolidationBus);
    //     if (!busAcl.hasRole(DEFAULT_ADMIN_ROLE, agent)) revert InvalidFlag("cons-bus-admin", agent);
    //     if (busAcl.hasRole(PUBLISH_ROLE, controller)) revert InvalidFlag("cons-bus-controller-publisher", controller);
    //     if (!busAcl.hasRole(REMOVE_ROLE, config.CURATED_MODULE_COMMITTEE())) {
    //         revert InvalidFlag("cons-bus-remover", config.CURATED_MODULE_COMMITTEE());
    //     }
    // }

    /// @dev The new DSM is a copy of the old one: the same guardians, quorum and parameters, the top-up depositor
    ///      of the config, the Agent as its owner, and not paused. The depositor of the config is the only account
    ///      that tops up through the TopUpGateway today. A pause of the old DSM must not be lifted by the switch,
    ///      so the vote reverts while the old DSM is paused.
    function _assertDepositSecurityModules(SRPhase2UpgradeConfig config) private view {
        IDepositSecurityModule oldDsm = IDepositSecurityModule(config.OLD_DEPOSIT_SECURITY_MODULE());
        IDepositSecurityModule newDsm = IDepositSecurityModule(config.NEW_DEPOSIT_SECURITY_MODULE());

        _assertUint("new-dsm-version", newDsm.VERSION(), DEPOSIT_SECURITY_MODULE_VERSION);
        _assertAddress("new-dsm-owner", newDsm.getOwner(), config.AGENT());
        _assertAddress("new-dsm-staking-router", newDsm.STAKING_ROUTER(), config.STAKING_ROUTER());
        _assertAddress("new-dsm-deposit-contract", newDsm.DEPOSIT_CONTRACT(), oldDsm.DEPOSIT_CONTRACT());
        _assertAddress("new-dsm-top-up-depositor", newDsm.getTopUpDepositor(), config.TOP_UP_DEPOSITOR());
        _assertSingleRoleHolder(
            "top-up-gateway-depositor",
            IAccessControlEnumerable(config.TOP_UP_GATEWAY()),
            TOP_UP_ROLE,
            config.TOP_UP_DEPOSITOR()
        );
        _assertUint("new-dsm-quorum", newDsm.getGuardianQuorum(), oldDsm.getGuardianQuorum());
        _assertUint(
            "new-dsm-pause-intent",
            newDsm.getPauseIntentValidityPeriodBlocks(),
            oldDsm.getPauseIntentValidityPeriodBlocks()
        );
        _assertUint(
            "new-dsm-max-ops-per-unvet", newDsm.getMaxOperatorsPerUnvetting(), oldDsm.getMaxOperatorsPerUnvetting()
        );

        address[] memory oldGuardians = oldDsm.getGuardians();
        address[] memory newGuardians = newDsm.getGuardians();
        _assertUint("new-dsm-guardians-count", newGuardians.length, oldGuardians.length);
        for (uint256 i = 0; i < oldGuardians.length; ++i) {
            _assertAddress("new-dsm-guardian", newGuardians[i], oldGuardians[i]);
        }

        if (oldDsm.isDepositsPaused()) revert InvalidFlag("old-dsm-paused", address(oldDsm));
        if (newDsm.isDepositsPaused()) revert InvalidFlag("new-dsm-paused", address(newDsm));
    }

    /// @dev Every locator member except the gateway, the bus, the verifier, the DSM and the sanity checker this
    ///      upgrade replaces, and the TopUpGateway it removes.
    function _locatorHashOfUnchangedMembers(ILidoLocator locator) private view returns (bytes32 hash) {
        hash = _hashAddress(hash, locator.accountingOracle());
        hash = _hashAddress(hash, locator.elRewardsVault());
        hash = _hashAddress(hash, locator.lido());
        hash = _hashAddress(hash, locator.burner());
        hash = _hashAddress(hash, locator.stakingRouter());
        hash = _hashAddress(hash, locator.treasury());
        hash = _hashAddress(hash, locator.validatorsExitBusOracle());
        hash = _hashAddress(hash, locator.withdrawalQueue());
        hash = _hashAddress(hash, locator.withdrawalVault());
        hash = _hashAddress(hash, locator.postTokenRebaseReceiver());
        hash = _hashAddress(hash, locator.oracleDaemonConfig());
        hash = _hashAddress(hash, locator.accounting());
        hash = _hashAddress(hash, locator.predepositGuarantee());
        hash = _hashAddress(hash, locator.wstETH());
        hash = _hashAddress(hash, locator.vaultHub());
        hash = _hashAddress(hash, locator.vaultFactory());
        hash = _hashAddress(hash, locator.lazyOracle());
        hash = _hashAddress(hash, locator.operatorGrid());
        hash = _hashAddress(hash, locator.consolidationGateway());
    }

    function _assertNotYetUpgraded(bytes32 field, address current, address newImpl) private pure {
        if (current == newImpl) revert InvalidFlag(field, current);
    }

    function _hashAddress(bytes32 previousHash, address value) private pure returns (bytes32) {
        return keccak256(abi.encode(previousHash, value));
    }
}
