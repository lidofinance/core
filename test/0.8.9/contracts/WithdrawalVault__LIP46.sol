// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.9;

import {WithdrawalVault} from "contracts/0.8.9/WithdrawalVault.sol";

/// @dev The vault that the LIP-46 upgrade installs. Version 5 differs from it only by the finalizer.
contract WithdrawalVault__LIP46 is WithdrawalVault {
    constructor(
        address _lido,
        address _treasury,
        address _triggerableWithdrawalsGateway,
        address _consolidationGateway,
        address _pqRequestGateway,
        address _pqRegistrationRequestSetter,
        address _withdrawalRequest,
        address _consolidationRequest
    )
        WithdrawalVault(
            _lido,
            _treasury,
            _triggerableWithdrawalsGateway,
            _consolidationGateway,
            _pqRequestGateway,
            _pqRegistrationRequestSetter,
            _withdrawalRequest,
            _consolidationRequest
        )
    {}

    function finalizeUpgrade_v4() external {
        _checkContractVersion(3);
        _updateContractVersion(4);
    }
}
