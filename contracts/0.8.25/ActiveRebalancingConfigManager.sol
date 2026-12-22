// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

/* See contracts/COMPILERS.md */
pragma solidity 0.8.25;

interface IOracleDaemonConfig {
    function update(string calldata _key, bytes calldata _value) external;
}

/**
 * @title ActiveRebalancingConfigManager
 * @author Lido
 * @notice Lets the manager update the six `ACTIVE_REBALANCING_*` keys of the OracleDaemonConfig (LIP-38),
 *         each numeric value within bounds fixed at deployment.
 * @dev The OracleDaemonConfig gates every key behind one `CONFIG_MANAGER_ROLE`. This contract holds that role,
 *      so its key list and its bounds are the only limits on the manager. It never adds or removes a key: the
 *      OracleDaemonConfig rejects an update of an absent key. The manager and the bounds are immutable: changing
 *      any of them needs a new deployment and a DAO vote that moves the role to it.
 */
contract ActiveRebalancingConfigManager {
    struct Bounds {
        uint256 min;
        uint256 max;
    }

    struct KeyBounds {
        Bounds rateLimit; // ETH
        Bounds operatorExcessBP;
        Bounds moduleExcessBP;
        Bounds gracePeriodEpochs;
        Bounds maxEthInTransit; // ETH
    }

    string internal constant ACTIVE_REBALANCING_ENABLED = "ACTIVE_REBALANCING_ENABLED";
    string internal constant ACTIVE_REBALANCING_RATE_LIMIT = "ACTIVE_REBALANCING_RATE_LIMIT";
    string internal constant ACTIVE_REBALANCING_OPERATOR_EXCESS_BP = "ACTIVE_REBALANCING_OPERATOR_EXCESS_BP";
    string internal constant ACTIVE_REBALANCING_MODULE_EXCESS_BP = "ACTIVE_REBALANCING_MODULE_EXCESS_BP";
    string internal constant ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS = "ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS";
    string internal constant ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT = "ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT";

    /// @notice The only caller of the setters
    address public immutable MANAGER;
    IOracleDaemonConfig public immutable ORACLE_DAEMON_CONFIG;

    uint256 internal immutable RATE_LIMIT_MIN;
    uint256 internal immutable RATE_LIMIT_MAX;
    uint256 internal immutable OPERATOR_EXCESS_BP_MIN;
    uint256 internal immutable OPERATOR_EXCESS_BP_MAX;
    uint256 internal immutable MODULE_EXCESS_BP_MIN;
    uint256 internal immutable MODULE_EXCESS_BP_MAX;
    uint256 internal immutable GRACE_PERIOD_EPOCHS_MIN;
    uint256 internal immutable GRACE_PERIOD_EPOCHS_MAX;
    uint256 internal immutable MAX_ETH_IN_TRANSIT_MIN;
    uint256 internal immutable MAX_ETH_IN_TRANSIT_MAX;

    error ZeroArgument(string name);
    error SenderNotManager(address sender);
    error InvalidBounds(string key, uint256 min, uint256 max);
    error ValueOutOfBounds(string key, uint256 value, uint256 min, uint256 max);

    /**
     * @param manager The only caller of the setters
     * @param oracleDaemonConfig The OracleDaemonConfig whose keys this contract updates
     * @param bounds Inclusive bounds of the numeric keys
     */
    constructor(address manager, address oracleDaemonConfig, KeyBounds memory bounds) {
        if (manager == address(0)) revert ZeroArgument("manager");
        if (oracleDaemonConfig == address(0)) revert ZeroArgument("oracleDaemonConfig");
        _checkBounds(ACTIVE_REBALANCING_RATE_LIMIT, bounds.rateLimit);
        _checkBounds(ACTIVE_REBALANCING_OPERATOR_EXCESS_BP, bounds.operatorExcessBP);
        _checkBounds(ACTIVE_REBALANCING_MODULE_EXCESS_BP, bounds.moduleExcessBP);
        _checkBounds(ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS, bounds.gracePeriodEpochs);
        _checkBounds(ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT, bounds.maxEthInTransit);

        MANAGER = manager;
        ORACLE_DAEMON_CONFIG = IOracleDaemonConfig(oracleDaemonConfig);
        RATE_LIMIT_MIN = bounds.rateLimit.min;
        RATE_LIMIT_MAX = bounds.rateLimit.max;
        OPERATOR_EXCESS_BP_MIN = bounds.operatorExcessBP.min;
        OPERATOR_EXCESS_BP_MAX = bounds.operatorExcessBP.max;
        MODULE_EXCESS_BP_MIN = bounds.moduleExcessBP.min;
        MODULE_EXCESS_BP_MAX = bounds.moduleExcessBP.max;
        GRACE_PERIOD_EPOCHS_MIN = bounds.gracePeriodEpochs.min;
        GRACE_PERIOD_EPOCHS_MAX = bounds.gracePeriodEpochs.max;
        MAX_ETH_IN_TRANSIT_MIN = bounds.maxEthInTransit.min;
        MAX_ETH_IN_TRANSIT_MAX = bounds.maxEthInTransit.max;
    }

    modifier onlyManager() {
        if (msg.sender != MANAGER) revert SenderNotManager(msg.sender);
        _;
    }

    /// @notice Switches Phase 3 of the oracle exit iterator on or off; no bound applies
    function setEnabled(bool enabled) external onlyManager {
        _update(ACTIVE_REBALANCING_ENABLED, enabled ? 1 : 0);
    }

    /// @notice Sets the max stake rebalancing may exit in one WithdrawalsOracle report, in ETH
    function setRateLimit(uint256 rateLimit) external onlyManager {
        _checkValue(ACTIVE_REBALANCING_RATE_LIMIT, rateLimit, RATE_LIMIT_MIN, RATE_LIMIT_MAX);
        _update(ACTIVE_REBALANCING_RATE_LIMIT, rateLimit);
    }

    /// @notice Sets the operator-level trigger, in basis points of the operator target stake
    function setOperatorExcessBP(uint256 excessBP) external onlyManager {
        _checkValue(ACTIVE_REBALANCING_OPERATOR_EXCESS_BP, excessBP, OPERATOR_EXCESS_BP_MIN, OPERATOR_EXCESS_BP_MAX);
        _update(ACTIVE_REBALANCING_OPERATOR_EXCESS_BP, excessBP);
    }

    /// @notice Sets the module-level trigger, in basis points of the module stake
    function setModuleExcessBP(uint256 excessBP) external onlyManager {
        _checkValue(ACTIVE_REBALANCING_MODULE_EXCESS_BP, excessBP, MODULE_EXCESS_BP_MIN, MODULE_EXCESS_BP_MAX);
        _update(ACTIVE_REBALANCING_MODULE_EXCESS_BP, excessBP);
    }

    /// @notice Sets the new operator grace period, in epochs since its first validator activation
    function setGracePeriodEpochs(uint256 epochs) external onlyManager {
        _checkValue(ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS, epochs, GRACE_PERIOD_EPOCHS_MIN, GRACE_PERIOD_EPOCHS_MAX);
        _update(ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS, epochs);
    }

    /// @notice Sets the max ETH in transit across the protocol up to which rebalancing may add withdrawals, in ETH
    function setMaxEthInTransit(uint256 maxEthInTransit) external onlyManager {
        _checkValue(
            ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT, maxEthInTransit, MAX_ETH_IN_TRANSIT_MIN, MAX_ETH_IN_TRANSIT_MAX
        );
        _update(ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT, maxEthInTransit);
    }

    function getBounds() external view returns (KeyBounds memory) {
        return
            KeyBounds({
                rateLimit: Bounds(RATE_LIMIT_MIN, RATE_LIMIT_MAX),
                operatorExcessBP: Bounds(OPERATOR_EXCESS_BP_MIN, OPERATOR_EXCESS_BP_MAX),
                moduleExcessBP: Bounds(MODULE_EXCESS_BP_MIN, MODULE_EXCESS_BP_MAX),
                gracePeriodEpochs: Bounds(GRACE_PERIOD_EPOCHS_MIN, GRACE_PERIOD_EPOCHS_MAX),
                maxEthInTransit: Bounds(MAX_ETH_IN_TRANSIT_MIN, MAX_ETH_IN_TRANSIT_MAX)
            });
    }

    function _update(string memory key, uint256 value) internal {
        ORACLE_DAEMON_CONFIG.update(key, _encode(value));
    }

    /// @dev The encoding of the existing keys: shortest big-endian, at least one byte (0 is `0x00`, 256 is `0x0100`).
    function _encode(uint256 value) internal pure returns (bytes memory encoded) {
        uint256 length = 1;
        for (uint256 rest = value >> 8; rest != 0; rest >>= 8) {
            ++length;
        }
        encoded = new bytes(length);
        for (uint256 i = length; i != 0; --i) {
            encoded[i - 1] = bytes1(uint8(value));
            value >>= 8;
        }
    }

    function _checkBounds(string memory key, Bounds memory bounds) internal pure {
        if (bounds.min > bounds.max) revert InvalidBounds(key, bounds.min, bounds.max);
    }

    function _checkValue(string memory key, uint256 value, uint256 min, uint256 max) internal pure {
        if (value < min || value > max) revert ValueOutOfBounds(key, value, min, max);
    }
}
