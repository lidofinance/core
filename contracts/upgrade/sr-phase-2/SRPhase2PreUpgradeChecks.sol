// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {IAccessControlEnumerable} from "@openzeppelin/contracts-v5.2/access/extensions/IAccessControlEnumerable.sol";

import {ILidoLocator} from "contracts/common/interfaces/ILidoLocator.sol";
import {IOssifiableProxy} from "contracts/common/interfaces/IOssifiableProxy.sol";
import {IPausableUntil} from "contracts/common/interfaces/IPausableUntil.sol";

import {SRPhase2UpgradeChecksBase} from "./SRPhase2UpgradeChecksBase.sol";
import {SRPhase2UpgradeConfig} from "./SRPhase2UpgradeConfig.sol";
import {
    IAccounting,
    IDepositSecurityModule,
    IConsolidationController,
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
        _assertImplementation("locator-implementation", locatorAddr, config.OLD_LOCATOR_IMPLEMENTATION());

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
            _assertNoRoleHolder(
                "old-checker-withdrawal-role",
                IAccessControlEnumerable(oldChecker),
                MAX_BALANCE_EXIT_REQUESTED_PER_REPORT_IN_ETH_ROLE
            );
        }

        // The candidate implementation differs from the live one only in the members this upgrade replaces.
        // Its sanity checker is checked after the upgrade, through the locator. The WithdrawalsOracle belongs to the
        // unchanged members: both locators answer the deprecated `validatorsExitBusOracle()` alias.
        ILidoLocator candidate = ILidoLocator(config.NEW_LOCATOR_IMPLEMENTATION());
        _assertAddress("candidate-gateway", candidate.triggerableWithdrawalsGateway(), newGateway);
        _assertAddress("candidate-bus", candidate.triggerableWithdrawalsBus(), bus);
        _assertAddress("candidate-dsm", candidate.depositSecurityModule(), config.NEW_DEPOSIT_SECURITY_MODULE());
        if (_locatorHashOfUnchangedMembers(locator) != _locatorHashOfUnchangedMembers(candidate)) {
            revert LocatorChangedBeyondUpgrade();
        }

        // --- Proxies that get a new implementation ---
        _assertCandidateImplementations(config);

        // --- Replaced routes: the switch must not lift a pause ---
        _assertReplacedRoutesNotPaused(config);

        // --- Old gateway: the limit manager, the ResealManager and the CircuitBreaker pauser move to the new one ---
        _assertSingleRoleHolder(
            "old-gateway-limit-manager", IAccessControlEnumerable(oldGateway), TW_EXIT_LIMIT_MANAGER_ROLE, agent
        );
        _assertRole(
            "old-gateway-reseal-pause", IAccessControlEnumerable(oldGateway), PAUSE_ROLE, config.RESEAL_MANAGER()
        );
        _assertRole(
            "old-gateway-reseal-resume", IAccessControlEnumerable(oldGateway), RESUME_ROLE, config.RESEAL_MANAGER()
        );
        _assertPauserOrCleared(
            "old-gateway-pauser", config.CIRCUIT_BREAKER(), oldGateway, config.CIRCUIT_BREAKER_COMMITTEE()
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

        _assertConsolidationController(config);

        // --- Deposit security module: the new one is a copy of the old one ---
        _assertDepositSecurityModules(config);
    }

    /// @dev Every candidate differs from the live implementation and keeps the constructor values of the live contract.
    ///      No vote item sets these values, so a wrong one would pass every other check. The locator is checked above.
    function _assertCandidateImplementations(SRPhase2UpgradeConfig config) private view {
        address proxy = config.STAKING_ROUTER();
        address candidate = config.NEW_STAKING_ROUTER_IMPL();
        _assertNotImplementation("sr-replaced", proxy, candidate);
        _assertSameValue("sr-candidate-deposit-contract", candidate, proxy, IStakingRouter.DEPOSIT_CONTRACT.selector);
        _assertSameValue("sr-candidate-lido", candidate, proxy, IStakingRouter.LIDO.selector);
        _assertSameValue("sr-candidate-locator", candidate, proxy, IStakingRouter.LIDO_LOCATOR.selector);
        _assertSameValue(
            "sr-candidate-max-eb-01", candidate, proxy, IStakingRouter.MAX_EFFECTIVE_BALANCE_WC_TYPE_01.selector
        );

        // Only the triggerable withdrawals gateway of the vault changes, which also makes its candidate a new one
        proxy = config.WITHDRAWAL_VAULT();
        candidate = config.NEW_WITHDRAWAL_VAULT_IMPL();
        _assertAddress(
            "wv-candidate-tw-gateway",
            IWithdrawalVault(candidate).TRIGGERABLE_WITHDRAWALS_GATEWAY(),
            config.NEW_TRIGGERABLE_WITHDRAWALS_GATEWAY()
        );
        _assertSameValue("wv-candidate-cons-gateway", candidate, proxy, IWithdrawalVault.CONSOLIDATION_GATEWAY.selector);
        _assertSameValue("wv-candidate-lido", candidate, proxy, IWithdrawalVault.LIDO.selector);
        _assertSameValue("wv-candidate-treasury", candidate, proxy, IWithdrawalVault.TREASURY.selector);
        _assertSameValue("wv-candidate-eip7002", candidate, proxy, IWithdrawalVault.WITHDRAWAL_REQUEST.selector);
        _assertSameValue("wv-candidate-eip7251", candidate, proxy, IWithdrawalVault.CONSOLIDATION_REQUEST.selector);

        // The queue reads stETH from the wstETH token
        proxy = config.WITHDRAWAL_QUEUE();
        candidate = config.NEW_WITHDRAWAL_QUEUE_IMPL();
        _assertNotImplementation("wq-replaced", proxy, candidate);
        _assertSameValue("wq-candidate-wsteth", candidate, proxy, IWithdrawalQueueERC721.WSTETH.selector);
        _assertSameValue("wq-candidate-name", candidate, proxy, IWithdrawalQueueERC721.name.selector);
        _assertSameValue("wq-candidate-symbol", candidate, proxy, IWithdrawalQueueERC721.symbol.selector);

        proxy = config.ACCOUNTING();
        candidate = config.NEW_ACCOUNTING_IMPL();
        _assertNotImplementation("accounting-replaced", proxy, candidate);
        _assertSameValue("accounting-candidate-locator", candidate, proxy, IAccounting.LIDO_LOCATOR.selector);
        _assertSameValue("accounting-candidate-lido", candidate, proxy, IAccounting.LIDO.selector);

        // The chain spec stays, and the record cap is new. The live oracle has no locator getter to compare with.
        proxy = config.WITHDRAWALS_ORACLE();
        candidate = config.NEW_WITHDRAWALS_ORACLE_IMPL();
        _assertNotImplementation("wo-replaced", proxy, candidate);
        _assertSameValue("wo-candidate-seconds-per-slot", candidate, proxy, IWithdrawalsOracle.SECONDS_PER_SLOT.selector);
        _assertSameValue("wo-candidate-genesis-time", candidate, proxy, IWithdrawalsOracle.GENESIS_TIME.selector);
        _assertAddress("wo-candidate-locator", IWithdrawalsOracle(candidate).LOCATOR(), config.LOCATOR());
        _assertUint(
            "wo-candidate-max-requests",
            IWithdrawalsOracle(candidate).MAX_REQUESTS_PER_REPORT(),
            config.WITHDRAWALS_ORACLE_MAX_REQUESTS_PER_REPORT()
        );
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
        _assertNoRoleHolder("cons-controller-allow-count", controllerAcl, ALLOW_OPERATOR_ROLE);
        _assertNoRoleHolder("cons-controller-disallow-count", controllerAcl, DISALLOW_OPERATOR_ROLE);

        IAccessControlEnumerable busAcl = IAccessControlEnumerable(consolidationBus);
        _assertRole("cons-bus-admin", busAcl, DEFAULT_ADMIN_ROLE, agent);
        _assertNoRole("cons-bus-controller-publisher", busAcl, PUBLISH_ROLE, controller);
        // Revoking a role that the account does not hold changes nothing, so a wrong address must fail here
        _assertRole("cons-bus-cmv2-migrator", busAcl, PUBLISH_ROLE, config.CONSOLIDATION_MIGRATOR_CMV2());
        _assertRole("cons-bus-remover", busAcl, REMOVE_ROLE, config.CURATED_MODULE_COMMITTEE());
    }

    /// @dev The new DSM is a copy of the old one: the same guardians, quorum and parameters, the top-up depositor
    ///      of the config, and the Agent as its owner. The depositor of the config is the only account that tops up
    ///      through the TopUpGateway today. A pause of the old DSM must not be lifted by the switch, so the vote
    ///      reverts while the old DSM is paused. A pause of the new DSM does not stop the vote: it stays in force after
    ///      the switch, and only the Agent can lift it.
    function _assertDepositSecurityModules(SRPhase2UpgradeConfig config) internal view {
        IDepositSecurityModule oldDsm = IDepositSecurityModule(config.OLD_DEPOSIT_SECURITY_MODULE());
        IDepositSecurityModule newDsm = IDepositSecurityModule(config.NEW_DEPOSIT_SECURITY_MODULE());

        _assertUint("new-dsm-version", newDsm.VERSION(), DEPOSIT_SECURITY_MODULE_VERSION);
        _assertAddress("new-dsm-owner", newDsm.getOwner(), config.AGENT());
        _assertAddress("new-dsm-staking-router", newDsm.STAKING_ROUTER(), config.STAKING_ROUTER());
        _assertDsmCopy("new-dsm-deposit-contract", config, IDepositSecurityModule.DEPOSIT_CONTRACT.selector);
        _assertAddress("new-dsm-top-up-depositor", newDsm.getTopUpDepositor(), config.TOP_UP_DEPOSITOR());
        _assertSingleRoleHolder(
            "top-up-gateway-depositor",
            IAccessControlEnumerable(config.TOP_UP_GATEWAY()),
            TOP_UP_ROLE,
            config.TOP_UP_DEPOSITOR()
        );
        _assertDsmCopy("new-dsm-quorum", config, IDepositSecurityModule.getGuardianQuorum.selector);
        _assertDsmCopy(
            "new-dsm-pause-intent", config, IDepositSecurityModule.getPauseIntentValidityPeriodBlocks.selector
        );
        _assertDsmCopy(
            "new-dsm-max-ops-per-unvet", config, IDepositSecurityModule.getMaxOperatorsPerUnvetting.selector
        );

        address[] memory oldGuardians = oldDsm.getGuardians();
        address[] memory newGuardians = newDsm.getGuardians();
        _assertUint("new-dsm-guardians-count", newGuardians.length, oldGuardians.length);
        for (uint256 i = 0; i < oldGuardians.length; ++i) {
            _assertAddress("new-dsm-guardian", newGuardians[i], oldGuardians[i]);
        }

        if (oldDsm.isDepositsPaused()) revert InvalidFlag("old-dsm-paused", address(oldDsm));
    }

    function _assertDsmCopy(bytes32 field, SRPhase2UpgradeConfig config, bytes4 getter) private view {
        _assertSameValue(field, config.NEW_DEPOSIT_SECURITY_MODULE(), config.OLD_DEPOSIT_SECURITY_MODULE(), getter);
    }

    /// @dev The vote moves triggerable withdrawals from the old gateway to the new one, and top-ups from the
    ///      TopUpGateway to the new DSM. The new routes do not take over a pause, so the switch would lift an active
    ///      one. The vote reverts while either of them is paused, as it does while the old DSM is paused.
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
