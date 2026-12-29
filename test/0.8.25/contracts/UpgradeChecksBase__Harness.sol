// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.25;

import {AccessControlEnumerable} from "@openzeppelin/contracts-v5.2/access/extensions/AccessControlEnumerable.sol";
import {IAccessControlEnumerable} from "@openzeppelin/contracts-v5.2/access/extensions/IAccessControlEnumerable.sol";

import {IDualGovernanceTiebreaker} from "contracts/upgrade/interfaces/IDualGovernanceTiebreaker.sol";
import {UpgradeChecksBase} from "contracts/upgrade/utils/UpgradeChecksBase.sol";

contract UpgradeChecksBase__Harness is UpgradeChecksBase {
    function harness__address(address actual, address expected) external pure {
        _assertAddress("field", actual, expected);
    }

    function harness__uint(uint256 actual, uint256 expected) external pure {
        _assertUint("field", actual, expected);
    }

    function harness__implementation(address proxy, address expected) external view {
        _assertImplementation("field", proxy, expected);
    }

    function harness__notImplementation(address proxy, address newImplementation) external view {
        _assertNotImplementation("field", proxy, newImplementation);
    }

    function harness__sameValue(address candidate, address live, bytes4 getter) external view {
        _assertSameValue("field", candidate, live, getter);
    }

    function harness__noRoleHolder(IAccessControlEnumerable acl, bytes32 role) external view {
        _assertNoRoleHolder("field", acl, role);
    }

    function harness__singleRoleHolder(IAccessControlEnumerable acl, bytes32 role, address holder) external view {
        _assertSingleRoleHolder("field", acl, role, holder);
    }

    function harness__twoRoleHolders(
        IAccessControlEnumerable acl,
        bytes32 role,
        address first,
        address second
    ) external view {
        _assertTwoRoleHolders("field", acl, role, first, second);
    }

    function harness__role(IAccessControlEnumerable acl, bytes32 role, address holder) external view {
        _assertRole("field", acl, role, holder);
    }

    function harness__noRole(IAccessControlEnumerable acl, bytes32 role, address account) external view {
        _assertNoRole("field", acl, role, account);
    }

    function harness__pauser(address circuitBreaker, address pausable, address pauser) external view {
        _assertPauser("field", circuitBreaker, pausable, pauser);
    }

    function harness__pauserOrCleared(address circuitBreaker, address pausable, address pauser) external view {
        _assertPauserOrCleared("field", circuitBreaker, pausable, pauser);
    }

    function harness__tiebreakerBlocker(address dualGovernance, address sealable, bool expected) external view {
        _assertTiebreakerBlocker("field", dualGovernance, sealable, expected);
    }
}

/// @dev One contract that answers every call the assertions make
contract Protocol__MockForUpgradeChecksBase is AccessControlEnumerable {
    address public proxy__getImplementation;
    uint256 public immutable SOME_VALUE;
    string public someName;
    mapping(address => address) public getPauser;
    address[] internal _blockers;

    constructor(address admin, uint256 someValue, string memory name) {
        someName = name;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        SOME_VALUE = someValue;
    }

    function mock__set(address implementation, address pausable, address pauser, address[] calldata blockers) external {
        proxy__getImplementation = implementation;
        getPauser[pausable] = pauser;
        _blockers = blockers;
    }

    /// @dev Answers an unknown getter with nothing
    fallback() external {}

    function getTiebreakerDetails() external view returns (IDualGovernanceTiebreaker.TiebreakerDetails memory details) {
        details.sealableWithdrawalBlockers = _blockers;
    }
}
