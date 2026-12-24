// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.25;

/**
 * @notice Staking module with the `BaseModule` getters that the PQ registration adapter reads.
 *         Keys are sparse, so a test can set a key at any index, deposited or not.
 */
contract BaseModule__MockForPQRegistrationAdapter {
    mapping(uint256 nodeOperatorId => address) public getNodeOperatorOwner;
    mapping(uint256 nodeOperatorId => uint256) internal depositedKeysCounts;
    mapping(uint256 nodeOperatorId => mapping(uint256 keyIndex => bytes)) internal keys;

    function mock__setNodeOperatorOwner(uint256 _nodeOperatorId, address _owner) external {
        getNodeOperatorOwner[_nodeOperatorId] = _owner;
    }

    function mock__setDepositedKeysCount(uint256 _nodeOperatorId, uint256 _count) external {
        depositedKeysCounts[_nodeOperatorId] = _count;
    }

    function mock__setKey(uint256 _nodeOperatorId, uint256 _keyIndex, bytes calldata _blsPubkey) external {
        keys[_nodeOperatorId][_keyIndex] = _blsPubkey;
    }

    function getSigningKeys(
        uint256 _nodeOperatorId,
        uint256 _startIndex,
        uint256 _keysCount
    ) external view returns (bytes memory) {
        require(_keysCount == 1, "one key only");
        return keys[_nodeOperatorId][_startIndex];
    }

    function getNodeOperatorSummary(
        uint256 _nodeOperatorId
    ) external view returns (uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256) {
        return (0, 0, 0, 0, 0, 1, depositedKeysCounts[_nodeOperatorId], 0);
    }
}
