// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {IAccessControlEnumerable} from "@openzeppelin/contracts-v5.2/access/extensions/IAccessControlEnumerable.sol";

import {ILidoLocator} from "contracts/common/interfaces/ILidoLocator.sol";
import {IOssifiableProxy} from "contracts/common/interfaces/IOssifiableProxy.sol";
import {StakingModule} from "contracts/0.8.25/sr/SRTypes.sol";

import {UpgradeChecksBase} from "../utils/UpgradeChecksBase.sol";

import {
    IBondAccounting,
    ICuratedModule,
    IExitPenalties,
    IFeeOracle,
    IMetaRegistry,
    IModuleEjector,
    IModuleVerifier,
    INodeOperatorStrikes,
    IParametersRegistry,
    IUpgradedModule,
    IValidatorStrikes,
    MetaRegistryUpgrade,
    StakingModuleUpgrade
} from "./SRPhase2StakingModulesTypes.sol";
import {SRPhase2StakingModulesUpgrade} from "./SRPhase2StakingModulesUpgrade.sol";
import {SRPhase2UpgradeConfig} from "./SRPhase2UpgradeConfig.sol";
import {IStakingRouter} from "./SRPhase2UpgradeTypes.sol";

/// @title SRPhase2StakingModulesChecks
/// @notice State of CSM, CSM 0x02 and CMv2 that the SR phase 2 upgrade expects before its first action and must leave
///         after its last one.
/// @dev The addresses come from the vote file of the staking-modules repo. Most module actions do not revert on a wrong
///      one: a revoke from an account without the role, an unregistered pausable or an implementation built for another
///      module all pass. So the checks bind every address to the live contracts and read back what the vote sets.
contract SRPhase2StakingModulesChecks is UpgradeChecksBase {
    error ModuleNotRegistered(address module);

    bytes32 internal constant PAUSE_ROLE = keccak256("PAUSE_ROLE");
    bytes32 internal constant RESUME_ROLE = keccak256("RESUME_ROLE");
    bytes32 internal constant VERIFIER_ROLE = keccak256("VERIFIER_ROLE");
    bytes32 internal constant MANAGE_CONSENSUS_VERSION_ROLE = keccak256("MANAGE_CONSENSUS_VERSION_ROLE");
    bytes32 internal constant REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE =
        keccak256("REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE");
    bytes32 internal constant REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE =
        keccak256("REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE");

    bytes32 internal constant STRIKES_COMMITTEE_ROLE = keccak256("STRIKES_COMMITTEE_ROLE");

    /// @dev The versions the finalizers of the vote set
    uint256 internal constant CSM_INITIALIZED_VERSION = 4;
    uint256 internal constant CMV2_INITIALIZED_VERSION = 3;
    uint256 internal constant PARAMETERS_REGISTRY_INITIALIZED_VERSION = 4;

    uint256 internal constant MAINNET_CHAIN_ID = 1;

    SRPhase2StakingModulesUpgrade public immutable STAKING_MODULES_UPGRADE;

    constructor(SRPhase2StakingModulesUpgrade stakingModulesUpgrade) {
        STAKING_MODULES_UPGRADE = stakingModulesUpgrade;
    }

    function validateBefore(SRPhase2UpgradeConfig config) external view {
        SRPhase2StakingModulesUpgrade modules = STAKING_MODULES_UPGRADE;
        _assertAddress("sm-agent", modules.AGENT(), config.AGENT());

        for (uint256 i = 0; i < modules.STAKING_MODULES_COUNT(); ++i) {
            StakingModuleUpgrade memory u = modules.getUpgrade(i);
            _assertAddress("sm-circuit-breaker", u.circuitBreaker, config.CIRCUIT_BREAKER());
            _assertAddress("sm-reseal-manager", u.resealManager, config.RESEAL_MANAGER());
            // Consumer 0 of the gateway is the bus, then come the ejectors in the order of the staking modules
            _assertAddress("sm-gateway-consumer", config.getGatewayConsumers()[i + 1].consumer, u.newEjector);

            // CSM is the only one of the three with 0x01 withdrawal credentials, so swapped CSM entries fail here
            _assertRegisteredModule(config, u.module, i == modules.CSM() ? 0x01 : 0x02);
            _assertLiveContracts(u);
            _assertCandidates(u);
            _assertNewVerifierAndEjector(config, u);
            if (i != modules.CMV2()) {
                _assertSameValue(
                    "sm-verifier-min-ratio", u.newVerifier, u.oldVerifier, IModuleVerifier.MIN_WITHDRAWAL_RATIO.selector
                );
            }
        }

        _assertMetaRegistryUpgrade(config, modules);
    }

    function validateAfter(SRPhase2UpgradeConfig config) external view {
        SRPhase2StakingModulesUpgrade modules = STAKING_MODULES_UPGRADE;

        for (uint256 i = 0; i < modules.STAKING_MODULES_COUNT(); ++i) {
            StakingModuleUpgrade memory u = modules.getUpgrade(i);
            IAccessControlEnumerable module = IAccessControlEnumerable(u.module);

            _assertImplementation("sm-implementation", u.module, u.moduleImpl);
            _assertImplementation("sm-registry-implementation", u.parametersRegistry, u.parametersRegistryImpl);
            _assertImplementation("sm-accounting-implementation", u.accounting, u.accountingImpl);
            _assertImplementation("sm-penalties-implementation", u.exitPenalties, u.exitPenaltiesImpl);

            _assertUint(
                "sm-version",
                IUpgradedModule(u.module).getInitializedVersion(),
                i == modules.CMV2() ? CMV2_INITIALIZED_VERSION : CSM_INITIALIZED_VERSION
            );
            IParametersRegistry registry = IParametersRegistry(u.parametersRegistry);
            _assertUint("sm-registry-version", registry.getInitializedVersion(), PARAMETERS_REGISTRY_INITIALIZED_VERSION);
            _assertUint("sm-slashing-penalty", registry.defaultSlashingPenalty(), u.slashingPenalty);
            _assertUint("sm-liveness-threshold", registry.defaultLivenessThreshold(), u.livenessThreshold);

            _assertUint(
                "sm-consensus-version", IFeeOracle(u.feeOracle).getConsensusVersion(), u.consensusVersion
            );
            _assertNoRole(
                "sm-consensus-version-agent",
                IAccessControlEnumerable(u.feeOracle),
                MANAGE_CONSENSUS_VERSION_ROLE,
                config.AGENT()
            );

            _assertSingleRoleHolder("sm-verifier-role", module, VERIFIER_ROLE, u.newVerifier);
            _assertSingleRoleHolder(
                "sm-report-role", module, REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE, u.newVerifier
            );
            _assertNoRoleHolder("sm-slashed-role", module, REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE);

            _assertAddress("sm-ejector", IValidatorStrikes(u.strikes).ejector(), u.newEjector);

            _assertRetiredPausable(u, u.oldVerifier);
            _assertRetiredPausable(u, u.oldEjector);
            _assertPauser("sm-new-verifier-pauser", u.circuitBreaker, u.newVerifier, u.verifierPauser);
            _assertPauser("sm-new-ejector-pauser", u.circuitBreaker, u.newEjector, u.ejectorPauser);
        }

        MetaRegistryUpgrade memory m = modules.getMetaRegistryUpgrade();
        _assertImplementation("cm-registry-implementation", m.metaRegistry, m.metaRegistryImpl);
        IMetaRegistry.WeightBoostProviderEntry[] memory providers =
            IMetaRegistry(m.metaRegistry).getWeightBoostProviders();
        _assertUint("cm-boost-providers", providers.length, 1);
        _assertAddress("cm-boost-provider", providers[0].provider, m.nodeOperatorStrikes);
        _assertUint(
            "cm-boost-mode", uint256(providers[0].mode), uint256(IMetaRegistry.WeightBoostProviderMode.PerNodeOperator)
        );

        // The router reads the top-up capacity of every active 0x02 module here, and reverts on one it cannot read
        // (LIP-42)
        // slither-disable-next-line unused-return
        IStakingRouter(config.STAKING_ROUTER()).getDepositAllocations(0, true);
    }

    function _assertRegisteredModule(SRPhase2UpgradeConfig config, address module, uint256 credentialsType)
        private
        view
    {
        IStakingRouter router = IStakingRouter(config.STAKING_ROUTER());
        uint256[] memory ids = router.getStakingModuleIds();
        for (uint256 i = 0; i < ids.length; ++i) {
            StakingModule memory registered = router.getStakingModule(ids[i]);
            if (registered.stakingModuleAddress != module) continue;
            _assertUint("sm-credentials-type", registered.withdrawalCredentialsType, credentialsType);
            return;
        }
        revert ModuleNotRegistered(module);
    }

    /// @dev The contracts belong to the module, and the outgoing Verifier, Ejector, pausers and reporter are the live
    ///      ones, so the revokes of the vote leave no old holder behind.
    function _assertLiveContracts(StakingModuleUpgrade memory u) private view {
        IUpgradedModule module = IUpgradedModule(u.module);
        _assertAddress("sm-parameters-registry", module.PARAMETERS_REGISTRY(), u.parametersRegistry);
        _assertAddress("sm-accounting", module.ACCOUNTING(), u.accounting);
        _assertAddress("sm-exit-penalties", module.EXIT_PENALTIES(), u.exitPenalties);
        _assertAddress("sm-penalties-strikes", IExitPenalties(u.exitPenalties).STRIKES(), u.strikes);
        _assertAddress("sm-strikes-module", IValidatorStrikes(u.strikes).MODULE(), u.module);
        _assertAddress("sm-strikes-oracle", IValidatorStrikes(u.strikes).ORACLE(), u.feeOracle);

        _assertAddress("sm-old-ejector", IValidatorStrikes(u.strikes).ejector(), u.oldEjector);
        IAccessControlEnumerable acl = IAccessControlEnumerable(u.module);
        _assertSingleRoleHolder("sm-old-verifier-role", acl, VERIFIER_ROLE, u.oldVerifier);
        _assertSingleRoleHolder("sm-old-report-role", acl, REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE, u.oldVerifier);
        if (u.slashedWithdrawnReporter == address(0)) {
            _assertNoRoleHolder("sm-old-slashed-role", acl, REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE);
        } else {
            _assertSingleRoleHolder(
                "sm-old-slashed-role", acl, REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE, u.slashedWithdrawnReporter
            );
        }

        // The new contracts start unpaused, so the switch would lift an active pause of the old ones
        if (IModuleVerifier(u.oldVerifier).isPaused()) revert InvalidFlag("sm-old-verifier-paused", u.oldVerifier);
        if (IModuleEjector(u.oldEjector).isPaused()) revert InvalidFlag("sm-old-ejector-paused", u.oldEjector);
        if (u.verifierPauser == address(0)) revert InvalidFlag("sm-verifier-pauser-zero", u.oldVerifier);
        if (u.ejectorPauser == address(0)) revert InvalidFlag("sm-ejector-pauser-zero", u.oldEjector);
        _assertPauserOrCleared("sm-old-verifier-pauser", u.circuitBreaker, u.oldVerifier, u.verifierPauser);
        _assertPauserOrCleared("sm-old-ejector-pauser", u.circuitBreaker, u.oldEjector, u.ejectorPauser);
    }

    /// @dev Every new implementation is new and keeps the constructor values of the live contract.
    function _assertCandidates(StakingModuleUpgrade memory u) private view {
        _assertNotImplementation("sm-replaced", u.module, u.moduleImpl);
        _assertSameValue("sm-candidate-type", u.moduleImpl, u.module, IUpgradedModule.getType.selector);
        _assertSameValue("sm-candidate-locator", u.moduleImpl, u.module, IUpgradedModule.LIDO_LOCATOR.selector);
        _assertSameValue("sm-candidate-registry", u.moduleImpl, u.module, IUpgradedModule.PARAMETERS_REGISTRY.selector);
        _assertSameValue("sm-candidate-accounting", u.moduleImpl, u.module, IUpgradedModule.ACCOUNTING.selector);
        _assertSameValue("sm-candidate-penalties", u.moduleImpl, u.module, IUpgradedModule.EXIT_PENALTIES.selector);

        address live = u.parametersRegistry;
        address candidate = u.parametersRegistryImpl;
        _assertNotImplementation("sm-registry-replaced", live, candidate);
        _assertSameValue("sm-registry-priority", candidate, live, IParametersRegistry.QUEUE_LOWEST_PRIORITY.selector);

        live = u.accounting;
        candidate = u.accountingImpl;
        _assertNotImplementation("sm-accounting-replaced", live, candidate);
        _assertSameValue("sm-accounting-module", candidate, live, IBondAccounting.MODULE.selector);
        _assertSameValue("sm-accounting-distributor", candidate, live, IBondAccounting.FEE_DISTRIBUTOR.selector);
        _assertSameValue("sm-accounting-locator", candidate, live, IBondAccounting.LIDO_LOCATOR.selector);
        _assertSameValue("sm-accounting-min-lock", candidate, live, IBondAccounting.MIN_BOND_LOCK_PERIOD.selector);
        _assertSameValue("sm-accounting-max-lock", candidate, live, IBondAccounting.MAX_BOND_LOCK_PERIOD.selector);

        live = u.exitPenalties;
        candidate = u.exitPenaltiesImpl;
        _assertNotImplementation("sm-penalties-replaced", live, candidate);
        _assertSameValue("sm-candidate-penalties-module", candidate, live, IExitPenalties.MODULE.selector);
        _assertSameValue("sm-candidate-penalties-strikes", candidate, live, IExitPenalties.STRIKES.selector);
    }

    /// @dev Neither is a proxy, so both get their roles at the deployment and must be right before the vote.
    function _assertNewVerifierAndEjector(SRPhase2UpgradeConfig config, StakingModuleUpgrade memory u) private view {
        IModuleVerifier verifier = IModuleVerifier(u.newVerifier);
        _assertAddress("sm-verifier-module", verifier.MODULE(), u.module);
        _assertSameValue(
            "sm-verifier-withdrawal", u.newVerifier, u.oldVerifier, IModuleVerifier.WITHDRAWAL_ADDRESS.selector
        );
        _assertSameValue("sm-verifier-capella", u.newVerifier, u.oldVerifier, IModuleVerifier.CAPELLA_SLOT.selector);
        // The Verifier rejects every proof below this slot, so with a later one no withdrawal can be reported.
        // The ConsolidationGateway got the slot of the fork from the Gloas upgrade.
        _assertSameValue(
            "sm-verifier-gloas-slot",
            u.newVerifier,
            ILidoLocator(config.LOCATOR()).consolidationGateway(),
            IModuleVerifier.GLOAS_SLOT.selector
        );
        if (verifier.isPaused()) revert InvalidFlag("sm-verifier-paused", u.newVerifier);
        _assertPausableRoles(config, u, u.newVerifier);

        IModuleEjector ejector = IModuleEjector(u.newEjector);
        _assertAddress("sm-ejector-module", ejector.MODULE(), u.module);
        _assertAddress("sm-ejector-strikes", ejector.STRIKES(), u.strikes);
        if (ejector.isPaused()) revert InvalidFlag("sm-ejector-paused", u.newEjector);
        _assertPausableRoles(config, u, u.newEjector);
    }

    function _assertPausableRoles(SRPhase2UpgradeConfig config, StakingModuleUpgrade memory u, address pausable)
        private
        view
    {
        IAccessControlEnumerable acl = IAccessControlEnumerable(pausable);
        _assertAgentIsAdmin("sm-new-admin", config, acl);
        _assertTwoRoleHolders("sm-new-pause", acl, PAUSE_ROLE, u.circuitBreaker, u.resealManager);
        _assertSingleRoleHolder("sm-new-resume", acl, RESUME_ROLE, u.resealManager);
    }

    /// @dev The testnet deployment has a second admin.
    function _assertAgentIsAdmin(bytes32 field, SRPhase2UpgradeConfig config, IAccessControlEnumerable acl)
        private
        view
    {
        if (config.CHAIN_ID() == MAINNET_CHAIN_ID) {
            _assertSingleRoleHolder(field, acl, DEFAULT_ADMIN_ROLE, config.AGENT());
        } else {
            _assertRole(field, acl, DEFAULT_ADMIN_ROLE, config.AGENT());
        }
    }

    function _assertRetiredPausable(StakingModuleUpgrade memory u, address pausable) private view {
        IAccessControlEnumerable acl = IAccessControlEnumerable(pausable);
        _assertPauser("sm-old-pauser-cleared", u.circuitBreaker, pausable, address(0));
        _assertNoRole("sm-old-pause", acl, PAUSE_ROLE, u.resealManager);
        _assertNoRole("sm-old-resume", acl, RESUME_ROLE, u.resealManager);
    }

    function _assertMetaRegistryUpgrade(SRPhase2UpgradeConfig config, SRPhase2StakingModulesUpgrade modules)
        private
        view
    {
        StakingModuleUpgrade memory u = modules.getUpgrade(modules.CMV2());
        address module = u.module;
        MetaRegistryUpgrade memory m = modules.getMetaRegistryUpgrade();

        _assertAddress(
            "cm-module",
            IStakingRouter(config.STAKING_ROUTER()).getStakingModule(config.CMV2_STAKING_MODULE_ID()).stakingModuleAddress,
            module
        );
        _assertAddress("cm-registry", ICuratedModule(module).META_REGISTRY(), m.metaRegistry);
        _assertAddress("cm-candidate-registry", ICuratedModule(u.moduleImpl).META_REGISTRY(), m.metaRegistry);
        _assertNotImplementation("cm-registry-replaced", m.metaRegistry, m.metaRegistryImpl);
        _assertAddress("cm-registry-module", IMetaRegistry(m.metaRegistryImpl).MODULE(), module);

        INodeOperatorStrikes strikes = INodeOperatorStrikes(m.nodeOperatorStrikes);
        _assertAddress("cm-strikes-module", strikes.MODULE(), module);
        _assertAddress("cm-strikes-registry", strikes.META_REGISTRY(), m.metaRegistry);
        _assertAddress("cm-strikes-proxy-admin", IOssifiableProxy(m.nodeOperatorStrikes).proxy__getAdmin(), config.AGENT());
        IAccessControlEnumerable strikesAcl = IAccessControlEnumerable(m.nodeOperatorStrikes);
        _assertAgentIsAdmin("cm-strikes-admin", config, strikesAcl);
        _assertSingleRoleHolder(
            "cm-strikes-committee", strikesAcl, STRIKES_COMMITTEE_ROLE, config.CURATED_MODULE_COMMITTEE()
        );
    }
}
