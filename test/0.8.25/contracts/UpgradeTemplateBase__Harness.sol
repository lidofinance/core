// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.25;

import {UpgradeTemplateBase} from "contracts/upgrade/utils/UpgradeTemplateBase.sol";

contract UpgradeTemplateBase__Harness is UpgradeTemplateBase {
    error BeforeCheckFailed();
    error AfterCheckFailed();

    address public immutable override CONFIG = address(0xC0);
    bool public isBeforeCheckBroken;
    bool public isAfterCheckBroken;

    constructor(address agent, uint256 expireSinceInclusive) UpgradeTemplateBase(agent, expireSinceInclusive) {}

    function mock__breakChecks(bool before, bool afterwards) external {
        isBeforeCheckBroken = before;
        isAfterCheckBroken = afterwards;
    }

    function _validateBeforeUpgrade() internal view override {
        if (isBeforeCheckBroken) revert BeforeCheckFailed();
    }

    function _validateAfterUpgrade() internal view override {
        if (isAfterCheckBroken) revert AfterCheckFailed();
    }
}

/// @dev Makes several calls in one transaction, as the Agent does within one Dual Governance proposal
contract Agent__MockForUpgradeTemplateBase {
    function mock__call(address target, bytes[] calldata calls) external {
        for (uint256 i = 0; i < calls.length; ++i) {
            (bool success, bytes memory result) = target.call(calls[i]);
            if (!success) {
                assembly {
                    revert(add(result, 32), mload(result))
                }
            }
        }
    }
}
