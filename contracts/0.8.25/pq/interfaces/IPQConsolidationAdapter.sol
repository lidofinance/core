// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.25;

import {IStakingModule} from "contracts/common/interfaces/IStakingModule.sol";
import {IPQRequestGateway} from "./IPQRequestGateway.sol";

interface IPQConsolidationAdapter {
    struct PQConsolidation {
        uint256 sourceModuleId;
        uint256 sourceNodeOperatorId;
        uint256 sourceKeyIndex;
        uint256 targetNodeOperatorId;
        uint256 targetKeyIndex;
    }

    /// @notice Emitted when a fork-consolidation is requested
    /// @param sourceModuleId Staking module ID of the source key
    /// @param sourceNodeOperatorId ID of the source's node operator
    /// @param sourceKeyIndex Index of the source key in the key list of its node operator
    /// @param targetNodeOperatorId ID of the target's node operator in the target staking module
    /// @param targetKeyIndex Index of the target key in the key list of its node operator
    event PQConsolidationRequested(
        uint256 indexed sourceModuleId,
        uint256 indexed sourceNodeOperatorId,
        uint256 sourceKeyIndex,
        uint256 indexed targetNodeOperatorId,
        uint256 targetKeyIndex
    );

    error ZeroArgument(string name);
    error AdminCannotBeZero();
    error EmptyPQConsolidations();
    error InvalidSourceModule(uint256 moduleId);
    error InvalidSourcesSortOrder();
    error KeyNotDeposited(uint256 moduleId, uint256 nodeOperatorId, uint256 keyIndex);

    function REGISTER_PQ_CONSOLIDATION_ROLE() external view returns (bytes32);

    function PQ_REQUEST_GATEWAY() external view returns (IPQRequestGateway);

    function TARGET_MODULE_ID() external view returns (uint256);

    /// @notice ID of the second source staking module, or zero if there is none
    function SECOND_SOURCE_MODULE_ID() external view returns (uint256);

    function TARGET_MODULE() external view returns (IStakingModule);

    /// @notice Second source staking module, or the zero address if there is none
    function SECOND_SOURCE_MODULE() external view returns (IStakingModule);

    /// @notice Sends one fork-consolidation request for each item
    /// @dev Can be called only by a holder of `REGISTER_PQ_CONSOLIDATION_ROLE`
    /// @param pqConsolidations Source key and target key for each request, in strictly increasing order of source
    ///      module ID, node operator ID and key index
    function registerPQConsolidations(PQConsolidation[] calldata pqConsolidations) external;
}
