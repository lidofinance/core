// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.25;

import {IStakingModule} from "contracts/common/interfaces/IStakingModule.sol";
import {IPQRequestGateway} from "./IPQRequestGateway.sol";

interface IPQConsolidationAdapter {
    struct PQConsolidation {
        uint256 sourceNodeOperatorId;
        uint256 sourceKeyIndex;
        uint256 targetNodeOperatorId;
        uint256 targetKeyIndex;
    }

    /// @notice Emitted when a fork-consolidation is requested
    /// @param sourceNodeOperatorId ID of the source's node operator
    /// @param sourceKeyIndex Index of the source key in the key list of its node operator
    /// @param targetNodeOperatorId ID of the target's node operator
    /// @param targetKeyIndex Index of the target key in the key list of its node operator
    event PQConsolidationRequested(
        uint256 indexed sourceNodeOperatorId,
        uint256 sourceKeyIndex,
        uint256 indexed targetNodeOperatorId,
        uint256 targetKeyIndex
    );

    error ZeroArgument(string name);
    error AdminCannotBeZero();
    error EmptyPQConsolidations();
    error InvalidSourcesSortOrder();
    error KeyNotDeposited(uint256 nodeOperatorId, uint256 keyIndex);

    function REGISTER_PQ_CONSOLIDATION_ROLE() external view returns (bytes32);

    function PQ_REQUEST_GATEWAY() external view returns (IPQRequestGateway);

    function STAKING_MODULE() external view returns (IStakingModule);

    /// @notice Sends one fork-consolidation request for each item
    /// @dev Can be called only by a holder of `REGISTER_PQ_CONSOLIDATION_ROLE`
    /// @param pqConsolidations Source key and target key for each request, in strictly increasing order by source
    ///      node operator ID, then by source key index
    function registerPQConsolidations(PQConsolidation[] calldata pqConsolidations) external;
}
