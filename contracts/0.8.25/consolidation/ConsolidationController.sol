// SPDX-FileCopyrightText: 2025 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.25;

import {
    AccessControlEnumerableUpgradeable
} from "contracts/openzeppelin/5.2/upgradeable/access/extensions/AccessControlEnumerableUpgradeable.sol";
import {StakingModule} from "contracts/0.8.25/sr/SRTypes.sol";

/**
 * @dev Minimal interface for StakingRouter to get module addresses
 */
interface IStakingRouter {
    function getStakingModule(uint256 _stakingModuleId) external view returns (StakingModule memory);
}

/**
 * @dev Minimal interface of a staking module built on BaseModule (CSM, CSM 0x02, CMv2).
 *      Not the legacy NOR/SDVT interface: `getSigningKeys` returns only the pubkeys
 *      and the module exposes `getNodeOperatorOwner`.
 */
interface IBaseModule {
    function getNodeOperatorOwner(uint256 nodeOperatorId) external view returns (address);

    function getSigningKeys(
        uint256 nodeOperatorId,
        uint256 startIndex,
        uint256 keysCount
    ) external view returns (bytes memory);

    function getNodeOperatorSummary(
        uint256 _nodeOperatorId
    )
        external
        view
        returns (
            uint256 targetLimitMode,
            uint256 targetValidatorsCount,
            uint256 stuckValidatorsCount,
            uint256 refundedValidatorsCount,
            uint256 stuckPenaltyEndTimestamp,
            uint256 totalExitedValidators,
            uint256 totalDepositedValidators,
            uint256 depositableValidatorsCount
        );
}

/**
 * @dev Interface for ConsolidationBus to submit consolidation requests
 */
interface IConsolidationBus {
    struct ConsolidationGroup {
        bytes[] sourcePubkeys;
        bytes targetPubkey;
    }

    function addConsolidationRequests(ConsolidationGroup[] calldata groups) external;
}

/**
 * @title ConsolidationController
 * @notice Validates and submits consolidation requests between validators of Curated Module v2.
 *
 * The workflow:
 * 1. CMC allows a Node Operator to submit consolidation batches (all operators are disallowed by default)
 * 2. Node Operator Owner (or the submitter set by the Owner) submits consolidation batches
 *    with source keys of this operator and target keys of any CMv2 operator
 * 3. Contract validates keys and forwards to ConsolidationBus
 */
contract ConsolidationController is AccessControlEnumerableUpgradeable {
    // ==========
    //  Errors
    // ==========

    error ZeroArgument(string name);
    error AdminCannotBeZero();
    error OperatorNotAllowed(uint256 operatorId);
    error OperatorAlreadyAllowed(uint256 operatorId);
    error NotAuthorized(address caller, uint256 operatorId);
    error KeyNotDeposited(uint256 operatorId, uint256 keyIndex);

    // ==========
    //  Events
    // ==========

    event OperatorAllowed(uint256 indexed operatorId);
    event OperatorDisallowed(uint256 indexed operatorId);
    event SubmitterSet(uint256 indexed operatorId, address indexed submitter, address indexed setBy);
    event ConsolidationSubmitted(uint256 indexed sourceOperatorId, ConsolidationGroup[] groups);

    // ==========
    //  Structs
    // ==========

    struct ConsolidationGroup {
        uint256[] sourceKeyIndices;
        uint256 targetOperatorId;
        uint256 targetKeyIndex;
    }

    struct SubmitterInfo {
        address submitter;
        address setBy;
    }

    // ==========
    //  Roles
    // ==========

    bytes32 public constant ALLOW_OPERATOR_ROLE = keccak256("ALLOW_OPERATOR_ROLE");
    bytes32 public constant DISALLOW_OPERATOR_ROLE = keccak256("DISALLOW_OPERATOR_ROLE");

    // ==========
    //  Immutables
    // ==========

    uint256 public constant PUBKEY_LENGTH = 48;

    IStakingRouter internal immutable STAKING_ROUTER;
    IConsolidationBus internal immutable CONSOLIDATION_BUS;
    uint256 internal immutable MODULE_ID;

    // ==========
    //  Storage
    // ==========

    /// @dev mapping(operatorId => allowed to submit consolidation batches)
    mapping(uint256 => bool) internal _allowedOperators;

    /// @dev mapping(operatorId => submitter set by the Node Operator Owner)
    mapping(uint256 => SubmitterInfo) internal _submitters;

    // ==========
    //  Constructor
    // ==========

    constructor(address stakingRouter, address consolidationBus, uint256 _moduleId) {
        if (stakingRouter == address(0)) revert ZeroArgument("stakingRouter");
        if (consolidationBus == address(0)) revert ZeroArgument("consolidationBus");
        if (_moduleId == 0) revert ZeroArgument("moduleId");

        STAKING_ROUTER = IStakingRouter(stakingRouter);
        CONSOLIDATION_BUS = IConsolidationBus(consolidationBus);
        MODULE_ID = _moduleId;

        _disableInitializers();
    }

    /// @notice Initializes the contract.
    /// @param admin Lido DAO Aragon agent contract address.
    /// @dev Proxy initialization method.
    function initialize(address admin) external initializer {
        if (admin == address(0)) revert AdminCannotBeZero();

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // ======================
    //  Allowlist Management
    // ======================

    /**
     * @notice Allows a Node Operator to submit consolidation batches
     * @param operatorId ID of the Node Operator
     * @dev Reverts if caller does not have ALLOW_OPERATOR_ROLE or if the operator is already allowed
     */
    function allowOperator(uint256 operatorId) external onlyRole(ALLOW_OPERATOR_ROLE) {
        if (_allowedOperators[operatorId]) revert OperatorAlreadyAllowed(operatorId);

        _allowedOperators[operatorId] = true;

        emit OperatorAllowed(operatorId);
    }

    /**
     * @notice Disallows a Node Operator from submitting consolidation batches
     * @param operatorId ID of the Node Operator
     * @dev Reverts if caller does not have DISALLOW_OPERATOR_ROLE or if the operator is not allowed
     * @dev Resets the submitter, so the Node Operator Owner has to set it again after the operator is allowed
     * @dev Batches already pending in ConsolidationBus are not affected
     */
    function disallowOperator(uint256 operatorId) external onlyRole(DISALLOW_OPERATOR_ROLE) {
        if (!_allowedOperators[operatorId]) revert OperatorNotAllowed(operatorId);

        delete _allowedOperators[operatorId];
        delete _submitters[operatorId];

        emit OperatorDisallowed(operatorId);
    }

    // =======================
    //  Submitter Management
    // =======================

    /**
     * @notice Sets an additional address authorized to submit consolidation batches on behalf of the Node Operator
     * @param operatorId ID of the Node Operator
     * @param submitter Address of the submitter, or address(0) to reset
     * @dev Caller must be the Node Operator Owner
     * @dev The submitter is valid only while the Owner that set it remains the Node Operator Owner
     */
    function setSubmitter(uint256 operatorId, address submitter) external {
        if (msg.sender != _getModule().getNodeOperatorOwner(operatorId)) {
            revert NotAuthorized(msg.sender, operatorId);
        }

        _submitters[operatorId] = SubmitterInfo(submitter, msg.sender);

        emit SubmitterSet(operatorId, submitter, msg.sender);
    }

    // ==============
    //  View Methods
    // ==============

    /**
     * @notice Checks if a Node Operator is allowed to submit consolidation batches
     * @param operatorId ID of the Node Operator
     * @return True if the operator is allowed
     */
    function isOperatorAllowed(uint256 operatorId) external view returns (bool) {
        return _allowedOperators[operatorId];
    }

    /**
     * @notice Returns the submitter set for a Node Operator
     * @param operatorId ID of the Node Operator
     * @return Submitter address, or address(0) if not set or set by a previous Node Operator Owner
     */
    function getSubmitter(uint256 operatorId) external view returns (address) {
        return _getValidSubmitter(_getModule(), operatorId);
    }

    /**
     * @notice Checks if an account can submit consolidation batches for a Node Operator
     * @param operatorId ID of the Node Operator
     * @param account Address to check
     * @return True if the operator is allowed and the account is its Owner or valid submitter
     */
    function canSubmit(uint256 operatorId, address account) external view returns (bool) {
        return _allowedOperators[operatorId] && _isAuthorized(_getModule(), operatorId, account);
    }

    /**
     * @notice Returns the StakingRouter address
     * @return Address of the StakingRouter
     */
    function getStakingRouter() external view returns (address) {
        return address(STAKING_ROUTER);
    }

    /**
     * @notice Returns the ConsolidationBus address
     * @return Address of the ConsolidationBus
     */
    function getConsolidationBus() external view returns (address) {
        return address(CONSOLIDATION_BUS);
    }

    /**
     * @notice Returns the module ID this controller is bound to
     * @return Module ID
     */
    function moduleId() external view returns (uint256) {
        return MODULE_ID;
    }

    // ============
    //    Submit
    // ============

    /**
     * @notice Submits a consolidation batch after validation
     * @param sourceOperatorId ID of the source Node Operator
     * @param groups Array of consolidation groups, each containing source key indices and a target key
     * @dev Caller must be the Node Operator Owner or its valid submitter
     * @dev Reverts if the operator is not allowed by CMC
     * @dev Forwards the validated batch to ConsolidationBus
     */
    function submitConsolidationBatch(uint256 sourceOperatorId, ConsolidationGroup[] calldata groups) external {
        if (!_allowedOperators[sourceOperatorId]) revert OperatorNotAllowed(sourceOperatorId);

        IBaseModule module = _getModule();

        if (!_isAuthorized(module, sourceOperatorId, msg.sender)) {
            revert NotAuthorized(msg.sender, sourceOperatorId);
        }

        IConsolidationBus.ConsolidationGroup[] memory pubkeyGroups = _getValidatedConsolidationPubkeys(
            module,
            sourceOperatorId,
            groups
        );

        CONSOLIDATION_BUS.addConsolidationRequests(pubkeyGroups);

        emit ConsolidationSubmitted(sourceOperatorId, groups);
    }

    // ==================
    //  Internal Methods
    // ==================

    function _isAuthorized(IBaseModule module, uint256 operatorId, address account) internal view returns (bool) {
        address owner = module.getNodeOperatorOwner(operatorId);
        if (account == owner) return true;

        SubmitterInfo memory info = _submitters[operatorId];
        return info.submitter != address(0) && account == info.submitter && info.setBy == owner;
    }

    function _getValidSubmitter(IBaseModule module, uint256 operatorId) internal view returns (address) {
        SubmitterInfo memory info = _submitters[operatorId];
        if (info.setBy != module.getNodeOperatorOwner(operatorId)) return address(0);
        return info.submitter;
    }

    /**
     * @dev Validates consolidation key sets and returns corresponding pubkeys.
     *      Ensures all referenced keys are deposited.
     */
    function _getValidatedConsolidationPubkeys(
        IBaseModule module,
        uint256 sourceOperatorId,
        ConsolidationGroup[] calldata groups
    ) internal view returns (IConsolidationBus.ConsolidationGroup[] memory pubkeyGroups) {
        uint256 groupsCount = groups.length;
        uint256 sourceTotalDeposited = _getDepositedValidatorsCount(module, sourceOperatorId);

        pubkeyGroups = new IConsolidationBus.ConsolidationGroup[](groupsCount);
        for (uint256 i = 0; i < groupsCount; ++i) {
            pubkeyGroups[i].sourcePubkeys = _validateAndExtractSourceKeys(
                module,
                sourceOperatorId,
                sourceTotalDeposited,
                groups[i].sourceKeyIndices
            );
            pubkeyGroups[i].targetPubkey = _validateAndExtractKey(
                module,
                groups[i].targetOperatorId,
                _getDepositedValidatorsCount(module, groups[i].targetOperatorId),
                groups[i].targetKeyIndex
            );
        }
    }

    function _validateAndExtractSourceKeys(
        IBaseModule module,
        uint256 operatorId,
        uint256 totalDeposited,
        uint256[] calldata keyIndices
    ) internal view returns (bytes[] memory pubkeys) {
        uint256 count = keyIndices.length;
        pubkeys = new bytes[](count);

        for (uint256 i = 0; i < count; ++i) {
            pubkeys[i] = _validateAndExtractKey(module, operatorId, totalDeposited, keyIndices[i]);
        }
    }

    function _validateAndExtractKey(
        IBaseModule module,
        uint256 operatorId,
        uint256 totalDeposited,
        uint256 keyIndex
    ) internal view returns (bytes memory pubkey) {
        if (keyIndex >= totalDeposited) {
            revert KeyNotDeposited(operatorId, keyIndex);
        }

        pubkey = module.getSigningKeys(operatorId, keyIndex, 1);
        assert(pubkey.length == PUBKEY_LENGTH); // Should always be 48 bytes for a single key
    }

    function _getModule() internal view returns (IBaseModule) {
        StakingModule memory sm = STAKING_ROUTER.getStakingModule(MODULE_ID);
        return IBaseModule(sm.stakingModuleAddress);
    }

    function _getDepositedValidatorsCount(
        IBaseModule module,
        uint256 operatorId
    ) internal view returns (uint256 totalDeposited) {
        (, , , , , , totalDeposited, ) = module.getNodeOperatorSummary(operatorId);
    }
}
