// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {ILidoLocator} from "contracts/common/interfaces/ILidoLocator.sol";

import {UpgradeChecksBase} from "../utils/UpgradeChecksBase.sol";

import {SRPhase2UpgradeConfig} from "./SRPhase2UpgradeConfig.sol";

/// @title SRPhase2UpgradeChecksBase
/// @notice Roles, versions and assertions that the SR phase 2 (LIP-38) upgrade checks share.
/// @dev The checks live outside the template to keep each contract below the EIP-170 limit. They are view only
///      and stateless: the template passes its config, and their custom errors bubble up through it.
abstract contract SRPhase2UpgradeChecksBase is UpgradeChecksBase {
    bytes32 internal constant PAUSE_ROLE = keccak256("PAUSE_ROLE");
    bytes32 internal constant RESUME_ROLE = keccak256("RESUME_ROLE");
    bytes32 internal constant TW_EXIT_LIMIT_MANAGER_ROLE = keccak256("TW_EXIT_LIMIT_MANAGER_ROLE");
    bytes32 internal constant ADD_WITHDRAWAL_INTENTS_ROLE = keccak256("ADD_WITHDRAWAL_INTENTS_ROLE");
    bytes32 internal constant CLEAR_WITHDRAWAL_INTENTS_ROLE = keccak256("CLEAR_WITHDRAWAL_INTENTS_ROLE");
    bytes32 internal constant REPORT_VALIDATOR_EXIT_TRIGGERED_ROLE =
        keccak256("REPORT_VALIDATOR_EXIT_TRIGGERED_ROLE");
    bytes32 internal constant REPORT_VALIDATOR_EXITING_STATUS_ROLE =
        keccak256("REPORT_VALIDATOR_EXITING_STATUS_ROLE");
    bytes32 internal constant SUBMIT_REPORT_HASH_ROLE = keccak256("SUBMIT_REPORT_HASH_ROLE");
    /// @dev The role of the VEBO limits that LIP-38 removes from the WithdrawalsOracle
    bytes32 internal constant EXIT_REQUEST_LIMIT_MANAGER_ROLE = keccak256("EXIT_REQUEST_LIMIT_MANAGER_ROLE");
    bytes32 internal constant MANAGE_CONSENSUS_VERSION_ROLE = keccak256("MANAGE_CONSENSUS_VERSION_ROLE");
    /// @dev The role of the live checker that LIP-38 renames; the replacement checker has the new name
    bytes32 internal constant MAX_BALANCE_EXIT_REQUESTED_PER_REPORT_IN_ETH_ROLE =
        keccak256("MAX_BALANCE_EXIT_REQUESTED_PER_REPORT_IN_ETH_ROLE");
    bytes32 internal constant CONFIG_MANAGER_ROLE = keccak256("CONFIG_MANAGER_ROLE");
    bytes32 internal constant MANAGE_FRAME_CONFIG_ROLE = keccak256("MANAGE_FRAME_CONFIG_ROLE");
    bytes32 internal constant STAKING_MODULE_UNVETTING_ROLE = keccak256("STAKING_MODULE_UNVETTING_ROLE");
    bytes32 internal constant TOP_UP_ROLE = keccak256("TOP_UP_ROLE");
    bytes32 internal constant PUBLISH_ROLE = keccak256("PUBLISH_ROLE");
    bytes32 internal constant REMOVE_ROLE = keccak256("REMOVE_ROLE");
    bytes32 internal constant ALLOW_OPERATOR_ROLE = keccak256("ALLOW_OPERATOR_ROLE");
    bytes32 internal constant DISALLOW_OPERATOR_ROLE = keccak256("DISALLOW_OPERATOR_ROLE");

    /// @dev The DSM with `topUpBufferedEther`.
    uint256 internal constant DEPOSIT_SECURITY_MODULE_VERSION = 6;

    /// @dev The StakingRouter implementation is swapped without a reinitializer.
    uint256 internal constant STAKING_ROUTER_CONTRACT_VERSION = 4;

    /// @dev `finalizeUpgrade_v4` moves the WithdrawalsOracle from v3 to v4.
    uint256 internal constant WITHDRAWALS_ORACLE_CONTRACT_VERSION = 4;

    /// @dev Addresses the vote must leave untouched, checked before the vote. The post-upgrade checks pin the new
    ///      locator implementation, and the pre-upgrade hash ties its members to the live ones.
    ///      The WithdrawalsOracle is read through the deprecated `validatorsExitBusOracle()` alias: the live
    ///      locator before the vote has no `withdrawalsOracle()` getter.
    function _assertUnchangedLocatorMembers(SRPhase2UpgradeConfig config, ILidoLocator locator) internal view {
        _assertAddress("locator-staking-router", locator.stakingRouter(), config.STAKING_ROUTER());
        _assertAddress("locator-withdrawal-vault", locator.withdrawalVault(), config.WITHDRAWAL_VAULT());
        _assertAddress("locator-withdrawal-queue", locator.withdrawalQueue(), config.WITHDRAWAL_QUEUE());
        _assertAddress("locator-wo", locator.validatorsExitBusOracle(), config.WITHDRAWALS_ORACLE());
        _assertAddress("locator-daemon-config", locator.oracleDaemonConfig(), config.ORACLE_DAEMON_CONFIG());
    }
}
