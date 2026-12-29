// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {IUpgradeTemplate} from "../interfaces/IUpgradeTemplate.sol";

/// @title UpgradeTemplateBase
/// @notice The life cycle of an upgrade template: the vote calls `startUpgrade` before its first action and
///         `finishUpgrade` after the last one. Nothing here depends on one release.
/// @dev Only the Agent may call them, once, and both in one transaction, so the whole vote reverts if a check fails.
///      `startUpgrade` stops working at the expiry, which disarms a vote that was not enacted in time.
abstract contract UpgradeTemplateBase is IUpgradeTemplate {
    event UpgradeStarted();
    event UpgradeFinished();

    error ZeroAgent();
    error InvalidExpiry();
    error OnlyAgentCanUpgrade();
    error Expired();
    error StartAlreadyCalledInThisTx();
    error StartAndFinishMustBeInSameTx();
    error UpgradeAlreadyStarted();
    error UpgradeAlreadyFinished();

    uint256 internal constant UPGRADE_NOT_STARTED = 0;
    // keccak256("UpgradeTemplate.upgradeStartedFlag"), a transient slot
    bytes32 internal constant UPGRADE_STARTED_SLOT = 0x35b46117eef044799338cc40f60a0c4c38c26772e3f81f535801c8d814ecc33d;

    address public immutable AGENT;
    uint256 public immutable EXPIRE_SINCE_INCLUSIVE;

    uint256 public upgradeBlockNumber = UPGRADE_NOT_STARTED;
    bool public override isUpgradeFinished;

    constructor(address agent, uint256 expireSinceInclusive) {
        if (agent == address(0)) revert ZeroAgent();
        if (expireSinceInclusive <= block.timestamp) revert InvalidExpiry();

        AGENT = agent;
        EXPIRE_SINCE_INCLUSIVE = expireSinceInclusive;
    }

    function startUpgrade() external {
        if (msg.sender != AGENT) revert OnlyAgentCanUpgrade();
        if (block.timestamp >= EXPIRE_SINCE_INCLUSIVE) revert Expired();
        if (isUpgradeFinished) revert UpgradeAlreadyFinished();
        if (_isStartCalledInThisTx()) revert StartAlreadyCalledInThisTx();
        if (upgradeBlockNumber != UPGRADE_NOT_STARTED) revert UpgradeAlreadyStarted();

        assembly {
            tstore(UPGRADE_STARTED_SLOT, 1)
        }
        upgradeBlockNumber = block.number;

        _validateBeforeUpgrade();
        emit UpgradeStarted();
    }

    function finishUpgrade() external {
        if (msg.sender != AGENT) revert OnlyAgentCanUpgrade();
        if (isUpgradeFinished) revert UpgradeAlreadyFinished();
        if (!_isStartCalledInThisTx()) revert StartAndFinishMustBeInSameTx();

        isUpgradeFinished = true;

        _validateAfterUpgrade();
        emit UpgradeFinished();
    }

    /// @dev Reverts unless the state is the one the first action of the vote expects.
    function _validateBeforeUpgrade() internal virtual;

    /// @dev Reverts unless the state is the one the last action of the vote must leave.
    function _validateAfterUpgrade() internal virtual;

    function _isStartCalledInThisTx() private view returns (bool isStartCalledInThisTx) {
        assembly {
            isStartCalledInThisTx := tload(UPGRADE_STARTED_SLOT)
        }
    }
}
