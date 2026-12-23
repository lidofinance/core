// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.25;

import {IStakingModule} from "contracts/common/interfaces/IStakingModule.sol";
import {PausableUntilWithRoles} from "contracts/0.8.25/utils/PausableUntilWithRoles.sol";
import {ModuleStateConfig} from "contracts/0.8.25/sr/SRTypes.sol";
import {IPQRequestGateway} from "./interfaces/IPQRequestGateway.sol";
import {IPQConsolidationAdapter} from "./interfaces/IPQConsolidationAdapter.sol";

interface IStakingRouter {
    function getStakingModuleStateConfig(
        uint256 _stakingModuleId
    ) external view returns (ModuleStateConfig memory stateConfig);
}

/// @title PQConsolidationAdapter
/// @notice Entry point for fork-consolidation requests into validators of the target staking module
contract PQConsolidationAdapter is IPQConsolidationAdapter, PausableUntilWithRoles {
    bytes32 public constant REGISTER_PQ_CONSOLIDATION_ROLE = keccak256("REGISTER_PQ_CONSOLIDATION_ROLE");

    IPQRequestGateway public immutable PQ_REQUEST_GATEWAY;
    uint256 public immutable TARGET_MODULE_ID;
    /// @inheritdoc IPQConsolidationAdapter
    uint256 public immutable SECOND_SOURCE_MODULE_ID;
    IStakingModule public immutable TARGET_MODULE;
    /// @inheritdoc IPQConsolidationAdapter
    IStakingModule public immutable SECOND_SOURCE_MODULE;

    constructor(
        address admin,
        address stakingRouter,
        address pqRequestGateway,
        uint256 targetModuleId,
        uint256 secondSourceModuleId
    ) {
        if (admin == address(0)) revert AdminCannotBeZero();
        if (stakingRouter == address(0)) revert ZeroArgument("stakingRouter");
        if (pqRequestGateway == address(0)) revert ZeroArgument("pqRequestGateway");
        if (targetModuleId == 0) revert ZeroArgument("targetModuleId");

        PQ_REQUEST_GATEWAY = IPQRequestGateway(pqRequestGateway);
        TARGET_MODULE_ID = targetModuleId;
        SECOND_SOURCE_MODULE_ID = secondSourceModuleId;

        IStakingRouter router = IStakingRouter(stakingRouter);
        TARGET_MODULE = IStakingModule(router.getStakingModuleStateConfig(targetModuleId).moduleAddress);
        if (secondSourceModuleId != 0) {
            SECOND_SOURCE_MODULE = IStakingModule(
                router.getStakingModuleStateConfig(secondSourceModuleId).moduleAddress
            );
        }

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
            _checkSourceModule(item.sourceModuleId);
            _checkSourceOrder(pqConsolidations, i);

            sourceBLSPubkeys[i] = _getDepositedKey(item.sourceModuleId, item.sourceNodeOperatorId, item.sourceKeyIndex);
            targetBLSPubkeys[i] = _getDepositedKey(TARGET_MODULE_ID, item.targetNodeOperatorId, item.targetKeyIndex);

            emit PQConsolidationRequested({
                sourceModuleId: item.sourceModuleId,
                sourceNodeOperatorId: item.sourceNodeOperatorId,
                sourceKeyIndex: item.sourceKeyIndex,
                targetNodeOperatorId: item.targetNodeOperatorId,
                targetKeyIndex: item.targetKeyIndex
            });
        }

        PQ_REQUEST_GATEWAY.addPQConsolidationRequests(sourceBLSPubkeys, targetBLSPubkeys);
    }

    function _checkSourceModule(uint256 moduleId) internal view {
        if (moduleId == TARGET_MODULE_ID) return;
        // A zero `SECOND_SOURCE_MODULE_ID` means there is no second module, not that ID 0 is a source.
        if (moduleId == 0 || moduleId != SECOND_SOURCE_MODULE_ID) revert InvalidSourceModule(moduleId);
    }

    function _checkSourceOrder(PQConsolidation[] calldata pqConsolidations, uint256 index) internal pure {
        if (index == 0) return;

        PQConsolidation calldata item = pqConsolidations[index];
        PQConsolidation calldata previous = pqConsolidations[index - 1];

        bool isGreater = item.sourceModuleId > previous.sourceModuleId ||
            (item.sourceModuleId == previous.sourceModuleId &&
                (item.sourceNodeOperatorId > previous.sourceNodeOperatorId ||
                    (item.sourceNodeOperatorId == previous.sourceNodeOperatorId &&
                        item.sourceKeyIndex > previous.sourceKeyIndex)));
        if (!isGreater) revert InvalidSourcesSortOrder();
    }

    function _getDepositedKey(
        uint256 moduleId,
        uint256 nodeOperatorId,
        uint256 keyIndex
    ) internal view returns (bytes memory) {
        IStakingModule stakingModule = moduleId == TARGET_MODULE_ID ? TARGET_MODULE : SECOND_SOURCE_MODULE;

        (, , , , , , uint256 depositedKeysCount, ) = stakingModule.getNodeOperatorSummary(nodeOperatorId);
        if (keyIndex >= depositedKeysCount) revert KeyNotDeposited(moduleId, nodeOperatorId, keyIndex);

        return stakingModule.getSigningKeys(nodeOperatorId, keyIndex, 1);
    }
}
