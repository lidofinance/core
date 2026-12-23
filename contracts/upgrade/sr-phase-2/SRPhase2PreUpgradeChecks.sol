// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {IAccessControlEnumerable} from "@openzeppelin/contracts-v5.2/access/extensions/IAccessControlEnumerable.sol";

import {ICircuitBreaker} from "contracts/common/interfaces/ICircuitBreaker.sol";
import {ILidoLocator} from "contracts/common/interfaces/ILidoLocator.sol";
import {IOssifiableProxy} from "contracts/common/interfaces/IOssifiableProxy.sol";
import {IPausableUntil} from "contracts/common/interfaces/IPausableUntil.sol";

import {SRPhase2UpgradeChecksBase} from "./SRPhase2UpgradeChecksBase.sol";
import {SRPhase2UpgradeConfig} from "./SRPhase2UpgradeConfig.sol";
import {
    GatewayConsumerLimits,
    IActiveRebalancingConfigManager,
    IDepositSecurityModule,
    IConsolidationController,
    IEjector,
    ILidoLocatorWithTopUpGateway,
    IStakingRouter,
    ITriggerableWithdrawalsBus,
    ITriggerableWithdrawalsGateway,
    IWithdrawalsOracle,
    IWithdrawalQueueERC721,
    IWithdrawalVault
} from "./SRPhase2UpgradeTypes.sol";

/// @title SRPhase2PreUpgradeChecks
/// @notice State the SR phase 2 (LIP-38) upgrade expects before its first action.
contract SRPhase2PreUpgradeChecks is SRPhase2UpgradeChecksBase {
    error LocatorChangedBeyondUpgrade();
    error InvalidActiveRebalancingBounds();

    function validate(SRPhase2UpgradeConfig config) external view {
        address agent = config.AGENT();
        address locatorAddr = config.LOCATOR();
        address oldGateway = config.OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY();
        address newGateway = config.NEW_TRIGGERABLE_WITHDRAWALS_GATEWAY();
        address bus = config.TRIGGERABLE_WITHDRAWALS_BUS();

        // These checks skip what the post-upgrade checks verify in the same transaction and what makes a vote item
        // revert by itself: the chain id (the template constructor), proxy admins and contract versions (the
        // upgrade calls), and the end-state roles, pausers, limits and tiebreaker blockers.

        // --- Locator ---
        IOssifiableProxy locatorProxy = IOssifiableProxy(locatorAddr);
        _assertAddress(
            "locator-implementation", locatorProxy.proxy__getImplementation(), config.OLD_LOCATOR_IMPLEMENTATION()
        );

        // The old gateway, verifier and DSM are tied to the live state by the post-upgrade role checks: a wrong
        // address in the config leaves the real holder in place. The TopUpGateway and the sanity checker have no
        // such end state, so the live locator ties them here.
        ILidoLocator locator = ILidoLocator(locatorAddr);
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
        // Its sanity checker and WithdrawalsOracle are checked after the upgrade, through the locator.
        ILidoLocator candidate = ILidoLocator(config.NEW_LOCATOR_IMPLEMENTATION());
        _assertAddress("candidate-gateway", candidate.triggerableWithdrawalsGateway(), newGateway);
        _assertAddress("candidate-bus", candidate.triggerableWithdrawalsBus(), bus);
        _assertAddress("candidate-dsm", candidate.depositSecurityModule(), config.NEW_DEPOSIT_SECURITY_MODULE());
        if (_locatorHashOfUnchangedMembers(locator) != _locatorHashOfUnchangedMembers(candidate)) {
            revert LocatorChangedBeyondUpgrade();
        }

        // --- Proxies that get a new implementation ---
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

        // The queue holds the wstETH token in an immutable and reads stETH from it
        _assertAddress(
            "new-wq-impl-wsteth",
            IWithdrawalQueueERC721(config.NEW_WITHDRAWAL_QUEUE_IMPL()).WSTETH(),
            locator.wstETH()
        );

        // The WithdrawalsOracle candidate keeps the chain spec of the live oracle, carries the configured record cap
        // and reads the live locator
        IWithdrawalsOracle withdrawalsOracle = IWithdrawalsOracle(config.WITHDRAWALS_ORACLE());
        IWithdrawalsOracle candidateWithdrawalsOracle = IWithdrawalsOracle(config.NEW_WITHDRAWALS_ORACLE_IMPL());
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

        // --- Deposit security module: the new one is a copy of the old one ---
        _assertDepositSecurityModules(config);

        // --- Replaced routes: the switch must not lift a pause ---
        _assertReplacedRoutesNotPaused(config);

        // --- Old gateway: the limit manager and the CircuitBreaker pauser move to the new one ---
        _assertSingleRoleHolder(
            "old-gateway-limit-manager", IAccessControlEnumerable(oldGateway), TW_EXIT_LIMIT_MANAGER_ROLE, agent
        );
        _assertAddress(
            "old-gateway-pauser",
            ICircuitBreaker(config.CIRCUIT_BREAKER()).getPauser(oldGateway),
            config.CIRCUIT_BREAKER_COMMITTEE()
        );

        // --- New gateway: bound to the locator and not paused ---
        ITriggerableWithdrawalsGateway gateway = ITriggerableWithdrawalsGateway(newGateway);
        _assertAddress("new-gateway-locator", gateway.LOCATOR(), locatorAddr);
        if (gateway.isPaused()) revert InvalidFlag("new-gateway-paused", newGateway);

        // --- Bus: initialized behind a proxy owned by the Agent and empty ---
        _assertAddress("bus-proxy-admin", IOssifiableProxy(bus).proxy__getAdmin(), agent);
        _assertAddress("bus-locator", ITriggerableWithdrawalsBus(bus).LOCATOR(), locatorAddr);
        _assertUint("bus-queue", ITriggerableWithdrawalsBus(bus).unprocessedIntentsCount(), 0);

        IAccessControlEnumerable busAcl = IAccessControlEnumerable(bus);
        _assertSingleRoleHolder("bus-admin", busAcl, DEFAULT_ADMIN_ROLE, agent);

        // --- ActiveRebalancingConfigManager: the CMC is its manager, and it has the agreed bounds ---
        // The vote gives it CONFIG_MANAGER_ROLE, so its bounds are the only limits on the CMC. The manager and the
        // bounds are immutable, so the vote grants no role on it.
        IActiveRebalancingConfigManager rebalancingManager =
            IActiveRebalancingConfigManager(config.ACTIVE_REBALANCING_CONFIG_MANAGER());
        _assertAddress("ar-manager-manager", rebalancingManager.MANAGER(), config.CURATED_MODULE_COMMITTEE());
        _assertAddress("ar-manager-daemon-config", rebalancingManager.ORACLE_DAEMON_CONFIG(), config.ORACLE_DAEMON_CONFIG());
        if (keccak256(abi.encode(rebalancingManager.getBounds())) != keccak256(abi.encode(config.getActiveRebalancingBounds()))) {
            revert InvalidActiveRebalancingBounds();
        }

        _assertConsolidationController(config);
    }

    /// @dev The controller has the Agent as its only admin, is bound to the CMv2 module and the bus, and has no
    ///      operator role granted yet. The Agent can grant it PUBLISH_ROLE on the bus, and the CMC
    ///      removes pending batches of the controller through its own REMOVE_ROLE there.
    function _assertConsolidationController(SRPhase2UpgradeConfig config) private view {
        address agent = config.AGENT();
        address controller = config.CONSOLIDATION_CONTROLLER();
        address consolidationBus = config.CONSOLIDATION_BUS();

        _assertAddress(
            "cons-controller-staking-router", IConsolidationController(controller).getStakingRouter(), config.STAKING_ROUTER()
        );
        _assertAddress("cons-controller-bus", IConsolidationController(controller).getConsolidationBus(), consolidationBus);
        _assertUint("cons-controller-module-id", IConsolidationController(controller).moduleId(), config.CMV2_STAKING_MODULE_ID());

        IAccessControlEnumerable controllerAcl = IAccessControlEnumerable(controller);
        _assertSingleRoleHolder("cons-controller-admin", controllerAcl, DEFAULT_ADMIN_ROLE, agent);
        _assertUint("cons-controller-allow-members", controllerAcl.getRoleMemberCount(ALLOW_OPERATOR_ROLE), 0);
        _assertUint("cons-controller-disallow-members", controllerAcl.getRoleMemberCount(DISALLOW_OPERATOR_ROLE), 0);

        IAccessControlEnumerable busAcl = IAccessControlEnumerable(consolidationBus);
        if (!busAcl.hasRole(DEFAULT_ADMIN_ROLE, agent)) revert InvalidFlag("cons-bus-admin", agent);
        if (busAcl.hasRole(PUBLISH_ROLE, controller)) revert InvalidFlag("cons-bus-controller-publisher", controller);
        // Revoking a role that the account does not hold changes nothing, so a wrong address must fail here
        address cmv2Migrator = config.CONSOLIDATION_MIGRATOR_CMV2();
        if (!busAcl.hasRole(PUBLISH_ROLE, cmv2Migrator)) revert InvalidFlag("cons-bus-cmv2-migrator", cmv2Migrator);
        if (!busAcl.hasRole(REMOVE_ROLE, config.CURATED_MODULE_COMMITTEE())) {
            revert InvalidFlag("cons-bus-remover", config.CURATED_MODULE_COMMITTEE());
        }
    }

    /// @dev The new DSM is a copy of the old one: the same guardians, quorum and parameters, the top-up depositor
    ///      of the config, the Agent as its owner, and not paused. The depositor of the config is the only account
    ///      that tops up through the TopUpGateway today. A pause of the old DSM must not be lifted by the switch,
    ///      so the vote reverts while the old DSM is paused. The switch must not shorten the deposit interval of
    ///      the old DSM either: the new DSM starts its own clock at its deployment, so the vote reverts while the
    ///      interval after the last deposit through the old DSM runs for any staking module.
    function _assertDepositSecurityModules(SRPhase2UpgradeConfig config) internal view {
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

        uint256[] memory moduleIds = IStakingRouter(config.STAKING_ROUTER()).getStakingModuleIds();
        for (uint256 i = 0; i < moduleIds.length; ++i) {
            if (!oldDsm.isMinDepositDistancePassed(moduleIds[i])) {
                revert InvalidFlag("old-dsm-deposit-distance", address(oldDsm));
            }
        }
    }

    /// @dev The vote moves triggerable withdrawals from the old gateway to the new one, and top-ups from the
    ///      TopUpGateway to the new DSM. Both new routes start unpaused, so the switch would lift an active pause
    ///      of the old ones. The vote reverts while either of them is paused, as it does while the old DSM is paused.
    function _assertReplacedRoutesNotPaused(SRPhase2UpgradeConfig config) internal view {
        address oldGateway = config.OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY();
        if (IPausableUntil(oldGateway).isPaused()) revert InvalidFlag("old-gateway-paused", oldGateway);

        address topUpGateway = config.TOP_UP_GATEWAY();
        if (IPausableUntil(topUpGateway).isPaused()) revert InvalidFlag("top-up-gateway-paused", topUpGateway);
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

    function _hashAddress(bytes32 previousHash, address value) private pure returns (bytes32) {
        return keccak256(abi.encode(previousHash, value));
    }
}
