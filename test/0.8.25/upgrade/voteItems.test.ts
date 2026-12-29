import { expect } from "chai";
import { id, Interface } from "ethers";
import { ethers } from "hardhat";
import { encodeCallScript, VoteItem } from "scripts/utils/omnibus";

import { VoteItems__Harness } from "typechain-types";

import { certainAddress } from "lib";

// Written out here, so an edit of the Solidity interfaces cannot change both sides
const SIGNATURES = new Interface([
  "function grantRole(bytes32 role, address account)",
  "function revokeRole(bytes32 role, address account)",
  "function proxy__upgradeTo(address implementation)",
  "function proxy__upgradeToAndCall(address implementation, bytes setup, bool forceCall)",
  "function registerPauser(address pausable, address pauser)",
  "function removeEVMScriptFactory(address factory)",
  "function removeTiebreakerSealableWithdrawalBlocker(address sealable)",
  "function addTiebreakerSealableWithdrawalBlocker(address sealable)",
  "function checkTimeWithinDayTimeAndEmit(uint32 start, uint32 end)",
  "function forward(bytes script)",
]);
const MODULE_PROXY = new Interface(["function proxy__upgradeToAndCall(address implementation, bytes setup)"]);

describe("VoteItems.sol", () => {
  let harness: VoteItems__Harness;

  const target = { name: "the Vault", addr: certainAddress("vote-items:target") };
  const oldOne = { name: "the old Gateway", addr: certainAddress("vote-items:old") };
  const newOne = { name: "the new Gateway", addr: certainAddress("vote-items:new") };
  const governance = certainAddress("vote-items:governance");
  const implementation = certainAddress("vote-items:implementation");

  const plain = (items: { description: string; call: { to: string; data: string } }[]): VoteItem[] =>
    items.map(({ description, call: { to, data } }) => ({ description, call: { to, data } }));
  const item = (description: string, to: string, data: string): VoteItem => ({ description, call: { to, data } });
  const encode = (name: string, args: unknown[]) => SIGNATURES.encodeFunctionData(name, args);

  before(async () => {
    harness = await ethers.deployContract("VoteItems__Harness");
  });

  context("list", () => {
    it("returns exactly the declared number of items, in order", async () => {
      expect(plain(await harness.harness__add(2, 2))).to.deep.equal([
        item("item", "0x0000000000000000000000000000000000000001", "0x00"),
        item("item", "0x0000000000000000000000000000000000000002", "0x01"),
      ]);
      expect(await harness.harness__add(0, 0)).to.deep.equal([]);
    });

    it("reverts when an item is missing or extra", async () => {
      await expect(harness.harness__add(3, 2))
        .to.be.revertedWithCustomError(harness, "InvalidItemsCount")
        .withArgs(2, 3);
      await expect(harness.harness__add(2, 3))
        .to.be.revertedWithCustomError(harness, "InvalidItemsCount")
        .withArgs(3, 2);
    });
  });

  it("builds role items: the role name gives both the text and the role id", async () => {
    const args = [id("PAUSE_ROLE"), newOne.addr];
    const grant = item("Grant PAUSE_ROLE on the Vault to the new Gateway", target.addr, encode("grantRole", args));
    const revoke = item("Revoke PAUSE_ROLE on the Vault from the new Gateway", target.addr, encode("revokeRole", args));

    expect(plain(await harness.harness__roles("PAUSE_ROLE", target, newOne))).to.deep.equal([
      grant,
      revoke,
      // the temporary role: the same account takes it, makes the call and gives it back
      grant,
      item("Call the setter", target.addr, "0xc0ffee"),
      revoke,
    ]);
  });

  it("rejects a role name whose hash is not the role id", async () => {
    await expect(harness.harness__roles("DEFAULT_ADMIN_ROLE", target, newOne))
      .to.be.revertedWithCustomError(harness, "InvalidRoleName")
      .withArgs("DEFAULT_ADMIN_ROLE");
    await expect(harness.harness__roles("", target, newOne)).to.be.revertedWithCustomError(harness, "InvalidRoleName");
  });

  it("builds proxy upgrades for both kinds of proxies", async () => {
    const text = "Upgrade the implementation of the Vault";
    expect(plain(await harness.harness__proxies(target, implementation, "0x1234"))).to.deep.equal([
      item(text, target.addr, encode("proxy__upgradeTo", [implementation])),
      item(
        `${text} and call finalizeUpgrade_v2`,
        target.addr,
        encode("proxy__upgradeToAndCall", [implementation, "0x1234", false]),
      ),
      item(
        `${text} and call finalizeUpgradeV2`,
        target.addr,
        MODULE_PROXY.encodeFunctionData("proxy__upgradeToAndCall", [implementation, "0x1234"]),
      ),
    ]);
  });

  it("builds CircuitBreaker, Easy Track and Dual Governance items", async () => {
    const blockers = "the Dual Governance tiebreaker sealable withdrawal blockers";
    expect(plain(await harness.harness__governance(governance, oldOne, newOne))).to.deep.equal([
      item(
        "Register the CircuitBreaker pauser for the new Gateway",
        governance,
        encode("registerPauser", [newOne.addr, "0x000000000000000000000000000000000000cafe"]),
      ),
      item(
        "Unregister the CircuitBreaker pauser for the old Gateway",
        governance,
        encode("registerPauser", [oldOne.addr, ethers.ZeroAddress]),
      ),
      item("Remove the old Gateway from Easy Track", governance, encode("removeEVMScriptFactory", [oldOne.addr])),
      item(
        `Remove the old Gateway from ${blockers}`,
        governance,
        encode("removeTiebreakerSealableWithdrawalBlocker", [oldOne.addr]),
      ),
      item(
        `Add the new Gateway to ${blockers}`,
        governance,
        encode("addTiebreakerSealableWithdrawalBlocker", [newOne.addr]),
      ),
      item(
        "Check that the proposal executes within the daily time window on the Dual Governance TimeConstraints",
        governance,
        encode("checkTimeWithinDayTimeAndEmit", [50400, 59400]),
      ),
    ]);
  });

  it("does not register a zero pauser, which would remove the live one", async () => {
    await expect(harness.harness__registerPauser(newOne, ethers.ZeroAddress))
      .to.be.revertedWithCustomError(harness, "ZeroPauser")
      .withArgs(newOne.addr);
  });

  it("packs items into one Agent forward in the Aragon script format", async () => {
    const items = [item("a", target.addr, "0x01020304"), item("b", oldOne.addr, "0x"), item("c", newOne.addr, "0xff")];
    const script = encodeCallScript(items.map(({ call }) => call));

    expect(plain(await harness.harness__forward(governance, items))).to.deep.equal([
      item("Forward", governance, encode("forward", [script])),
    ]);
    await expect(harness.harness__forward(governance, [])).to.be.revertedWithCustomError(harness, "EmptyForward");
  });

  it("numbers the descriptions and keeps the calls", async () => {
    const items = [item("a", target.addr, "0x01"), item("b", oldOne.addr, "0x02")];

    expect(plain(await harness.harness__number(items, "1.3.", 1))).to.deep.equal([
      item("1.3.1. a", target.addr, "0x01"),
      item("1.3.2. b", oldOne.addr, "0x02"),
    ]);
    expect((await harness.harness__number(items, "", 9)).map(({ description }) => description)).to.deep.equal([
      "9. a",
      "10. b",
    ]);
  });
});
