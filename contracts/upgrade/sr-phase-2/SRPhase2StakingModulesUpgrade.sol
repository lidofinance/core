// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {OmnibusBase} from "../utils/OmnibusBase.sol";
import {VoteItems} from "../utils/VoteItems.sol";

import {
    ICSModule,
    ICuratedModule,
    IFeeOracle,
    IMetaRegistry,
    IParametersRegistry,
    IValidatorStrikes,
    MetaRegistryUpgrade,
    StakingModuleUpgrade
} from "./SRPhase2StakingModulesTypes.sol";

/// @title SRPhase2StakingModulesUpgrade
/// @notice Agent actions that upgrade CSM, CSM 0x02 and CMv2 in the SR phase 2 vote.
/// @dev Kept out of `SRPhase2UpgradeVoteScript` and `SRPhase2UpgradeConfig` because of the code size limits.
///      Nothing changes the storage after deployment. The actions are the ones `SimulateVote` of the staking-modules
///      repo runs, in the same order. `SRPhase2StakingModulesChecks` checks the state before and after them.
contract SRPhase2StakingModulesUpgrade {
    using VoteItems for VoteItems.List;

    error InvalidStakingModulesCount(uint256 count);
    error ZeroAgent();

    /// @notice CSM, CSM 0x02 and CMv2, in this order
    uint256 public constant STAKING_MODULES_COUNT = 3;
    uint256 public constant CSM = 0;
    uint256 public constant CSM0X02 = 1;
    uint256 public constant CMV2 = 2;

    uint256 internal constant COMMON_ACTIONS_COUNT = 20;
    uint256 internal constant CMV2_EXTRA_ACTIONS_COUNT = 2;

    address public immutable AGENT;

    StakingModuleUpgrade[] internal _upgrades;
    MetaRegistryUpgrade internal _metaRegistryUpgrade;

    /// @dev The addresses are validated by the pre-upgrade checks, which step `0610` runs right after the deployment.
    constructor(address agent, StakingModuleUpgrade[] memory upgrades, MetaRegistryUpgrade memory metaRegistryUpgrade) {
        if (agent == address(0)) revert ZeroAgent();
        if (upgrades.length != STAKING_MODULES_COUNT) revert InvalidStakingModulesCount(upgrades.length);

        AGENT = agent;
        for (uint256 i = 0; i < upgrades.length; ++i) {
            _upgrades.push(upgrades[i]);
        }
        _metaRegistryUpgrade = metaRegistryUpgrade;
    }

    /// @param moduleIndex `CSM`, `CSM0X02` or `CMV2`
    function getUpgrade(uint256 moduleIndex) external view returns (StakingModuleUpgrade memory) {
        return _upgrades[moduleIndex];
    }

    function getMetaRegistryUpgrade() external view returns (MetaRegistryUpgrade memory) {
        return _metaRegistryUpgrade;
    }

    /// @notice Agent actions of one staking module.
    /// @param moduleIndex `CSM`, `CSM0X02` or `CMV2`
    function getVoteItems(uint256 moduleIndex) external view returns (OmnibusBase.VoteItem[] memory) {
        StakingModuleUpgrade memory u = _upgrades[moduleIndex];
        MetaRegistryUpgrade memory m = _metaRegistryUpgrade;
        bool isCMv2 = moduleIndex == CMV2;
        string memory name = isCMv2 ? "CMv2" : moduleIndex == CSM ? "CSM" : "CSM 0x02";

        VoteItems.Named memory module = _named("the ", name, "module", u.module);
        VoteItems.Named memory metaRegistry = _named("the ", name, "MetaRegistry", m.metaRegistry);
        VoteItems.Named memory resealManager = VoteItems.Named("the ResealManager", u.resealManager);

        VoteItems.List memory list = VoteItems.create(
            COMMON_ACTIONS_COUNT + (isCMv2 ? CMV2_EXTRA_ACTIONS_COUNT : 0)
                + (u.slashedWithdrawnReporter == address(0) ? 0 : 1)
        );

        // --- Implementations behind proxies ---
        list.upgradeToAndCallV2(
            _named("the ", name, "ParametersRegistry", u.parametersRegistry),
            u.parametersRegistryImpl,
            "finalizeUpgradeV4",
            abi.encodeCall(IParametersRegistry.finalizeUpgradeV4, (u.slashingPenalty, u.livenessThreshold))
        );
        list.upgradeTo(_named("the ", name, "Accounting", u.accounting), u.accountingImpl);

        // --- FeeOracle: the Agent holds the consensus version role only within this vote ---
        list.addWithTemporaryRole(
            "MANAGE_CONSENSUS_VERSION_ROLE",
            _named("the ", name, "FeeOracle", u.feeOracle),
            VoteItems.Named("the Agent", AGENT),
            string.concat("Set the consensus version of the ", name, " FeeOracle"),
            abi.encodeCall(IFeeOracle.setConsensusVersion, (u.consensusVersion))
        );

        list.upgradeTo(_named("the ", name, "ExitPenalties", u.exitPenalties), u.exitPenaltiesImpl);
        // The new module reads the new MetaRegistry, so the registry goes first
        if (isCMv2) list.upgradeTo(metaRegistry, m.metaRegistryImpl);
        list.upgradeToAndCallV2(
            module,
            u.moduleImpl,
            isCMv2 ? "finalizeUpgradeV3" : "finalizeUpgradeV4",
            isCMv2
                ? abi.encodeCall(ICuratedModule.finalizeUpgradeV3, ())
                : abi.encodeCall(ICSModule.finalizeUpgradeV4, ())
        );

        // --- Verifier ---
        {
            VoteItems.Named memory oldVerifier = _named("the old ", name, "Verifier", u.oldVerifier);
            VoteItems.Named memory newVerifier = _named("the new ", name, "Verifier", u.newVerifier);
            list.revokeRole("VERIFIER_ROLE", module, oldVerifier);
            list.revokeRole("REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE", module, oldVerifier);
            list.grantRole("VERIFIER_ROLE", module, newVerifier);
            list.grantRole("REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE", module, newVerifier);
            _addReplacedPausable(list, u.circuitBreaker, oldVerifier, newVerifier, u.verifierPauser, resealManager);
        }

        // --- Ejector: the new one calls triggerWithdrawals of the new gateway, which has set its limits already ---
        {
            VoteItems.Named memory newEjector = _named("the new ", name, "Ejector", u.newEjector);
            list.add(
                string.concat("Set ", newEjector.name, " on the ", name, " ValidatorStrikes"),
                u.strikes,
                abi.encodeCall(IValidatorStrikes.setEjector, (u.newEjector))
            );
            _addReplacedPausable(
                list,
                u.circuitBreaker,
                _named("the old ", name, "Ejector", u.oldEjector),
                newEjector,
                u.ejectorPauser,
                resealManager
            );
        }

        // The new module does not use this role
        if (u.slashedWithdrawnReporter != address(0)) {
            list.revokeRole(
                "REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE",
                module,
                VoteItems.Named("the Easy Track EVMScriptExecutor", u.slashedWithdrawnReporter)
            );
        }

        if (isCMv2) {
            list.add(
                "Add the CMv2 NodeOperatorStrikes to the CMv2 MetaRegistry as a weight boost provider",
                m.metaRegistry,
                abi.encodeCall(
                    IMetaRegistry.addWeightBoostProvider,
                    (m.nodeOperatorStrikes, IMetaRegistry.WeightBoostProviderMode.PerNodeOperator)
                )
            );
        }

        return list.done();
    }

    /// @dev The committee and the ResealManager move from the old contract to the new one. The new contract gets its
    ///      own roles at its deployment.
    function _addReplacedPausable(
        VoteItems.List memory list,
        address circuitBreaker,
        VoteItems.Named memory oldOne,
        VoteItems.Named memory newOne,
        address pauser,
        VoteItems.Named memory resealManager
    ) private pure {
        list.registerPauser(circuitBreaker, newOne, pauser);
        list.unregisterPauser(circuitBreaker, oldOne);
        list.revokeRole("PAUSE_ROLE", oldOne, resealManager);
        list.revokeRole("RESUME_ROLE", oldOne, resealManager);
    }

    /// @dev E.g. "the old " + "CSM" + " " + "Verifier"
    function _named(string memory article, string memory moduleName, string memory contractName, address addr)
        private
        pure
        returns (VoteItems.Named memory)
    {
        return VoteItems.Named(string.concat(article, moduleName, " ", contractName), addr);
    }
}
