// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.25;

import {ILidoLocator} from "contracts/common/interfaces/ILidoLocator.sol";

interface IPQRequestGateway {
    /// @notice Emitted when the gateway is shut down
    event Shutdown();

    error ZeroArgument(string name);
    error AdminCannotBeZero();
    error GatewayShutdown();

    function ADD_PQ_REGISTRATION_REQUEST_ROLE() external view returns (bytes32);

    function ADD_PQ_CONSOLIDATION_REQUEST_ROLE() external view returns (bytes32);

    function SHUTDOWN_ROLE() external view returns (bytes32);

    function LOCATOR() external view returns (ILidoLocator);

    /// @notice Returns whether the gateway is shut down
    /// @dev A shutdown is not a pause: `isPaused` does not report it, and a resume does not undo it
    function isShutdown() external view returns (bool);

    /// @notice Sends PQ registration requests to the registration contract
    ///         through `WithdrawalVault`
    /// @dev Can be called only by a holder of `ADD_PQ_REGISTRATION_REQUEST_ROLE`
    /// @param blsPubkeys BLS public keys, 48 bytes each
    /// @param pqData PQ material, 80 bytes for each BLS public key
    /// @param sweepThresholds Sweep thresholds in ETH, one for each BLS public key
    /// @param signatures Proofs of possession, 2264 bytes for each BLS public key
    function addPQRegistrationRequests(
        bytes[] calldata blsPubkeys,
        bytes[] calldata pqData,
        uint16[] calldata sweepThresholds,
        bytes[] calldata signatures
    ) external;

    /// @notice Sends fork-consolidation requests to the registration contract
    ///         through `WithdrawalVault`
    /// @dev Can be called only by a holder of `ADD_PQ_CONSOLIDATION_REQUEST_ROLE`
    /// @param sourceBLSPubkeys BLS public keys of the validators to consolidate, 48 bytes each
    /// @param targetBLSPubkeys BLS public keys of the targets, 48 bytes each, one for each source
    function addPQConsolidationRequests(bytes[] calldata sourceBLSPubkeys, bytes[] calldata targetBLSPubkeys) external;

    /// @notice Stops `addPQRegistrationRequests` and `addPQConsolidationRequests` for good
    /// @dev Can be called only by a holder of `SHUTDOWN_ROLE`, and only once.
    ///      The gateway has no function that undoes a shutdown
    function shutdown() external;
}
