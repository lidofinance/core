// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {UpgradeTemplateBase} from "../utils/UpgradeTemplateBase.sol";

import {SRPhase2PostUpgradeChecks} from "./SRPhase2PostUpgradeChecks.sol";
import {SRPhase2PreUpgradeChecks} from "./SRPhase2PreUpgradeChecks.sol";
import {SRPhase2StakingModulesChecks} from "./SRPhase2StakingModulesChecks.sol";
import {SRPhase2UpgradeConfig} from "./SRPhase2UpgradeConfig.sol";
import {SRPhase2UpgradeParameters} from "./SRPhase2UpgradeTypes.sol";

/// @title SRPhase2UpgradeTemplate
/// @notice Pre/post checks wrapping the SR phase 2 (LIP-38) upgrade vote.
/// @dev All Dual Governance calls of the vote except the daily time window run between `startUpgrade` and
///      `finishUpgrade`, so the post-upgrade checks cover the tiebreaker sealable withdrawal blockers too.
///      The checks themselves live in three contracts deployed before the template, so each contract stays
///      below the EIP-170 limit, and the template initcode with its constructor arguments below the EIP-3860 limit.
contract SRPhase2UpgradeTemplate is UpgradeTemplateBase {
    error ZeroChecksAddress();
    error InvalidChainId(uint256 actual, uint256 expected);

    address public immutable override CONFIG;
    address public immutable PRE_UPGRADE_CHECKS;
    address public immutable POST_UPGRADE_CHECKS;
    /// @notice Pre- and post-upgrade checks of the staking modules
    address public immutable STAKING_MODULES_CHECKS;

    constructor(
        SRPhase2UpgradeParameters memory params,
        address preUpgradeChecks,
        address postUpgradeChecks,
        address stakingModulesChecks,
        uint256 expireSinceInclusive
    ) UpgradeTemplateBase(params.agent, expireSinceInclusive) {
        if (params.chainId != block.chainid) revert InvalidChainId(block.chainid, params.chainId);
        if (
            preUpgradeChecks == address(0) || postUpgradeChecks == address(0) || stakingModulesChecks == address(0)
        ) revert ZeroChecksAddress();

        CONFIG = address(new SRPhase2UpgradeConfig(params));
        PRE_UPGRADE_CHECKS = preUpgradeChecks;
        POST_UPGRADE_CHECKS = postUpgradeChecks;
        STAKING_MODULES_CHECKS = stakingModulesChecks;
    }

    function _validateBeforeUpgrade() internal view override {
        SRPhase2UpgradeConfig config = SRPhase2UpgradeConfig(CONFIG);
        SRPhase2StakingModulesChecks(STAKING_MODULES_CHECKS).validateBefore(config);
        SRPhase2PreUpgradeChecks(PRE_UPGRADE_CHECKS).validate(config);
    }

    function _validateAfterUpgrade() internal view override {
        SRPhase2UpgradeConfig config = SRPhase2UpgradeConfig(CONFIG);
        SRPhase2StakingModulesChecks(STAKING_MODULES_CHECKS).validateAfter(config);
        SRPhase2PostUpgradeChecks(POST_UPGRADE_CHECKS).validate(config);
    }
}
