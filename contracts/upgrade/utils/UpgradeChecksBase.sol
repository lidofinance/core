// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {IAccessControlEnumerable} from "@openzeppelin/contracts-v5.2/access/extensions/IAccessControlEnumerable.sol";
import {Address} from "@openzeppelin/contracts-v5.2/utils/Address.sol";

import {ICircuitBreaker} from "contracts/common/interfaces/ICircuitBreaker.sol";
import {IOssifiableProxy} from "contracts/common/interfaces/IOssifiableProxy.sol";

import {IDualGovernanceTiebreaker} from "../interfaces/IDualGovernanceTiebreaker.sol";

/// @title UpgradeChecksBase
/// @notice Assertions for the state before and after a vote. Nothing here depends on one release.
/// @dev Every failed comparison names its field. A failed read, e.g. of an address without code, reverts without one.
abstract contract UpgradeChecksBase {
    error InvalidAddress(bytes32 field, address actual, address expected);
    error InvalidUint(bytes32 field, uint256 actual, uint256 expected);
    error InvalidFlag(bytes32 field, address subject);
    error InvalidValue(bytes32 field, bytes actual, bytes expected);

    bytes32 internal constant DEFAULT_ADMIN_ROLE = 0x00;

    function _assertAddress(bytes32 field, address actual, address expected) internal pure {
        if (actual != expected) revert InvalidAddress(field, actual, expected);
    }

    function _assertUint(bytes32 field, uint256 actual, uint256 expected) internal pure {
        if (actual != expected) revert InvalidUint(field, actual, expected);
    }

    //
    // Implementations
    //

    function _assertImplementation(bytes32 field, address proxy, address expected) internal view {
        _assertAddress(field, IOssifiableProxy(proxy).proxy__getImplementation(), expected);
    }

    /// @dev Setting the live implementation again changes nothing, and the checks after the vote would still pass.
    function _assertNotImplementation(bytes32 field, address proxy, address newImplementation) internal view {
        if (IOssifiableProxy(proxy).proxy__getImplementation() == newImplementation) {
            revert InvalidFlag(field, newImplementation);
        }
    }

    /// @dev The candidate and the live contract give the same answer, of any type, e.g. a constructor value that a new
    ///      implementation must keep.
    function _assertSameValue(bytes32 field, address candidate, address live, bytes4 getter) internal view {
        bytes memory actual = Address.functionStaticCall(candidate, abi.encodeWithSelector(getter));
        bytes memory expected = Address.functionStaticCall(live, abi.encodeWithSelector(getter));
        if (actual.length == 0 || keccak256(actual) != keccak256(expected)) {
            revert InvalidValue(field, actual, expected);
        }
    }

    //
    // Roles. The first three assertions check the exact set of holders, so an unexpected extra holder fails too.
    //

    function _assertNoRoleHolder(bytes32 field, IAccessControlEnumerable acl, bytes32 role) internal view {
        _assertUint(field, acl.getRoleMemberCount(role), 0);
    }

    function _assertSingleRoleHolder(bytes32 field, IAccessControlEnumerable acl, bytes32 role, address holder)
        internal
        view
    {
        _assertUint(field, acl.getRoleMemberCount(role), 1);
        _assertRole(field, acl, role, holder);
    }

    function _assertTwoRoleHolders(
        bytes32 field,
        IAccessControlEnumerable acl,
        bytes32 role,
        address first,
        address second
    ) internal view {
        // One holder counted twice would hide the other one
        if (first == second) revert InvalidFlag(field, first);
        _assertUint(field, acl.getRoleMemberCount(role), 2);
        _assertRole(field, acl, role, first);
        _assertRole(field, acl, role, second);
    }

    /// @dev Other holders are allowed.
    function _assertRole(bytes32 field, IAccessControlEnumerable acl, bytes32 role, address holder) internal view {
        if (!acl.hasRole(role, holder)) revert InvalidFlag(field, holder);
    }

    /// @dev Other holders are allowed.
    function _assertNoRole(bytes32 field, IAccessControlEnumerable acl, bytes32 role, address account) internal view {
        if (acl.hasRole(role, account)) revert InvalidFlag(field, account);
    }

    //
    // CircuitBreaker and Dual Governance
    //

    function _assertPauser(bytes32 field, address circuitBreaker, address pausable, address pauser) internal view {
        _assertAddress(field, ICircuitBreaker(circuitBreaker).getPauser(pausable), pauser);
    }

    /// @dev A pause through the CircuitBreaker is single-use and clears the pauser. It stays cleared after the pause ends,
    ///      so a contract that the vote retires may have no pauser.
    function _assertPauserOrCleared(bytes32 field, address circuitBreaker, address pausable, address pauser)
        internal
        view
    {
        address actual = ICircuitBreaker(circuitBreaker).getPauser(pausable);
        if (actual != address(0)) _assertAddress(field, actual, pauser);
    }

    function _assertTiebreakerBlocker(bytes32 field, address dualGovernance, address sealable, bool expected)
        internal
        view
    {
        address[] memory blockers =
            IDualGovernanceTiebreaker(dualGovernance).getTiebreakerDetails().sealableWithdrawalBlockers;

        bool isBlocker = false;
        for (uint256 i = 0; i < blockers.length; ++i) {
            if (blockers[i] == sealable) {
                isBlocker = true;
                break;
            }
        }

        if (isBlocker != expected) revert InvalidFlag(field, sealable);
    }
}
