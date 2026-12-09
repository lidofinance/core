// SPDX-FileCopyrightText: 2025 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

/**
 * @dev Mock for Curated Module v2 for ConsolidationController tests
 */
contract CuratedModule__MockForConsolidationController {
    uint256 public constant PUBKEY_LENGTH = 48;

    struct NodeOperatorData {
        address owner;
        uint256 totalDepositedValidators;
        bytes[] pubkeys;
    }

    // operatorId => data
    mapping(uint256 => NodeOperatorData) internal _operators;

    function mock__setOperatorData(
        uint256 operatorId,
        address owner,
        uint256 totalDepositedValidators,
        bytes[] calldata pubkeys
    ) external {
        _operators[operatorId].owner = owner;
        _operators[operatorId].totalDepositedValidators = totalDepositedValidators;
        delete _operators[operatorId].pubkeys;
        for (uint256 i = 0; i < pubkeys.length; ++i) {
            _operators[operatorId].pubkeys.push(pubkeys[i]);
        }
    }

    function mock__setOwner(uint256 operatorId, address owner) external {
        _operators[operatorId].owner = owner;
    }

    function getNodeOperatorOwner(uint256 nodeOperatorId) external view returns (address) {
        return _operators[nodeOperatorId].owner;
    }

    function getNodeOperatorSummary(
        uint256 _nodeOperatorId
    )
        external
        view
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
        totalDepositedValidators = _operators[_nodeOperatorId].totalDepositedValidators;
        return (0, 0, 0, 0, 0, 0, totalDepositedValidators, 0);
    }

    function getSigningKeys(
        uint256 _nodeOperatorId,
        uint256 _offset,
        uint256 _limit
    ) external view returns (bytes memory pubkeys) {
        NodeOperatorData storage op = _operators[_nodeOperatorId];

        pubkeys = new bytes(_limit * PUBKEY_LENGTH);

        for (uint256 i = 0; i < _limit; ++i) {
            uint256 keyIndex = _offset + i;
            if (keyIndex < op.pubkeys.length) {
                bytes storage key = op.pubkeys[keyIndex];
                for (uint256 j = 0; j < PUBKEY_LENGTH; ++j) {
                    pubkeys[i * PUBKEY_LENGTH + j] = key[j];
                }
            }
        }
    }
}
