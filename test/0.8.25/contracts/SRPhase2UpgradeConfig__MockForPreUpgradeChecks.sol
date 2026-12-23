// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.25;

/// @dev The SRPhase2UpgradeConfig getters that the unit-tested pre-upgrade checks read
contract SRPhase2UpgradeConfig__MockForPreUpgradeChecks {
    address public immutable AGENT;
    address public immutable STAKING_ROUTER;
    address public immutable OLD_DEPOSIT_SECURITY_MODULE;
    address public immutable NEW_DEPOSIT_SECURITY_MODULE;
    address public immutable TOP_UP_DEPOSITOR;
    address public immutable TOP_UP_GATEWAY;
    address public immutable OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY;

    constructor(
        address agent,
        address stakingRouter,
        address oldDepositSecurityModule,
        address newDepositSecurityModule,
        address topUpDepositor,
        address topUpGateway,
        address oldTriggerableWithdrawalsGateway
    ) {
        AGENT = agent;
        STAKING_ROUTER = stakingRouter;
        OLD_DEPOSIT_SECURITY_MODULE = oldDepositSecurityModule;
        NEW_DEPOSIT_SECURITY_MODULE = newDepositSecurityModule;
        TOP_UP_DEPOSITOR = topUpDepositor;
        TOP_UP_GATEWAY = topUpGateway;
        OLD_TRIGGERABLE_WITHDRAWALS_GATEWAY = oldTriggerableWithdrawalsGateway;
    }
}
