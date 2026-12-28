// SPDX-FileCopyrightText: 2025 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.9;

import {UnstructuredStorage} from "./lib/UnstructuredStorage.sol";

/**
 * @title Withdrawal Vault EIP-7685 Support
 * @notice Abstract contract providing base functionality for
 *         general-purpose Execution Layer requests.
 * @dev Implements support for the following request types:
 *      - EIP-7002: Withdrawal requests
 *      - EIP-7251: Consolidation requests
 *      - EIP-8483: PQ registration and fork-consolidation requests
 */
abstract contract WithdrawalVaultEIP7685 {
    using UnstructuredStorage for bytes32;

    address public immutable WITHDRAWAL_REQUEST;
    address public immutable CONSOLIDATION_REQUEST;

    /// @dev Storage slot: address pqRegistrationRequest
    /// The EIP-8483 validator registration request predeploy address.
    /// It is zero until `_setPQRegistrationRequest` sets it, and it cannot change afterwards.
    bytes32 internal constant PQ_REGISTRATION_REQUEST_POSITION =
        keccak256("lido.WithdrawalVaultEIP7685.pqRegistrationRequest");

    uint256 internal constant PUBLIC_KEY_LENGTH = 48;
    uint256 internal constant PQ_DATA_LENGTH = 80;
    uint256 internal constant PQ_SIGNATURE_LENGTH = 2264;
    // The migration fork ignores a sweep threshold outside this range, in ETH
    uint256 internal constant MIN_SWEEP_THRESHOLD = 32;
    uint256 internal constant MAX_SWEEP_THRESHOLD = 8192;

    event WithdrawalRequestAdded(bytes request);
    event ConsolidationRequestAdded(bytes request);
    event PQRegistrationRequestAdded(bytes request);
    event PQConsolidationRequestAdded(bytes request);
    event PQRegistrationRequestSet(address pqRegistrationRequest);

    error ZeroAddress();
    error ZeroArgument(string name);
    error ArraysLengthMismatch(uint256 firstArrayLength, uint256 secondArrayLength);
    error FeeReadFailed();
    error FeeInvalidData();
    error IncorrectFee(uint256 requiredFee, uint256 providedFee);
    error RequestAdditionFailed(bytes callData);
    error InvalidPublicKeyLength(bytes pubkey);
    error SourceEqualsTarget(bytes pubkey);
    error InvalidPQDataLength(bytes pqData);
    error InvalidPQSignatureLength(bytes signature);
    error InvalidSweepThreshold(uint16 sweepThreshold);
    error PQRegistrationRequestAlreadySet();
    error PQRegistrationRequestNotSet();

    constructor(address _withdrawalRequest, address _consolidationRequest) {
        _onlyNonZeroAddress(_withdrawalRequest);
        _onlyNonZeroAddress(_consolidationRequest);

        WITHDRAWAL_REQUEST = _withdrawalRequest;
        CONSOLIDATION_REQUEST = _consolidationRequest;
    }

    /// @notice Returns the EIP-8483 validator registration request predeploy address
    /// @return The address, or the zero address while it is not set
    function getPQRegistrationRequest() public view returns (address) {
        return PQ_REGISTRATION_REQUEST_POSITION.getStorageAddress();
    }

    function _addWithdrawalRequests(bytes[] calldata pubkeys, uint64[] calldata amounts) internal {
        uint256 requestsCount = pubkeys.length;
        if (requestsCount == 0) revert ZeroArgument("pubkeys");
        if (requestsCount != amounts.length) revert ArraysLengthMismatch(requestsCount, amounts.length);

        uint256 fee = _getWithdrawalRequestFee();
        _requireExactFee(requestsCount * fee);

        for (uint256 i = 0; i < requestsCount; ++i) {
            _validatePublicKey(pubkeys[i]);
            _callAddWithdrawalRequest(pubkeys[i], amounts[i], fee);
        }
    }

    function _addConsolidationRequests(
        bytes[] calldata sourcePubkeys,
        bytes[] calldata targetPubkeys
    ) internal {
        uint256 requestsCount = sourcePubkeys.length;
        if (requestsCount == 0) revert ZeroArgument("sourcePubkeys");
        if (requestsCount != targetPubkeys.length)
            revert ArraysLengthMismatch(requestsCount, targetPubkeys.length);

        uint256 fee = _getConsolidationRequestFee();
        _requireExactFee(requestsCount * fee);

        for (uint256 i = 0; i < requestsCount; ++i) {
            _validatePublicKey(sourcePubkeys[i]);
            _validatePublicKey(targetPubkeys[i]);
            _callAddConsolidationRequest(sourcePubkeys[i], targetPubkeys[i], fee);
        }
    }

    function _addPQRegistrationRequests(
        bytes[] calldata blsPubkeys,
        bytes[] calldata pqData,
        uint16[] calldata sweepThresholds,
        bytes[] calldata signatures
    ) internal {
        uint256 requestsCount = blsPubkeys.length;
        if (requestsCount == 0) revert ZeroArgument("blsPubkeys");
        if (requestsCount != pqData.length) revert ArraysLengthMismatch(requestsCount, pqData.length);
        if (requestsCount != sweepThresholds.length) revert ArraysLengthMismatch(requestsCount, sweepThresholds.length);
        if (requestsCount != signatures.length) revert ArraysLengthMismatch(requestsCount, signatures.length);

        for (uint256 i = 0; i < requestsCount; ++i) {
            _validatePublicKey(blsPubkeys[i]);
            if (pqData[i].length != PQ_DATA_LENGTH) revert InvalidPQDataLength(pqData[i]);
            if (sweepThresholds[i] < MIN_SWEEP_THRESHOLD || sweepThresholds[i] > MAX_SWEEP_THRESHOLD) {
                revert InvalidSweepThreshold(sweepThresholds[i]);
            }
            if (signatures[i].length != PQ_SIGNATURE_LENGTH) revert InvalidPQSignatureLength(signatures[i]);
            _callAddPQRegistrationRequest(blsPubkeys[i], pqData[i], sweepThresholds[i], signatures[i]);
        }
    }

    function _addPQConsolidationRequests(
        bytes[] calldata sourceBLSPubkeys,
        bytes[] calldata targetBLSPubkeys
    ) internal {
        uint256 requestsCount = sourceBLSPubkeys.length;
        if (requestsCount == 0) revert ZeroArgument("sourceBLSPubkeys");
        if (requestsCount != targetBLSPubkeys.length)
            revert ArraysLengthMismatch(requestsCount, targetBLSPubkeys.length);

        for (uint256 i = 0; i < requestsCount; ++i) {
            _validatePublicKey(sourceBLSPubkeys[i]);
            _validatePublicKey(targetBLSPubkeys[i]);
            if (keccak256(sourceBLSPubkeys[i]) == keccak256(targetBLSPubkeys[i])) revert SourceEqualsTarget(sourceBLSPubkeys[i]);
            _callAddPQConsolidationRequest(sourceBLSPubkeys[i], targetBLSPubkeys[i]);
        }
    }

    function _getWithdrawalRequestFee() internal view returns (uint256) {
        return _getFeeFromContract(WITHDRAWAL_REQUEST);
    }

    function _getConsolidationRequestFee() internal view returns (uint256) {
        return _getFeeFromContract(CONSOLIDATION_REQUEST);
    }

    function _getFeeFromContract(address contractAddress) internal view returns (uint256) {
        (bool success, bytes memory feeData) = contractAddress.staticcall("");

        if (!success) {
            revert FeeReadFailed();
        }

        if (feeData.length != 32) {
            revert FeeInvalidData();
        }

        return abi.decode(feeData, (uint256));
    }

    function _validatePublicKey(bytes calldata pubkey) internal pure {
        if (pubkey.length != PUBLIC_KEY_LENGTH) {
            revert InvalidPublicKeyLength(pubkey);
        }
    }

    function _callAddWithdrawalRequest(bytes calldata pubkey, uint64 amount, uint256 fee) internal {
        bytes memory request = abi.encodePacked(pubkey, amount);
        (bool success,) = WITHDRAWAL_REQUEST.call{value: fee}(request);
        if (!success) {
            revert RequestAdditionFailed(request);
        }

        emit WithdrawalRequestAdded(request);
    }

    function _callAddConsolidationRequest(bytes calldata sourcePubkey, bytes calldata targetPubkey, uint256 fee) internal {
        bytes memory request = abi.encodePacked(sourcePubkey, targetPubkey);
        (bool success,) = CONSOLIDATION_REQUEST.call{value: fee}(request);
        if (!success) {
            revert RequestAdditionFailed(request);
        }

        emit ConsolidationRequestAdded(request);
    }

    function _callAddPQRegistrationRequest(
        bytes calldata blsPubkey,
        bytes calldata pqData,
        uint16 sweepThreshold,
        bytes calldata signature
    ) internal {
        bytes memory request = abi.encodePacked(blsPubkey, pqData, sweepThreshold, signature);
        _callPQRequest(request);

        emit PQRegistrationRequestAdded(request);
    }

    function _callAddPQConsolidationRequest(bytes calldata sourceBLSPubkey, bytes calldata targetBLSPubkey) internal {
        bytes memory request = abi.encodePacked(sourceBLSPubkey, bytes32(0), targetBLSPubkey);
        _callPQRequest(request);

        emit PQConsolidationRequestAdded(request);
    }

    function _callPQRequest(bytes memory request) internal {
        address pqRegistrationRequest = getPQRegistrationRequest();
        if (pqRegistrationRequest == address(0)) revert PQRegistrationRequestNotSet();

        // solhint-disable-next-line avoid-low-level-calls
        (bool success,) = pqRegistrationRequest.call(request);
        // A call to an address without code succeeds, so the request would be silently lost.
        if (!success || pqRegistrationRequest.code.length == 0) {
            revert RequestAdditionFailed(request);
        }
    }

    function _setPQRegistrationRequest(address pqRegistrationRequest) internal {
        _onlyNonZeroAddress(pqRegistrationRequest);
        if (getPQRegistrationRequest() != address(0)) revert PQRegistrationRequestAlreadySet();

        PQ_REGISTRATION_REQUEST_POSITION.setStorageAddress(pqRegistrationRequest);

        emit PQRegistrationRequestSet(pqRegistrationRequest);
    }

    function _requireExactFee(uint256 requiredFee) internal view {
        if (requiredFee != msg.value) {
            revert IncorrectFee(requiredFee, msg.value);
        }
    }

    function _onlyNonZeroAddress(address _address) internal pure {
        if (_address == address(0)) revert ZeroAddress();
    }
}
