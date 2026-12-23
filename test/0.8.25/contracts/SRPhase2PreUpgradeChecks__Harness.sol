// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.25;

import {SRPhase2PreUpgradeChecks} from "contracts/upgrade/sr-phase-2/SRPhase2PreUpgradeChecks.sol";
import {SRPhase2UpgradeConfig} from "contracts/upgrade/sr-phase-2/SRPhase2UpgradeConfig.sol";

contract SRPhase2PreUpgradeChecks__Harness is SRPhase2PreUpgradeChecks {
    function harness__assertDepositSecurityModules(SRPhase2UpgradeConfig config) external view {
        _assertDepositSecurityModules(config);
    }

    function harness__assertReplacedRoutesNotPaused(SRPhase2UpgradeConfig config) external view {
        _assertReplacedRoutesNotPaused(config);
    }
}
