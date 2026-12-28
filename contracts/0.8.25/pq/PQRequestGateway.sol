// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.25;

import {ILidoLocator} from "contracts/common/interfaces/ILidoLocator.sol";
import {PausableUntilWithRoles} from "contracts/0.8.25/utils/PausableUntilWithRoles.sol";
import {IPQRequestGateway} from "./interfaces/IPQRequestGateway.sol";

interface IWithdrawalVault {
    function addPQRegistrationRequests(
        bytes[] calldata blsPubkeys,
        bytes[] calldata pqData,
        uint16[] calldata sweepThresholds,
        bytes[] calldata signatures
    ) external;

    function addPQConsolidationRequests(bytes[] calldata sourceBLSPubkeys, bytes[] calldata targetBLSPubkeys) external;
}

/// @title PQRequestGateway
/// @notice Single entry point for EIP-8483 requests to `WithdrawalVault`, shared by all adapters
contract PQRequestGateway is IPQRequestGateway, PausableUntilWithRoles {
    bytes32 public constant ADD_PQ_REGISTRATION_REQUEST_ROLE = keccak256("ADD_PQ_REGISTRATION_REQUEST_ROLE");
    bytes32 public constant ADD_PQ_CONSOLIDATION_REQUEST_ROLE = keccak256("ADD_PQ_CONSOLIDATION_REQUEST_ROLE");
    bytes32 public constant SHUTDOWN_ROLE = keccak256("SHUTDOWN_ROLE");

    ILidoLocator public immutable LOCATOR;

    /// @inheritdoc IPQRequestGateway
    bool public isShutdown;

    modifier whenNotShutdown() {
        if (isShutdown) revert GatewayShutdown();
        _;
    }

    constructor(address admin, address lidoLocator) {
        if (admin == address(0)) revert AdminCannotBeZero();
        if (lidoLocator == address(0)) revert ZeroArgument("lidoLocator");

        LOCATOR = ILidoLocator(lidoLocator);

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @inheritdoc IPQRequestGateway
    function addPQRegistrationRequests(
        bytes[] calldata blsPubkeys,
        bytes[] calldata pqData,
        uint16[] calldata sweepThresholds,
        bytes[] calldata signatures
    ) external onlyRole(ADD_PQ_REGISTRATION_REQUEST_ROLE) whenNotShutdown whenResumed {
        IWithdrawalVault withdrawalVault = IWithdrawalVault(LOCATOR.withdrawalVault());

        withdrawalVault.addPQRegistrationRequests({
            blsPubkeys: blsPubkeys,
            pqData: pqData,
            sweepThresholds: sweepThresholds,
            signatures: signatures
        });
    }

    /// @inheritdoc IPQRequestGateway
    function addPQConsolidationRequests(
        bytes[] calldata sourceBLSPubkeys,
        bytes[] calldata targetBLSPubkeys
    ) external onlyRole(ADD_PQ_CONSOLIDATION_REQUEST_ROLE) whenNotShutdown whenResumed {
        IWithdrawalVault withdrawalVault = IWithdrawalVault(LOCATOR.withdrawalVault());

        withdrawalVault.addPQConsolidationRequests(sourceBLSPubkeys, targetBLSPubkeys);
    }

    /// @inheritdoc IPQRequestGateway
    function shutdown() external onlyRole(SHUTDOWN_ROLE) whenNotShutdown {
        isShutdown = true;

        emit Shutdown();
    }
}
