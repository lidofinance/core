// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.25;

import {IStakingModule} from "contracts/common/interfaces/IStakingModule.sol";
import {PausableUntilWithRoles} from "contracts/0.8.25/utils/PausableUntilWithRoles.sol";
import {IPQRequestGateway} from "./interfaces/IPQRequestGateway.sol";
import {IPQConsolidationAdapter} from "./interfaces/IPQConsolidationAdapter.sol";

/// @title PQConsolidationAdapter
/// @notice Entry point for fork-consolidation requests between validators of a staking module
contract PQConsolidationAdapter is IPQConsolidationAdapter, PausableUntilWithRoles {
    bytes32 public constant REGISTER_PQ_CONSOLIDATION_ROLE = keccak256("REGISTER_PQ_CONSOLIDATION_ROLE");

    IPQRequestGateway public immutable PQ_REQUEST_GATEWAY;
    IStakingModule public immutable STAKING_MODULE;

    constructor(address admin, address pqRequestGateway, address stakingModule) {
        if (admin == address(0)) revert AdminCannotBeZero();
        if (pqRequestGateway == address(0)) revert ZeroArgument("pqRequestGateway");
        if (stakingModule == address(0)) revert ZeroArgument("stakingModule");

        PQ_REQUEST_GATEWAY = IPQRequestGateway(pqRequestGateway);
        STAKING_MODULE = IStakingModule(stakingModule);

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @inheritdoc IPQConsolidationAdapter
    function registerPQConsolidations(
        PQConsolidation[] calldata pqConsolidations
    ) external onlyRole(REGISTER_PQ_CONSOLIDATION_ROLE) whenResumed {
        uint256 requestsCount = pqConsolidations.length;
        if (requestsCount == 0) revert EmptyPQConsolidations();

        bytes[] memory sourceBLSPubkeys = new bytes[](requestsCount);
        bytes[] memory targetBLSPubkeys = new bytes[](requestsCount);

        for (uint256 i; i < requestsCount; ++i) {
            PQConsolidation calldata item = pqConsolidations[i];
            _checkSourceOrder(pqConsolidations, i);

            sourceBLSPubkeys[i] = _getDepositedKey(item.sourceNodeOperatorId, item.sourceKeyIndex);
            targetBLSPubkeys[i] = _getDepositedKey(item.targetNodeOperatorId, item.targetKeyIndex);

            emit PQConsolidationRequested({
                sourceNodeOperatorId: item.sourceNodeOperatorId,
                sourceKeyIndex: item.sourceKeyIndex,
                targetNodeOperatorId: item.targetNodeOperatorId,
                targetKeyIndex: item.targetKeyIndex
            });
        }

        PQ_REQUEST_GATEWAY.addPQConsolidationRequests(sourceBLSPubkeys, targetBLSPubkeys);
    }

    function _checkSourceOrder(PQConsolidation[] calldata pqConsolidations, uint256 index) internal pure {
        if (index == 0) return;

        PQConsolidation calldata item = pqConsolidations[index];
        PQConsolidation calldata previous = pqConsolidations[index - 1];

        bool isGreater = item.sourceNodeOperatorId > previous.sourceNodeOperatorId ||
            (item.sourceNodeOperatorId == previous.sourceNodeOperatorId &&
                item.sourceKeyIndex > previous.sourceKeyIndex);
        if (!isGreater) revert InvalidSourcesSortOrder();
    }

    function _getDepositedKey(uint256 nodeOperatorId, uint256 keyIndex) internal view returns (bytes memory) {
        (, , , , , , uint256 depositedKeysCount, ) = STAKING_MODULE.getNodeOperatorSummary(nodeOperatorId);
        if (keyIndex >= depositedKeysCount) revert KeyNotDeposited(nodeOperatorId, keyIndex);

        return STAKING_MODULE.getSigningKeys(nodeOperatorId, keyIndex, 1);
    }
}
