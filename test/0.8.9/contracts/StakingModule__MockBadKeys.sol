// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.9;

/// @notice Minimal mock that returns configurable raw bytes for signing keys
contract StakingModule__MockBadKeys {
    bytes private _returned;

    function setReturned(bytes calldata data) external {
        _returned = data;
    }

    /// @dev Every key counts as deposited
    function getNodeOperatorSummary(
        uint256 /* nodeOpId */
    )
        external
        pure
        returns (
            uint256 targetLimitMode,
            uint256 targetValidatorsCount,
            uint256 stuckValidatorsCount,
            uint256 refundedValidatorsCount,
            uint256 stuckPenaltyEndTimestamp,
            uint256 totalExitedValidators,
            uint256 totalDepositedValidators,
            uint256 depositableValidatorsCount
        )
    {
        totalDepositedValidators = type(uint256).max;
    }

    function getSigningKeys(
        uint256 /* nodeOpId */,
        uint256 /* startIndex */,
        uint256 /* keysCount */
    ) external view returns (bytes memory) {
        return _returned;
    }
}
