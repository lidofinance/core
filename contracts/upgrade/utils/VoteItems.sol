// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

pragma solidity 0.8.25;

import {IAccessControl} from "@openzeppelin/contracts-v5.2/access/IAccessControl.sol";
import {Strings} from "@openzeppelin/contracts-v5.2/utils/Strings.sol";

import {ICircuitBreaker} from "contracts/common/interfaces/ICircuitBreaker.sol";
import {IOssifiableProxy} from "contracts/common/interfaces/IOssifiableProxy.sol";

import {IDualGovernanceTiebreaker} from "../interfaces/IDualGovernanceTiebreaker.sol";
import {IEasyTrack} from "../interfaces/IEasyTrack.sol";
import {IForwarder} from "../interfaces/IForwarder.sol";
import {IOssifiableProxyV2} from "../interfaces/IOssifiableProxyV2.sol";
import {ITimeConstraints} from "../interfaces/ITimeConstraints.sol";

import {CallsScriptBuilder} from "./CallScriptBuilder.sol";
import {OmnibusBase} from "./OmnibusBase.sol";

/// @title VoteItems
/// @notice Standard items of a Lido vote. Nothing here depends on one release, so any vote script can use it.
/// @dev The helpers build the description of an item together with its call. A role in the text is always the role of
///      the call, because its id is the hash of the printed name. The names of contracts and finalizers are free text:
///      check every `Named` pair and every finalizer name against its address and calldata.
library VoteItems {
    using CallsScriptBuilder for CallsScriptBuilder.Context;

    error InvalidItemsCount(uint256 actual, uint256 expected);
    error InvalidRoleName(string role);
    error ZeroPauser(address pausable);
    error EmptyForward();

    /// @notice An address and its name in the descriptions, e.g. "the StakingRouter"
    struct Named {
        string name;
        address addr;
    }

    /// @notice A list under construction, with a declared number of items
    struct List {
        OmnibusBase.VoteItem[] items;
        uint256 length;
    }

    //
    // List
    //

    function create(uint256 itemsCount) internal pure returns (List memory self) {
        self.items = new OmnibusBase.VoteItem[](itemsCount);
    }

    function add(List memory self, string memory description, address to, bytes memory data) internal pure {
        uint256 index = self.length++;
        if (index >= self.items.length) revert InvalidItemsCount(self.length, self.items.length);
        self.items[index] = OmnibusBase.VoteItem({
            description: description, call: OmnibusBase.ScriptCall({to: to, data: data})
        });
    }

    /// @notice The finished list. Reverts unless it has exactly the declared number of items.
    function done(List memory self) internal pure returns (OmnibusBase.VoteItem[] memory) {
        if (self.length != self.items.length) revert InvalidItemsCount(self.length, self.items.length);
        return self.items;
    }

    //
    // Roles of OpenZeppelin AccessControl. The role id is the keccak256 hash of the role name. Some contracts put a
    // namespace into the id, e.g. "vaults.VaultHub.": use `add` for them, a wrong id does not revert.
    //

    /// @param role Name of the role, equal to the string its id is the hash of
    function grantRole(List memory self, string memory role, Named memory target, Named memory account) internal pure {
        add(
            self,
            string.concat("Grant ", role, " on ", target.name, " to ", account.name),
            target.addr,
            abi.encodeCall(IAccessControl.grantRole, (_roleId(role), account.addr))
        );
    }

    /// @param role Name of the role, equal to the string its id is the hash of
    function revokeRole(List memory self, string memory role, Named memory target, Named memory account) internal pure {
        add(
            self,
            string.concat("Revoke ", role, " on ", target.name, " from ", account.name),
            target.addr,
            abi.encodeCall(IAccessControl.revokeRole, (_roleId(role), account.addr))
        );
    }

    /// @notice Three items: the account takes the role, makes the call to the target and gives the role back.
    /// @dev Do not use it if the account holds the role before the vote and must keep it.
    function addWithTemporaryRole(
        List memory self,
        string memory role,
        Named memory target,
        Named memory account,
        string memory description,
        bytes memory data
    ) internal pure {
        grantRole(self, role, target, account);
        add(self, description, target.addr, data);
        revokeRole(self, role, target, account);
    }

    /// @dev The id of DEFAULT_ADMIN_ROLE is zero, not a hash.
    function _roleId(string memory role) private pure returns (bytes32 id) {
        id = keccak256(bytes(role));
        if (bytes(role).length == 0 || id == keccak256("DEFAULT_ADMIN_ROLE")) revert InvalidRoleName(role);
    }

    //
    // Proxies
    //

    function upgradeTo(List memory self, Named memory proxy, address implementation) internal pure {
        add(
            self,
            string.concat("Upgrade the implementation of ", proxy.name),
            proxy.addr,
            abi.encodeCall(IOssifiableProxy.proxy__upgradeTo, (implementation))
        );
    }

    /// @notice Upgrade of a core proxy with a finalizer.
    function upgradeToAndCall(
        List memory self,
        Named memory proxy,
        address implementation,
        string memory finalizerName,
        bytes memory finalizerCalldata
    ) internal pure {
        add(
            self,
            string.concat("Upgrade the implementation of ", proxy.name, " and call ", finalizerName),
            proxy.addr,
            abi.encodeCall(IOssifiableProxy.proxy__upgradeToAndCall, (implementation, finalizerCalldata, false))
        );
    }

    /// @notice Upgrade of a staking module proxy with a finalizer.
    function upgradeToAndCallV2(
        List memory self,
        Named memory proxy,
        address implementation,
        string memory finalizerName,
        bytes memory finalizerCalldata
    ) internal pure {
        add(
            self,
            string.concat("Upgrade the implementation of ", proxy.name, " and call ", finalizerName),
            proxy.addr,
            abi.encodeCall(IOssifiableProxyV2.proxy__upgradeToAndCall, (implementation, finalizerCalldata))
        );
    }

    //
    // CircuitBreaker
    //

    function registerPauser(List memory self, address circuitBreaker, Named memory pausable, address pauser)
        internal
        pure
    {
        // The CircuitBreaker takes a zero pauser as a removal
        if (pauser == address(0)) revert ZeroPauser(pausable.addr);
        add(
            self,
            string.concat("Register the CircuitBreaker pauser for ", pausable.name),
            circuitBreaker,
            abi.encodeCall(ICircuitBreaker.registerPauser, (pausable.addr, pauser))
        );
    }

    /// @dev Unregistering a pausable that has no pauser does not revert.
    function unregisterPauser(List memory self, address circuitBreaker, Named memory pausable) internal pure {
        add(
            self,
            string.concat("Unregister the CircuitBreaker pauser for ", pausable.name),
            circuitBreaker,
            abi.encodeCall(ICircuitBreaker.registerPauser, (pausable.addr, address(0)))
        );
    }

    //
    // Easy Track: only the Aragon Voting may change its factories
    //

    function removeEasyTrackFactory(List memory self, address easyTrack, Named memory factory) internal pure {
        add(
            self,
            string.concat("Remove ", factory.name, " from Easy Track"),
            easyTrack,
            abi.encodeCall(IEasyTrack.removeEVMScriptFactory, (factory.addr))
        );
    }

    //
    // Dual Governance: only its admin executor may change the blockers, so these items cannot go through the Agent
    //

    /// @notice Two items: the new contract replaces the old one as a tiebreaker sealable withdrawal blocker.
    function replaceTiebreakerBlocker(
        List memory self,
        address dualGovernance,
        Named memory oldSealable,
        Named memory newSealable
    ) internal pure {
        add(
            self,
            string.concat(
                "Remove ", oldSealable.name, " from the Dual Governance tiebreaker sealable withdrawal blockers"
            ),
            dualGovernance,
            abi.encodeCall(
                IDualGovernanceTiebreaker.removeTiebreakerSealableWithdrawalBlocker, (oldSealable.addr)
            )
        );
        add(
            self,
            string.concat("Add ", newSealable.name, " to the Dual Governance tiebreaker sealable withdrawal blockers"),
            dualGovernance,
            abi.encodeCall(IDualGovernanceTiebreaker.addTiebreakerSealableWithdrawalBlocker, (newSealable.addr))
        );
    }

    /// @notice The proposal reverts outside this daily UTC window, both ends included. Its execution can be retried.
    function addDayTimeWindow(List memory self, address timeConstraints, uint32 startDayTime, uint32 endDayTime)
        internal
        pure
    {
        add(
            self,
            "Check that the proposal executes within the daily time window on the Dual Governance TimeConstraints",
            timeConstraints,
            abi.encodeCall(ITimeConstraints.checkTimeWithinDayTimeAndEmit, (startDayTime, endDayTime))
        );
    }

    //
    // Agent
    //

    /// @notice One item that makes all calls of `items` through a single `forward` of the agent.
    /// @dev The Aragon CallsScript copies the whole script to memory three times for every call in it and never frees
    ///      this memory, so the gas grows about as the fourth power of the number of calls: 0.1M for 20 calls, 3M for
    ///      66, and more than one transaction may use for 100. Split a long list between several items of one Dual
    ///      Governance proposal: they all execute in one transaction.
    function addForward(
        List memory self,
        string memory description,
        address agent,
        OmnibusBase.VoteItem[] memory items
    ) internal pure {
        if (items.length == 0) revert EmptyForward();
        CallsScriptBuilder.Context memory script = CallsScriptBuilder.create();
        for (uint256 i = 0; i < items.length; ++i) {
            // slither-disable-next-line unused-return
            script.addCall(items[i].call.to, items[i].call.data);
        }
        add(self, description, agent, abi.encodeCall(IForwarder.forward, (script.getResult())));
    }

    //
    // Numbers
    //

    /// @notice Puts "<prefix><N>. " before each description, N starts from `first`. Changes `items` in place.
    function number(OmnibusBase.VoteItem[] memory items, string memory prefix, uint256 first)
        internal
        pure
        returns (OmnibusBase.VoteItem[] memory)
    {
        for (uint256 i = 0; i < items.length; ++i) {
            items[i].description = string.concat(prefix, Strings.toString(first + i), ". ", items[i].description);
        }
        return items;
    }
}
