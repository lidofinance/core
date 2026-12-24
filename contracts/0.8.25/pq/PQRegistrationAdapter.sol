// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.25;

import {IStakingModule} from "contracts/common/interfaces/IStakingModule.sol";
import {PausableUntilWithRoles} from "contracts/0.8.25/utils/PausableUntilWithRoles.sol";
import {IPQRequestGateway} from "./interfaces/IPQRequestGateway.sol";
import {IPQRegistrationAdapter} from "./interfaces/IPQRegistrationAdapter.sol";

interface IBaseModule is IStakingModule {
    function getNodeOperatorOwner(uint256 nodeOperatorId) external view returns (address);
}

/// @title PQRegistrationAdapter
/// @notice Entry point for node operators of a staking module to register PQ material for their validators
contract PQRegistrationAdapter is IPQRegistrationAdapter, PausableUntilWithRoles {
    // The migration fork ignores a sweep threshold outside this range, in ETH
    uint256 internal constant MIN_SWEEP_THRESHOLD = 32;
    uint256 internal constant MAX_SWEEP_THRESHOLD = 8192;

    IPQRequestGateway public immutable PQ_REQUEST_GATEWAY;
    IBaseModule public immutable STAKING_MODULE;
    /// @inheritdoc IPQRegistrationAdapter
    uint16 public immutable SWEEP_THRESHOLD;

    mapping(uint256 nodeOperatorId => address registrant) internal _registrants;

    constructor(address admin, address pqRequestGateway, address stakingModule, uint16 sweepThreshold) {
        if (admin == address(0)) revert AdminCannotBeZero();
        if (pqRequestGateway == address(0)) revert ZeroArgument("pqRequestGateway");
        if (stakingModule == address(0)) revert ZeroArgument("stakingModule");
        if (sweepThreshold < MIN_SWEEP_THRESHOLD || sweepThreshold > MAX_SWEEP_THRESHOLD) {
            revert InvalidSweepThreshold(sweepThreshold);
        }

        PQ_REQUEST_GATEWAY = IPQRequestGateway(pqRequestGateway);
        STAKING_MODULE = IBaseModule(stakingModule);
        SWEEP_THRESHOLD = sweepThreshold;

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @inheritdoc IPQRegistrationAdapter
    function registerPQMaterial(uint256 nodeOperatorId, PQRegistration[] calldata registrations) external whenResumed {
        address owner = _getNodeOperatorOwner(nodeOperatorId);
        if (msg.sender != owner && msg.sender != _registrants[nodeOperatorId]) revert SenderIsNotEligible();

        uint256 requestsCount = registrations.length;
        if (requestsCount == 0) revert EmptyPQRegistrations();

        (, , , , , , uint256 depositedKeysCount, ) = STAKING_MODULE.getNodeOperatorSummary(nodeOperatorId);

        bytes[] memory blsPubkeys = new bytes[](requestsCount);
        bytes[] memory pqData = new bytes[](requestsCount);
        uint16[] memory sweepThresholds = new uint16[](requestsCount);
        bytes[] memory signatures = new bytes[](requestsCount);

        for (uint256 i; i < requestsCount; ++i) {
            uint256 keyIndex = registrations[i].keyIndex;
            if (i != 0 && keyIndex <= registrations[i - 1].keyIndex) revert InvalidKeyIndicesSortOrder();

            // A key must be deposited: an undeposited one can be a copy of another node operator's key.
            if (keyIndex >= depositedKeysCount) revert KeyNotDeposited(nodeOperatorId, keyIndex);

            blsPubkeys[i] = STAKING_MODULE.getSigningKeys(nodeOperatorId, keyIndex, 1);
            pqData[i] = registrations[i].pqData;
            sweepThresholds[i] = SWEEP_THRESHOLD;
            signatures[i] = registrations[i].signature;

            emit PQRegistrationRequested(nodeOperatorId, keyIndex);
        }

        PQ_REQUEST_GATEWAY.addPQRegistrationRequests({
            blsPubkeys: blsPubkeys,
            pqData: pqData,
            sweepThresholds: sweepThresholds,
            signatures: signatures
        });
    }

    /// @inheritdoc IPQRegistrationAdapter
    function setRegistrant(uint256 nodeOperatorId, address registrant) external {
        if (msg.sender != _getNodeOperatorOwner(nodeOperatorId)) revert SenderIsNotEligible();
        if (registrant == _registrants[nodeOperatorId]) revert SameAddress();

        _registrants[nodeOperatorId] = registrant;
        emit RegistrantSet(nodeOperatorId, registrant);
    }

    /// @inheritdoc IPQRegistrationAdapter
    function getRegistrant(uint256 nodeOperatorId) external view returns (address) {
        return _registrants[nodeOperatorId];
    }

    function _getNodeOperatorOwner(uint256 nodeOperatorId) internal view returns (address owner) {
        owner = STAKING_MODULE.getNodeOperatorOwner(nodeOperatorId);
        if (owner == address(0)) revert NodeOperatorDoesNotExist();
    }
}
