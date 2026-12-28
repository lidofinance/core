// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.25;

import {IStakingModule} from "contracts/common/interfaces/IStakingModule.sol";
import {IPQRequestGateway} from "./IPQRequestGateway.sol";

interface IPQRegistrationAdapter {
    struct PQRegistration {
        uint256 keyIndex;
        bytes pqData;
        bytes signature;
    }

    /// @notice Emitted when a registration is requested for a key
    /// @param nodeOperatorId ID of the node operator
    /// @param keyIndex Index of the key in the key list of the node operator
    event PQRegistrationRequested(uint256 indexed nodeOperatorId, uint256 keyIndex);

    /// @notice Emitted when the registrant of a node operator is set or removed
    /// @param nodeOperatorId ID of the node operator
    /// @param registrant New registrant, or the zero address
    event RegistrantSet(uint256 indexed nodeOperatorId, address registrant);

    error ZeroArgument(string name);
    error AdminCannotBeZero();
    error NodeOperatorDoesNotExist();
    error SenderIsNotEligible();
    error SameAddress();
    error EmptyPQRegistrations();
    error KeyNotDeposited(uint256 nodeOperatorId, uint256 keyIndex);
    error InvalidKeyIndicesSortOrder();

    function PQ_REQUEST_GATEWAY() external view returns (IPQRequestGateway);

    function STAKING_MODULE() external view returns (IStakingModule);

    /// @notice Sweep threshold in ETH that the adapter sends with every request
    function SWEEP_THRESHOLD() external view returns (uint16);

    /// @notice Sends one registration request for each listed key of a node operator
    /// @dev Can be called only by the owner address of the node operator or its registrant
    /// @param nodeOperatorId ID of the node operator
    /// @param registrations Key index, PQ material and proof of possession for each key, in strictly increasing order
    ///      of key indices
    function registerPQMaterial(uint256 nodeOperatorId, PQRegistration[] calldata registrations) external;

    /// @notice Sets the registrant of a node operator, or removes it if `registrant` is the zero address
    /// @dev Can be called only by the owner address. The registrant keeps working when the owner address changes,
    ///      until the new owner address replaces or removes it
    /// @param nodeOperatorId ID of the node operator
    /// @param registrant Address that can call `registerPQMaterial` for the node operator
    function setRegistrant(uint256 nodeOperatorId, address registrant) external;

    /// @notice Returns the registrant of a node operator
    /// @param nodeOperatorId ID of the node operator
    /// @return Registrant, or the zero address
    function getRegistrant(uint256 nodeOperatorId) external view returns (address);
}
