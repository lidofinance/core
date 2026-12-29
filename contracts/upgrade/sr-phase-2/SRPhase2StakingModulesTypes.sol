// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* solhint-disable one-contract-per-file */

pragma solidity 0.8.25;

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

/// @dev CSM, CSM 0x02 and CMv2: what the vote calls and what the checks read.
interface IUpgradedModule {
    function LIDO_LOCATOR() external view returns (address);

    function PARAMETERS_REGISTRY() external view returns (address);

    function ACCOUNTING() external view returns (address);

    function EXIT_PENALTIES() external view returns (address);

    function getType() external view returns (bytes32);

    function getInitializedVersion() external view returns (uint64);
}

interface ICSModule {
    function finalizeUpgradeV4() external;
}

interface ICuratedModule {
    function META_REGISTRY() external view returns (address);

    function finalizeUpgradeV3() external;
}

interface IParametersRegistry {
    function QUEUE_LOWEST_PRIORITY() external view returns (uint256);

    function defaultSlashingPenalty() external view returns (uint256);

    function defaultLivenessThreshold() external view returns (uint256);

    function getInitializedVersion() external view returns (uint64);

    function finalizeUpgradeV4(uint256 slashingPenalty, uint256 livenessThreshold) external;
}

/// @dev The bond accounting of a staking module, not the Accounting of the core protocol.
interface IBondAccounting {
    function MODULE() external view returns (address);

    function FEE_DISTRIBUTOR() external view returns (address);

    function LIDO_LOCATOR() external view returns (address);

    function MIN_BOND_LOCK_PERIOD() external view returns (uint256);

    function MAX_BOND_LOCK_PERIOD() external view returns (uint256);
}

interface IExitPenalties {
    function MODULE() external view returns (address);

    function STRIKES() external view returns (address);
}

interface IValidatorStrikes {
    function MODULE() external view returns (address);

    function ORACLE() external view returns (address);

    function ejector() external view returns (address);

    function setEjector(address ejector) external;
}

interface IFeeOracle {
    function getConsensusVersion() external view returns (uint256);

    function setConsensusVersion(uint256 version) external;
}

interface IModuleVerifier {
    function MODULE() external view returns (address);

    function WITHDRAWAL_ADDRESS() external view returns (address);

    function GLOAS_SLOT() external view returns (uint64);

    function CAPELLA_SLOT() external view returns (uint64);

    /// @dev Only the Verifier of CSM and CSM 0x02 has it
    function MIN_WITHDRAWAL_RATIO() external view returns (uint256);

    function isPaused() external view returns (bool);
}

interface IModuleEjector {
    function MODULE() external view returns (address);

    function STRIKES() external view returns (address);

    function isPaused() external view returns (bool);
}

interface IMetaRegistry {
    enum WeightBoostProviderMode {
        PerNodeOperator,
        MaxPerGroup
    }

    struct WeightBoostProviderEntry {
        address provider;
        WeightBoostProviderMode mode;
    }

    function MODULE() external view returns (address);

    function getWeightBoostProviders() external view returns (WeightBoostProviderEntry[] memory);

    function addWeightBoostProvider(address provider, WeightBoostProviderMode mode) external;
}

interface INodeOperatorStrikes {
    function MODULE() external view returns (address);

    function META_REGISTRY() external view returns (address);
}
