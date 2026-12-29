// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {IAccessControl} from "@openzeppelin/contracts-v5.2/access/IAccessControl.sol";
import {Strings} from "@openzeppelin/contracts-v5.2/utils/Strings.sol";

import {ICircuitBreaker} from "contracts/common/interfaces/ICircuitBreaker.sol";
import {IOssifiableProxy} from "contracts/common/interfaces/IOssifiableProxy.sol";

import {OmnibusBase} from "../utils/OmnibusBase.sol";

/// @notice The upgrade of one staking module: its proxies with their new implementations, the Verifier and the Ejector
///         it replaces, and the values the vote sets.
/// @dev The fields mirror `ModuleUpgrade` of the vote file written by the deploy scripts of the staking-modules repo.
struct StakingModuleUpgrade {
    address module;
    address moduleImpl;
    address parametersRegistry;
    address parametersRegistryImpl;
    address accounting;
    address accountingImpl;
    address feeOracle;
    address exitPenalties;
    address exitPenaltiesImpl;
    address strikes;
    address circuitBreaker;
    address resealManager;
    address oldVerifier;
    address newVerifier;
    address verifierPauser;
    address oldEjector;
    address newEjector;
    address ejectorPauser;
    // holder of REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE, a role the new module drops; zero if nobody holds it
    address slashedWithdrawnReporter;
    uint256 slashingPenalty;
    uint256 livenessThreshold;
    uint256 consensusVersion;
}

/// @notice The MetaRegistry upgrade of CMv2 and the weight boost provider it adds.
struct MetaRegistryUpgrade {
    address metaRegistry;
    address metaRegistryImpl;
    address nodeOperatorStrikes;
}

/// @dev The proxies of the staking modules have no `forceCall` flag, unlike the core ones.
interface IStakingModuleProxy {
    function proxy__upgradeToAndCall(address newImplementation, bytes calldata setupCalldata) external;
}

interface IParametersRegistry {
    function finalizeUpgradeV4(uint256 slashingPenalty, uint256 livenessThreshold) external;
}

interface ICSModule {
    function finalizeUpgradeV4() external;
}

interface ICuratedModule {
    function finalizeUpgradeV3() external;
}

interface IFeeOracle {
    function setConsensusVersion(uint256 version) external;
}

interface IValidatorStrikes {
    function setEjector(address ejector) external;
}

interface IMetaRegistry {
    enum WeightBoostProviderMode {
        PerNodeOperator,
        MaxPerGroup
    }

    function addWeightBoostProvider(address provider, WeightBoostProviderMode mode) external;
}

/// @title SRPhase2StakingModulesUpgrade
/// @notice Agent actions that upgrade CSM, CSM 0x02 and CMv2 in the SR phase 2 vote.
/// @dev Kept out of `SRPhase2UpgradeVoteScript` and `SRPhase2UpgradeConfig` because of the code size limits.
///      Nothing changes the storage after deployment. The actions are the ones `SimulateVote` of the staking-modules
///      repo runs, in the same order; its fork tests check the state they leave.
contract SRPhase2StakingModulesUpgrade {
    error InvalidStakingModulesCount(uint256 count);
    error ZeroAddress(uint256 moduleIndex);
    error InvalidItemsCount(uint256 actual, uint256 expected);

    /// @notice CSM, CSM 0x02 and CMv2, in this order
    uint256 public constant STAKING_MODULES_COUNT = 3;
    uint256 public constant CSM = 0;
    uint256 public constant CSM0X02 = 1;
    uint256 public constant CMV2 = 2;

    uint256 internal constant COMMON_ACTIONS_COUNT = 20;
    uint256 internal constant CMV2_EXTRA_ACTIONS_COUNT = 2;

    bytes32 internal constant PAUSE_ROLE = keccak256("PAUSE_ROLE");
    bytes32 internal constant RESUME_ROLE = keccak256("RESUME_ROLE");
    bytes32 internal constant VERIFIER_ROLE = keccak256("VERIFIER_ROLE");
    bytes32 internal constant MANAGE_CONSENSUS_VERSION_ROLE = keccak256("MANAGE_CONSENSUS_VERSION_ROLE");
    bytes32 internal constant REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE =
        keccak256("REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE");
    bytes32 internal constant REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE =
        keccak256("REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE");

    address public immutable AGENT;

    StakingModuleUpgrade[] internal _upgrades;
    MetaRegistryUpgrade internal _metaRegistryUpgrade;

    constructor(address agent, StakingModuleUpgrade[] memory upgrades, MetaRegistryUpgrade memory metaRegistryUpgrade) {
        if (upgrades.length != STAKING_MODULES_COUNT) revert InvalidStakingModulesCount(upgrades.length);
        for (uint256 i = 0; i < upgrades.length; ++i) {
            // A proxy rejects an implementation without code, so only the plain address arguments need a check
            if (
                upgrades[i].newVerifier == address(0) || upgrades[i].newEjector == address(0)
                    || upgrades[i].verifierPauser == address(0) || upgrades[i].ejectorPauser == address(0)
            ) revert ZeroAddress(i);
            _upgrades.push(upgrades[i]);
        }
        AGENT = agent;
        _metaRegistryUpgrade = metaRegistryUpgrade;
    }

    function getUpgrade(uint256 moduleIndex) external view returns (StakingModuleUpgrade memory) {
        return _upgrades[moduleIndex];
    }

    function getMetaRegistryUpgrade() external view returns (MetaRegistryUpgrade memory) {
        return _metaRegistryUpgrade;
    }

    /// @notice Agent actions of one staking module.
    /// @param moduleIndex `CSM`, `CSM0X02` or `CMV2`
    /// @param prefix Number of the Dual Governance call the actions belong to, e.g. "1.3"
    function getVoteItems(
        uint256 moduleIndex,
        string calldata prefix
    ) external view returns (OmnibusBase.VoteItem[] memory items) {
        StakingModuleUpgrade memory u = _upgrades[moduleIndex];
        MetaRegistryUpgrade memory m = _metaRegistryUpgrade;
        bool isCMv2 = moduleIndex == CMV2;
        string memory name = isCMv2 ? "CMv2" : moduleIndex == CSM ? "CSM" : "CSM 0x02";

        items = new OmnibusBase.VoteItem[](
            COMMON_ACTIONS_COUNT + (isCMv2 ? CMV2_EXTRA_ACTIONS_COUNT : 0)
                + (u.slashedWithdrawnReporter == address(0) ? 0 : 1)
        );
        uint256 i = 0;

        // --- Implementations behind proxies ---
        items[i++] = _item(
            "Upgrade ParametersRegistry implementation and finalize it to version 4",
            u.parametersRegistry,
            abi.encodeCall(
                IStakingModuleProxy.proxy__upgradeToAndCall,
                (
                    u.parametersRegistryImpl,
                    abi.encodeCall(IParametersRegistry.finalizeUpgradeV4, (u.slashingPenalty, u.livenessThreshold))
                )
            )
        );
        items[i++] = _item("Upgrade Accounting implementation", u.accounting, _upgradeTo(u.accountingImpl));

        // --- FeeOracle: the Agent holds the consensus version role only within this vote ---
        items[i++] = _item(
            "Grant MANAGE_CONSENSUS_VERSION_ROLE on the FeeOracle to the Agent",
            u.feeOracle,
            _grantRole(MANAGE_CONSENSUS_VERSION_ROLE, AGENT)
        );
        items[i++] = _item(
            "Set the consensus version of the FeeOracle",
            u.feeOracle,
            abi.encodeCall(IFeeOracle.setConsensusVersion, (u.consensusVersion))
        );
        items[i++] = _item(
            "Revoke MANAGE_CONSENSUS_VERSION_ROLE on the FeeOracle from the Agent",
            u.feeOracle,
            _revokeRole(MANAGE_CONSENSUS_VERSION_ROLE, AGENT)
        );

        items[i++] = _item("Upgrade ExitPenalties implementation", u.exitPenalties, _upgradeTo(u.exitPenaltiesImpl));
        // The new module reads the new MetaRegistry, so the registry goes first
        if (isCMv2) {
            items[i++] = _item("Upgrade MetaRegistry implementation", m.metaRegistry, _upgradeTo(m.metaRegistryImpl));
        }
        items[i++] = _item(
            "Upgrade the module implementation and finalize it",
            u.module,
            abi.encodeCall(
                IStakingModuleProxy.proxy__upgradeToAndCall,
                (
                    u.moduleImpl,
                    isCMv2
                        ? abi.encodeCall(ICuratedModule.finalizeUpgradeV3, ())
                        : abi.encodeCall(ICSModule.finalizeUpgradeV4, ())
                )
            )
        );

        // --- Verifier ---
        items[i++] = _item(
            "Revoke VERIFIER_ROLE on the module from the old Verifier",
            u.module,
            _revokeRole(VERIFIER_ROLE, u.oldVerifier)
        );
        items[i++] = _item(
            "Revoke REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE on the module from the old Verifier",
            u.module,
            _revokeRole(REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE, u.oldVerifier)
        );
        items[i++] = _item(
            "Grant VERIFIER_ROLE on the module to the new Verifier",
            u.module,
            _grantRole(VERIFIER_ROLE, u.newVerifier)
        );
        items[i++] = _item(
            "Grant REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE on the module to the new Verifier",
            u.module,
            _grantRole(REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE, u.newVerifier)
        );
        items[i++] = _item(
            "Register CircuitBreaker pauser for the new Verifier",
            u.circuitBreaker,
            abi.encodeCall(ICircuitBreaker.registerPauser, (u.newVerifier, u.verifierPauser))
        );
        items[i++] = _item(
            "Unregister CircuitBreaker pauser for the old Verifier",
            u.circuitBreaker,
            abi.encodeCall(ICircuitBreaker.registerPauser, (u.oldVerifier, address(0)))
        );
        items[i++] = _item(
            "Revoke PAUSE_ROLE on the old Verifier from the ResealManager",
            u.oldVerifier,
            _revokeRole(PAUSE_ROLE, u.resealManager)
        );
        items[i++] = _item(
            "Revoke RESUME_ROLE on the old Verifier from the ResealManager",
            u.oldVerifier,
            _revokeRole(RESUME_ROLE, u.resealManager)
        );

        // --- Ejector: the new one calls triggerWithdrawals of the new gateway, which has set its limits already ---
        items[i++] = _item(
            "Set the new Ejector on the ValidatorStrikes",
            u.strikes,
            abi.encodeCall(IValidatorStrikes.setEjector, (u.newEjector))
        );
        items[i++] = _item(
            "Register CircuitBreaker pauser for the new Ejector",
            u.circuitBreaker,
            abi.encodeCall(ICircuitBreaker.registerPauser, (u.newEjector, u.ejectorPauser))
        );
        items[i++] = _item(
            "Unregister CircuitBreaker pauser for the old Ejector",
            u.circuitBreaker,
            abi.encodeCall(ICircuitBreaker.registerPauser, (u.oldEjector, address(0)))
        );
        items[i++] = _item(
            "Revoke PAUSE_ROLE on the old Ejector from the ResealManager",
            u.oldEjector,
            _revokeRole(PAUSE_ROLE, u.resealManager)
        );
        items[i++] = _item(
            "Revoke RESUME_ROLE on the old Ejector from the ResealManager",
            u.oldEjector,
            _revokeRole(RESUME_ROLE, u.resealManager)
        );

        if (u.slashedWithdrawnReporter != address(0)) {
            items[i++] = _item(
                "Revoke REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE, which the new module does not use",
                u.module,
                _revokeRole(REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE, u.slashedWithdrawnReporter)
            );
        }

        if (isCMv2) {
            items[i++] = _item(
                "Add NodeOperatorStrikes to the MetaRegistry as a weight boost provider",
                m.metaRegistry,
                abi.encodeCall(
                    IMetaRegistry.addWeightBoostProvider,
                    (m.nodeOperatorStrikes, IMetaRegistry.WeightBoostProviderMode.PerNodeOperator)
                )
            );
        }

        if (i != items.length) revert InvalidItemsCount(i, items.length);
        for (uint256 j = 0; j < i; ++j) {
            items[j].description =
                string.concat(prefix, ".", Strings.toString(j + 1), ". ", name, ": ", items[j].description);
        }
    }

    function _upgradeTo(address implementation) private pure returns (bytes memory) {
        return abi.encodeCall(IOssifiableProxy.proxy__upgradeTo, (implementation));
    }

    function _grantRole(bytes32 role, address account) private pure returns (bytes memory) {
        return abi.encodeCall(IAccessControl.grantRole, (role, account));
    }

    function _revokeRole(bytes32 role, address account) private pure returns (bytes memory) {
        return abi.encodeCall(IAccessControl.revokeRole, (role, account));
    }

    function _item(
        string memory description,
        address to,
        bytes memory data
    ) private pure returns (OmnibusBase.VoteItem memory) {
        return OmnibusBase.VoteItem({description: description, call: OmnibusBase.ScriptCall({to: to, data: data})});
    }
}
