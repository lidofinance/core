// SPDX-FileCopyrightText: 2025 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

/**
 * @dev Mock for target staking module (CMv2/NOR) for ConsolidationMigrator tests
 */
contract TargetModule__MockForConsolidationMigrator {
    uint256 public constant PUBKEY_LENGTH = 48;

    struct NodeOperatorData {
        uint256 totalDepositedValidators;
        bytes[] pubkeys;
    }

    // operatorId => data
    mapping(uint256 => NodeOperatorData) internal _operators;

    function mock__setOperatorData(
        uint256 operatorId,
        uint256 totalDepositedValidators,
        bytes[] calldata pubkeys
    ) external {
        _operators[operatorId].totalDepositedValidators = totalDepositedValidators;
        delete _operators[operatorId].pubkeys;
        for (uint256 i = 0; i < pubkeys.length; ++i) {
            _operators[operatorId].pubkeys.push(pubkeys[i]);
        }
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
        NodeOperatorData storage op = _operators[_nodeOperatorId];
        totalDepositedValidators = op.totalDepositedValidators;
        // Other values are zero by default, except one exited validator
        return (0, 0, 0, 0, 0, 1, totalDepositedValidators, 0);
    }

    // CMv2 interface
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

        return pubkeys;
    }
}
