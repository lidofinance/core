// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.25;

import {IStakingModule} from "contracts/common/interfaces/IStakingModule.sol";
import {IStakingModuleV2} from "contracts/common/interfaces/IStakingModuleV2.sol";

interface IStakingRouter__LastDepositBlock {
    function getStakingModuleLastDepositBlock(uint256 _stakingModuleId) external view returns (uint256);
}

contract StakingModuleV2__MockForStakingRouter is IStakingModule, IStakingModuleV2 {
    event Mock__TargetValidatorsLimitsUpdated(uint256 _nodeOperatorId, uint256 _targetLimitMode, uint256 _targetLimit);
    event Mock__RefundedValidatorsCountUpdated(uint256 _nodeOperatorId, uint256 _refundedValidatorsCount);
    event Mock__OnRewardsMinted(uint256 _totalShares);
    event Mock__ExitedValidatorsCountUpdated(bytes _nodeOperatorIds, bytes _stuckValidatorsCounts);

    function getType() external view returns (bytes32) {
        return keccak256(abi.encodePacked("staking.module"));
    }

    uint256 private totalExitedValidators__mocked;
    uint256 private totalDepositedValidators__mocked;
    uint256 private depositableValidatorsCount__mocked;

    function getStakingModuleSummary()
        external
        view
        returns (uint256 totalExitedValidators, uint256 totalDepositedValidators, uint256 depositableValidatorsCount)
    {
        totalExitedValidators = totalExitedValidators__mocked;
        totalDepositedValidators = totalDepositedValidators__mocked;
        depositableValidatorsCount = depositableValidatorsCount__mocked;
    }

    function mock__getStakingModuleSummary(
        uint256 totalExitedValidators,
        uint256 totalDepositedValidators,
        uint256 depositableValidatorsCount
    ) external {
        totalExitedValidators__mocked = totalExitedValidators;
        totalDepositedValidators__mocked = totalDepositedValidators;
        depositableValidatorsCount__mocked = depositableValidatorsCount;
    }

    uint256 private nodeOperatorTargetLimitMode__mocked;
    uint256 private nodeOperatorTargetValidatorsCount__mocked;
    uint256 private nodeOperatorStuckValidatorsCount__mocked;
    uint256 private nodeOperatorRefundedValidatorsCount__mocked;
    uint256 private nodeOperatorStuckPenaltyEndTimestamp__mocked;
    uint256 private nodeOperatorNodeOperatorTotalExitedValidators__mocked;
    uint256 private nodeOperatorNodeOperatorTotalDepositedValidators__mocked;
    uint256 private nodeOperatorNodeOperatorDepositableValidatorsCount__mocked;

    function getNodeOperatorSummary(
        uint256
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
        targetLimitMode = nodeOperatorTargetLimitMode__mocked;
        targetValidatorsCount = nodeOperatorTargetValidatorsCount__mocked;
        stuckValidatorsCount = nodeOperatorStuckValidatorsCount__mocked;
        refundedValidatorsCount = nodeOperatorRefundedValidatorsCount__mocked;
        stuckPenaltyEndTimestamp = nodeOperatorStuckPenaltyEndTimestamp__mocked;
        totalExitedValidators = nodeOperatorNodeOperatorTotalExitedValidators__mocked;
        totalDepositedValidators = nodeOperatorNodeOperatorTotalDepositedValidators__mocked;
        depositableValidatorsCount = nodeOperatorNodeOperatorDepositableValidatorsCount__mocked;
    }

    function mock__getNodeOperatorSummary(
        uint256 targetLimitMode,
        uint256 targetValidatorsCount,
        uint256 stuckValidatorsCount,
        uint256 refundedValidatorsCount,
        uint256 stuckPenaltyEndTimestamp,
        uint256 totalExitedValidators,
        uint256 totalDepositedValidators,
        uint256 depositableValidatorsCount
    ) external {
        nodeOperatorTargetLimitMode__mocked = targetLimitMode;
        nodeOperatorTargetValidatorsCount__mocked = targetValidatorsCount;
        nodeOperatorStuckValidatorsCount__mocked = stuckValidatorsCount;
        nodeOperatorRefundedValidatorsCount__mocked = refundedValidatorsCount;
        nodeOperatorStuckPenaltyEndTimestamp__mocked = stuckPenaltyEndTimestamp;
        nodeOperatorNodeOperatorTotalExitedValidators__mocked = totalExitedValidators;
        nodeOperatorNodeOperatorTotalDepositedValidators__mocked = totalDepositedValidators;
        nodeOperatorNodeOperatorDepositableValidatorsCount__mocked = depositableValidatorsCount;
    }

    uint256 private nonce;

    function getNonce() external view returns (uint256) {
        return nonce;
    }

    function mock__getNonce(uint256 newNonce) external {
        nonce = newNonce;
    }

    uint256 private nodeOperatorsCount__mocked;
    uint256 private activeNodeOperatorsCount__mocked;

    function getNodeOperatorsCount() external view returns (uint256) {
        return nodeOperatorsCount__mocked;
    }

    function getActiveNodeOperatorsCount() external view returns (uint256) {
        return activeNodeOperatorsCount__mocked;
    }

    function mock__nodeOperatorsCount(uint256 total, uint256 active) external {
        nodeOperatorsCount__mocked = total;
        activeNodeOperatorsCount__mocked = active;
    }

    function getNodeOperatorIsActive(uint256) external view returns (bool) {
        return true;
    }

    uint256[] private nodeOperatorsIds__mocked;

    function getNodeOperatorIds(uint256, uint256) external view returns (uint256[] memory nodeOperatorIds) {
        return nodeOperatorsIds__mocked;
    }

    function mock__getNodeOperatorIds(uint256[] calldata nodeOperatorsIds) external {
        nodeOperatorsIds__mocked = nodeOperatorsIds;
    }

    bool private onRewardsMintedShouldRevert = false;
    bool private onRewardsMintedShouldRunOutGas = false;

    function onRewardsMinted(uint256 _totalShares) external {
        require(!onRewardsMintedShouldRevert, "revert reason");

        if (onRewardsMintedShouldRunOutGas) {
            revert();
        }

        emit Mock__OnRewardsMinted(_totalShares);
    }

    function mock__revertOnRewardsMinted(bool shouldRevert, bool shouldRunOutOfGas) external {
        onRewardsMintedShouldRevert = shouldRevert;
        onRewardsMintedShouldRunOutGas = shouldRunOutOfGas;
    }

    event Mock__VettedSigningKeysCountDecreased(bytes _nodeOperatorIds, bytes _stuckValidatorsCounts);

    function decreaseVettedSigningKeysCount(
        bytes calldata _nodeOperatorIds,
        bytes calldata _vettedSigningKeysCounts
    ) external {
        emit Mock__VettedSigningKeysCountDecreased(_nodeOperatorIds, _vettedSigningKeysCounts);
    }

    event Mock__StuckValidatorsCountUpdated(bytes _nodeOperatorIds, bytes _stuckValidatorsCounts);

    function updateStuckValidatorsCount(
        bytes calldata _nodeOperatorIds,
        bytes calldata _stuckValidatorsCounts
    ) external {
        emit Mock__StuckValidatorsCountUpdated(_nodeOperatorIds, _stuckValidatorsCounts);
    }

    function updateExitedValidatorsCount(
        bytes calldata _nodeOperatorIds,
        bytes calldata _stuckValidatorsCounts
    ) external {
        emit Mock__ExitedValidatorsCountUpdated(_nodeOperatorIds, _stuckValidatorsCounts);
    }

    function updateTargetValidatorsLimits(
        uint256 _nodeOperatorId,
        uint256 _targetLimitMode,
        uint256 _targetLimit
    ) external {
        emit Mock__TargetValidatorsLimitsUpdated(_nodeOperatorId, _targetLimitMode, _targetLimit);
    }

    event Mock__ValidatorsCountUnsafelyUpdated(uint256 _nodeOperatorId, uint256 _exitedValidatorsCount);

    function unsafeUpdateValidatorsCount(uint256 _nodeOperatorId, uint256 _exitedValidatorsCount) external {
        emit Mock__ValidatorsCountUnsafelyUpdated(_nodeOperatorId, _exitedValidatorsCount);
    }

    function obtainDepositData(
        uint256 _depositsCount,
        bytes calldata
    ) external returns (bytes memory publicKeys, bytes memory signatures) {
        publicKeys = new bytes(48 * _depositsCount);
        signatures = new bytes(96 * _depositsCount);
    }

    // --- Top-up mock data ---

    uint256[] private allocations__mocked;
    bytes[] private pubkeys__mocked;
    bool private pubkeysMocked;
    uint256 private lastDepositBlockProbeModuleId;

    event Mock__LastDepositBlockSeen(uint256 lastDepositBlock);

    event TopUpData(uint256 _amount, uint256[] _keyIndices, uint256[] _operatorIds, uint256[] _topUpLimits);

    /**
     *
     * @param amounts top up values for validators
     */
    function mock__allocateDeposits(uint256[] calldata amounts) external {
        allocations__mocked = amounts;
    }

    /// @dev Makes `allocateDeposits` return these public keys instead of the default ones
    function mock__setPubkeys(bytes[] calldata pubkeys) external {
        pubkeys__mocked = pubkeys;
        pubkeysMocked = true;
    }

    /// @dev The default public key that `allocateDeposits` returns for the allocation at `index`
    function mock__defaultPubkey(uint256 index) public pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encode(index)), bytes16(0));
    }

    /// @dev Makes `allocateDeposits` emit the last deposit block that the router stores for the module
    function mock__probeLastDepositBlock(uint256 moduleId) external {
        lastDepositBlockProbeModuleId = moduleId;
    }

    /**
     * @dev mock method that used for SR.topUp method
     * returns the mocked allocations and one public key per allocation
     *
     */
    function allocateDeposits(
        uint256 _amount,
        uint256[] calldata _keyIndices,
        uint256[] calldata _operatorIds,
        uint256[] calldata _topUpLimits
    ) external returns (bytes[] memory pubkeys, uint256[] memory topUpAmounts) {
        emit TopUpData(_amount, _keyIndices, _operatorIds, _topUpLimits);

        if (lastDepositBlockProbeModuleId != 0) {
            emit Mock__LastDepositBlockSeen(
                IStakingRouter__LastDepositBlock(msg.sender).getStakingModuleLastDepositBlock(
                    lastDepositBlockProbeModuleId
                )
            );
        }

        topUpAmounts = allocations__mocked;
        if (pubkeysMocked) {
            pubkeys = pubkeys__mocked;
        } else {
            pubkeys = new bytes[](topUpAmounts.length);
            for (uint256 i; i < topUpAmounts.length; ++i) {
                pubkeys[i] = mock__defaultPubkey(i);
            }
        }
    }

    event Mock__onExitedAndStuckValidatorsCountsUpdated();

    bool private onExitedAndStuckValidatorsCountsUpdatedShouldRevert = false;
    bool private onExitedAndStuckValidatorsCountsUpdatedShouldRunOutGas = false;

    function onExitedAndStuckValidatorsCountsUpdated() external {
        require(!onExitedAndStuckValidatorsCountsUpdatedShouldRevert, "revert reason");

        if (onExitedAndStuckValidatorsCountsUpdatedShouldRunOutGas) {
            revert();
        }

        emit Mock__onExitedAndStuckValidatorsCountsUpdated();
    }

    function mock__onExitedAndStuckValidatorsCountsUpdated(bool shouldRevert, bool shouldRunOutGas) external {
        onExitedAndStuckValidatorsCountsUpdatedShouldRevert = shouldRevert;
        onExitedAndStuckValidatorsCountsUpdatedShouldRunOutGas = shouldRunOutGas;
    }

    event Mock__WithdrawalCredentialsChanged();

    bool private onWithdrawalCredentialsChangedShouldRevert = false;
    bool private onWithdrawalCredentialsChangedShouldRunOutGas = false;

    function onWithdrawalCredentialsChanged() external {
        require(!onWithdrawalCredentialsChangedShouldRevert, "revert reason");

        if (onWithdrawalCredentialsChangedShouldRunOutGas) {
            revert();
        }

        emit Mock__WithdrawalCredentialsChanged();
    }

    function mock__onWithdrawalCredentialsChanged(bool shouldRevert, bool shouldRunOutGas) external {
        onWithdrawalCredentialsChangedShouldRevert = shouldRevert;
        onWithdrawalCredentialsChangedShouldRunOutGas = shouldRunOutGas;
    }

    uint256 private totalModuleStake_mocked;

    function getTotalModuleStake() external view returns (uint256) {
        return totalModuleStake_mocked;
    }

    function mock__getTotalModuleStake(uint256 _totalModuleStake) external {
        totalModuleStake_mocked = _totalModuleStake;
    }

    uint256 private topUpCapacity_mocked;
    bool private revertOnGetTopUpCapacity_mocked;

    function getTopUpCapacity() external view returns (uint256) {
        require(!revertOnGetTopUpCapacity_mocked, "getTopUpCapacity called");
        return topUpCapacity_mocked;
    }

    function mock__getTopUpCapacity(uint256 _topUpCapacity) external {
        topUpCapacity_mocked = _topUpCapacity;
    }

    function mock__revertOnGetTopUpCapacity(bool shouldRevert) external {
        revertOnGetTopUpCapacity_mocked = shouldRevert;
    }
}
