// SPDX-FileCopyrightText: 2025 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.9;

import {IERC20}  from "@openzeppelin/contracts-v4.4/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts-v4.4/token/ERC721/IERC721.sol";
import {SafeERC20} from "@openzeppelin/contracts-v4.4/token/ERC20/utils/SafeERC20.sol";
import {Versioned} from "./utils/Versioned.sol";
import {WithdrawalVaultEIP7685} from "./WithdrawalVaultEIP7685.sol";

interface ILido {
    /**
     * @notice A payable function supposed to be called only by WithdrawalVault contract
     * @dev We need a dedicated function because funds received by the default payable function
     * are treated as a user deposit
     */
    function receiveWithdrawals() external payable;
}

/**
 * @title A vault for temporary storage of withdrawals
 */
contract WithdrawalVault is Versioned, WithdrawalVaultEIP7685 {
    using SafeERC20 for IERC20;

    ILido public immutable LIDO;
    address public immutable TREASURY;
    address public immutable TRIGGERABLE_WITHDRAWALS_GATEWAY;
    address public immutable CONSOLIDATION_GATEWAY;
    address public immutable PQ_REQUEST_GATEWAY;
    address public immutable PQ_REGISTRATION_REQUEST_SETTER;

    // Events
    /**
     * Emitted when the ERC20 `token` recovered (i.e. transferred)
     * to the Lido treasury address by `requestedBy` sender.
     */
    event ERC20Recovered(address indexed requestedBy, address indexed token, uint256 amount);

    /**
     * Emitted when the ERC721-compatible `token` (NFT) recovered (i.e. transferred)
     * to the Lido treasury address by `requestedBy` sender.
     */
    event ERC721Recovered(address indexed requestedBy, address indexed token, uint256 tokenId);

    // Errors
    error NotLido();
    error NotTriggerableWithdrawalsGateway();
    error NotConsolidationGateway();
    error NotPQRequestGateway();
    error NotPQRegistrationRequestSetter();
    error NotEnoughEther(uint256 requested, uint256 balance);
    error ZeroAmount();

    /**
     * @param _lido the Lido token (stETH) address
     * @param _treasury the Lido treasury address (see ERC20/ERC721-recovery interfaces)
     * @param _triggerableWithdrawalsGateway the TriggerableWithdrawalsGateway address, the only caller allowed to submit EIP-7002 withdrawal requests
     * @param _consolidationGateway the ConsolidationGateway address, the only caller allowed to submit EIP-7251 consolidation requests
     * @param _pqRequestGateway the PQRequestGateway address, the only caller allowed to submit EIP-8483 requests
     * @param _pqRegistrationRequestSetter the only caller allowed to set the EIP-8483 validator registration request predeploy address
     * @param _withdrawalRequest the EIP-7002 withdrawal request predeploy address
     * @param _consolidationRequest the EIP-7251 consolidation request predeploy address
     */
    constructor(
        address _lido,
        address _treasury,
        address _triggerableWithdrawalsGateway,
        address _consolidationGateway,
        address _pqRequestGateway,
        address _pqRegistrationRequestSetter,
        address _withdrawalRequest,
        address _consolidationRequest
    ) WithdrawalVaultEIP7685(_withdrawalRequest, _consolidationRequest) {
        _onlyNonZeroAddress(_lido);
        _onlyNonZeroAddress(_treasury);
        _onlyNonZeroAddress(_triggerableWithdrawalsGateway);
        _onlyNonZeroAddress(_consolidationGateway);
        _onlyNonZeroAddress(_pqRequestGateway);
        _onlyNonZeroAddress(_pqRegistrationRequestSetter);

        LIDO = ILido(_lido);
        TREASURY = _treasury;
        TRIGGERABLE_WITHDRAWALS_GATEWAY = _triggerableWithdrawalsGateway;
        CONSOLIDATION_GATEWAY = _consolidationGateway;
        PQ_REQUEST_GATEWAY = _pqRequestGateway;
        PQ_REGISTRATION_REQUEST_SETTER = _pqRegistrationRequestSetter;
    }

    /// @dev Ensures the contract’s ETH balance is unchanged.
    modifier preservesEthBalance() {
        uint256 balanceBeforeCall = address(this).balance - msg.value;
        _;
        assert(address(this).balance == balanceBeforeCall);
    }

    /// @notice Initializes the contract. Can be called only once.
    /// @dev Proxy initialization method.
    function initialize() external {
        // Initializations for v0 --> v5
        _checkContractVersion(0);
        _initializeContractVersionTo(5);
    }

    /// @notice Finalizes upgrade to v5 (from v4). Can be called only once.
    /// @dev Reverts on v3, so an upgrade that calls it cannot be enacted before the LIP-46 upgrade to v4.
    function finalizeUpgrade_v5() external {
        // Finalization for v4 --> v5
        _checkContractVersion(4);
        _updateContractVersion(5);
    }

    /**
     * @notice Withdraw `_amount` of accumulated withdrawals to Lido contract
     * @dev Can be called only by the Lido contract
     * @param _amount amount of ETH to withdraw
     */
    function withdrawWithdrawals(uint256 _amount) external {
        if (msg.sender != address(LIDO)) {
            revert NotLido();
        }
        if (_amount == 0) {
            revert ZeroAmount();
        }

        uint256 balance = address(this).balance;
        if (_amount > balance) {
            revert NotEnoughEther(_amount, balance);
        }

        LIDO.receiveWithdrawals{value: _amount}();
    }

    /**
     * Transfers a given `_amount` of an ERC20-token (defined by the `_token` contract address)
     * currently belonging to this contract address to the Lido treasury address.
     *
     * @param _token an ERC20-compatible token
     * @param _amount token amount
     */
    function recoverERC20(IERC20 _token, uint256 _amount) external {
        if (_amount == 0) {
            revert ZeroAmount();
        }

        emit ERC20Recovered(msg.sender, address(_token), _amount);

        _token.safeTransfer(TREASURY, _amount);
    }

    /**
     * Transfers a given token_id of an ERC721-compatible NFT (defined by the token contract address)
     * currently belonging to this contract address to the Lido treasury address.
     *
     * @param _token an ERC721-compatible token
     * @param _tokenId minted token id
     */
    function recoverERC721(IERC721 _token, uint256 _tokenId) external {
        emit ERC721Recovered(msg.sender, address(_token), _tokenId);

        _token.transferFrom(address(this), TREASURY, _tokenId);
    }

    /**
     * @dev Submits EIP-7002 full or partial withdrawal requests for the specified public keys.
     *      Each full withdrawal request instructs a validator to fully withdraw its stake and exit its duties as a validator.
     *      Each partial withdrawal request instructs a validator to withdraw a specified amount of ETH.
     *
     * @param pubkeys An array of 48-byte public keys corresponding to validators requesting withdrawals.
     *
     * @param amounts An array of 8-byte unsigned integers that represent the amounts, denominated in Gwei,
     *                to be withdrawn for each corresponding public key.
     *                For full withdrawal requests, the amount should be set to 0.
     *                For partial withdrawal requests, the amount should be greater than 0.
     *
     * @notice Reverts if:
     *         - The caller is not TriggerableWithdrawalsGateway.
     *         - The provided public key array is empty.
     *         - The provided public key array malformed.
     *         - The provided public key and amount arrays are not of equal length.
     *         - The provided total withdrawal fee value is invalid.
     */
    function addWithdrawalRequests(bytes[] calldata pubkeys, uint64[] calldata amounts)
        external
        payable
        preservesEthBalance
    {
        if (msg.sender != TRIGGERABLE_WITHDRAWALS_GATEWAY) {
            revert NotTriggerableWithdrawalsGateway();
        }

        _addWithdrawalRequests(pubkeys, amounts);
    }

    /**
     * @dev Submits EIP-7251 consolidation requests, one per (source, target) pair.
     *      Each request instructs a validator to consolidate its stake to the target validator.
     *
     * @param sourcePubkeys An array of 48-byte public keys corresponding to validators requesting the consolidation.
     *
     * @param targetPubkeys An array of 48-byte public keys corresponding to validators receiving the consolidation.
     *
     * @notice Reverts if:
     *         - The caller is not ConsolidationGateway.
     *         - The provided public key array is empty.
     *         - The provided public key array malformed.
     *         - The provided source public key and target public key arrays are not of equal length.
     *         - The provided total consolidation fee value is invalid.
     */
    function addConsolidationRequests(
        bytes[] calldata sourcePubkeys,
        bytes[] calldata targetPubkeys
    ) external payable preservesEthBalance {
        if (msg.sender != CONSOLIDATION_GATEWAY) {
            revert NotConsolidationGateway();
        }

        _addConsolidationRequests(sourcePubkeys, targetPubkeys);
    }

    /// @notice Sends PQ registration requests to the registration contract
    /// @dev Can be called only by `PQ_REQUEST_GATEWAY`
    /// @param blsPubkeys BLS public keys, 48 bytes each
    /// @param pqData PQ material, 80 bytes for each BLS public key
    /// @param sweepThresholds Sweep thresholds in ETH, one for each BLS public key
    /// @param signatures Proofs of possession, 2264 bytes for each BLS public key
    function addPQRegistrationRequests(
        bytes[] calldata blsPubkeys,
        bytes[] calldata pqData,
        uint16[] calldata sweepThresholds,
        bytes[] calldata signatures
    ) external {
        _onlyPQRequestGateway();

        _addPQRegistrationRequests(blsPubkeys, pqData, sweepThresholds, signatures);
    }

    /// @notice Sends fork-consolidation requests to the registration contract
    /// @dev Can be called only by `PQ_REQUEST_GATEWAY`
    /// @param sourceBLSPubkeys BLS public keys of the validators to consolidate, 48 bytes each
    /// @param targetBLSPubkeys BLS public keys of the targets, 48 bytes each, one for each source
    function addPQConsolidationRequests(bytes[] calldata sourceBLSPubkeys, bytes[] calldata targetBLSPubkeys) external {
        _onlyPQRequestGateway();

        _addPQConsolidationRequests(sourceBLSPubkeys, targetBLSPubkeys);
    }

    /// @notice Sets the address of the registration contract. Can be called only once.
    /// @dev Can be called only by `PQ_REGISTRATION_REQUEST_SETTER`.
    ///      Until the address is set, `addPQRegistrationRequests` and `addPQConsolidationRequests` revert.
    /// @param pqRegistrationRequest the EIP-8483 validator registration request predeploy address
    function setPQRegistrationRequest(address pqRegistrationRequest) external {
        if (msg.sender != PQ_REGISTRATION_REQUEST_SETTER) {
            revert NotPQRegistrationRequestSetter();
        }

        _setPQRegistrationRequest(pqRegistrationRequest);
    }

    /**
     * @dev Retrieves the current EIP-7002 withdrawal fee.
     * @return The minimum fee required per withdrawal request.
     */
    function getWithdrawalRequestFee() public view returns (uint256) {
        return _getWithdrawalRequestFee();
    }

    /**
     * @dev Retrieves the current EIP-7251 consolidation fee.
     * @return The minimum fee required per consolidation request.
     */
    function getConsolidationRequestFee() external view returns (uint256) {
        return _getConsolidationRequestFee();
    }

    function _onlyPQRequestGateway() internal view {
        if (msg.sender != PQ_REQUEST_GATEWAY) {
            revert NotPQRequestGateway();
        }
    }
}
