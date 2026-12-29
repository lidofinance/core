// SPDX-License-Identifier: UNLICENSED
// for testing purposes only

pragma solidity 0.8.25;

import {OmnibusBase} from "contracts/upgrade/utils/OmnibusBase.sol";
import {VoteItems} from "contracts/upgrade/utils/VoteItems.sol";

contract VoteItems__Harness {
    using VoteItems for VoteItems.List;
    using VoteItems for OmnibusBase.VoteItem[];

    function harness__add(uint256 declared, uint256 added) external pure returns (OmnibusBase.VoteItem[] memory) {
        VoteItems.List memory list = VoteItems.create(declared);
        for (uint256 i = 0; i < added; ++i) {
            list.add("item", address(uint160(i + 1)), abi.encodePacked(uint8(i)));
        }
        return list.done();
    }

    function harness__roles(
        string calldata role,
        VoteItems.Named calldata target,
        VoteItems.Named calldata account
    ) external pure returns (OmnibusBase.VoteItem[] memory) {
        VoteItems.List memory list = VoteItems.create(5);
        list.grantRole(role, target, account);
        list.revokeRole(role, target, account);
        list.addWithTemporaryRole(role, target, account, "Call the setter", hex"c0ffee");
        return list.done();
    }

    function harness__proxies(
        VoteItems.Named calldata proxy,
        address implementation,
        bytes calldata setup
    ) external pure returns (OmnibusBase.VoteItem[] memory) {
        VoteItems.List memory list = VoteItems.create(3);
        list.upgradeTo(proxy, implementation);
        list.upgradeToAndCall(proxy, implementation, "finalizeUpgrade_v2", setup);
        list.upgradeToAndCallV2(proxy, implementation, "finalizeUpgradeV2", setup);
        return list.done();
    }

    function harness__governance(
        address target,
        VoteItems.Named calldata oldOne,
        VoteItems.Named calldata newOne
    ) external pure returns (OmnibusBase.VoteItem[] memory) {
        VoteItems.List memory list = VoteItems.create(6);
        list.registerPauser(target, newOne, address(0xCAFE));
        list.unregisterPauser(target, oldOne);
        list.removeEasyTrackFactory(target, oldOne);
        list.replaceTiebreakerBlocker(target, oldOne, newOne);
        list.addDayTimeWindow(target, 50400, 59400);
        return list.done();
    }

    function harness__registerPauser(
        VoteItems.Named calldata pausable,
        address pauser
    ) external pure returns (OmnibusBase.VoteItem[] memory) {
        VoteItems.List memory list = VoteItems.create(1);
        list.registerPauser(address(1), pausable, pauser);
        return list.done();
    }

    function harness__forward(
        address agent,
        OmnibusBase.VoteItem[] calldata items
    ) external pure returns (OmnibusBase.VoteItem[] memory) {
        VoteItems.List memory list = VoteItems.create(1);
        list.addForward("Forward", agent, items);
        return list.done();
    }

    function harness__number(
        OmnibusBase.VoteItem[] calldata items,
        string calldata prefix,
        uint256 first
    ) external pure returns (OmnibusBase.VoteItem[] memory) {
        OmnibusBase.VoteItem[] memory copy = items;
        return copy.number(prefix, first);
    }
}
