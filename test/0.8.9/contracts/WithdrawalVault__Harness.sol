// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.9;

import {WithdrawalVault} from "contracts/0.8.9/WithdrawalVault.sol";

contract WithdrawalVault__Harness is WithdrawalVault {
    constructor(
        address _lido,
        address _treasury,
        address _triggerableWithdrawalsGateway,
        address _consolidationGateway,
        address _withdrawalRequest,
        address _consolidationRequest,
        address _pqRequestGateway,
        address _pqRegistrationRequest
    )
        WithdrawalVault(
            _lido,
            _treasury,
            _triggerableWithdrawalsGateway,
            _consolidationGateway,
            _withdrawalRequest,
            _consolidationRequest,
            _pqRequestGateway,
            _pqRegistrationRequest
        )
    {}

    function harness__initializeContractVersionTo(uint256 _version) external {
        _initializeContractVersionTo(_version);
    }
}
