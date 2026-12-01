// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.9;

/// @notice Minimal mock that returns configurable raw bytes for signing keys
contract StakingModule__MockBadKeys {
    bytes private _returned;

    bool private _raw;

    function setReturned(bytes calldata data) external {
        _returned = data;
    }

    /// @notice Return the configured data as the whole return data, without encoding it as `bytes`
    function setRaw(bool raw) external {
        _raw = raw;
    }

    /// @dev Every key counts as deposited
    function getNodeOperatorTotalDepositedKeys(uint256 /* nodeOpId */) external pure returns (uint256) {
        return type(uint256).max;
    }

    function getSigningKeys(
        uint256 /* nodeOpId */,
        uint256 /* startIndex */,
        uint256 /* keysCount */
    ) external view returns (bytes memory) {
        if (_raw) {
            bytes memory data = _returned;
            assembly {
                return(add(data, 32), mload(data))
            }
        }
        return _returned;
    }
}
