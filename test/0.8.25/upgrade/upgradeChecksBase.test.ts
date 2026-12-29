import { expect } from "chai";
import { encodeBytes32String, id, ZeroAddress, zeroPadValue } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { Protocol__MockForUpgradeChecksBase, UpgradeChecksBase__Harness } from "typechain-types";

import { certainAddress } from "lib";

import { Snapshot } from "test/suite";

const FIELD = encodeBytes32String("field");
const ROLE = id("SOME_ROLE");

describe("UpgradeChecksBase.sol", () => {
  let checks: UpgradeChecksBase__Harness;
  let protocol: Protocol__MockForUpgradeChecksBase;
  let admin: HardhatEthersSigner;
  let first: HardhatEthersSigner;
  let second: HardhatEthersSigner;
  let third: HardhatEthersSigner;

  let originalState: string;

  const implementation = certainAddress("upgrade-checks:implementation");
  const pausable = certainAddress("upgrade-checks:pausable");
  const pauser = certainAddress("upgrade-checks:pauser");
  const blocker = certainAddress("upgrade-checks:blocker");
  const other = certainAddress("upgrade-checks:other");

  before(async () => {
    [admin, first, second, third] = await ethers.getSigners();
    checks = await ethers.deployContract("UpgradeChecksBase__Harness");
    protocol = await ethers.deployContract("Protocol__MockForUpgradeChecksBase", [admin, 7, "queue"]);
    await protocol.mock__set(implementation, pausable, pauser, [other, blocker]);
  });

  beforeEach(async () => (originalState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(originalState));

  it("compares addresses, numbers and implementations", async () => {
    await checks.harness__address(pauser, pauser);
    await expect(checks.harness__address(pauser, other))
      .to.be.revertedWithCustomError(checks, "InvalidAddress")
      .withArgs(FIELD, pauser, other);

    await checks.harness__uint(7, 7);
    await expect(checks.harness__uint(7, 8)).to.be.revertedWithCustomError(checks, "InvalidUint").withArgs(FIELD, 7, 8);

    await checks.harness__implementation(protocol, implementation);
    await expect(checks.harness__implementation(protocol, other))
      .to.be.revertedWithCustomError(checks, "InvalidAddress")
      .withArgs(FIELD, implementation, other);
  });

  it("requires a new implementation that keeps the values of the live contract", async () => {
    await checks.harness__notImplementation(protocol, other);
    await expect(checks.harness__notImplementation(protocol, implementation))
      .to.be.revertedWithCustomError(checks, "InvalidFlag")
      .withArgs(FIELD, implementation);

    const getters = {
      value: protocol.interface.getFunction("SOME_VALUE").selector,
      name: protocol.interface.getFunction("someName").selector,
    };
    const deploy = (value: number, name: string) =>
      ethers.deployContract("Protocol__MockForUpgradeChecksBase", [admin, value, name]);

    const same = await deploy(7, "queue");
    await checks.harness__sameValue(same, protocol, getters.value);
    await checks.harness__sameValue(same, protocol, getters.name);

    const different = await deploy(8, "quote");
    await expect(checks.harness__sameValue(different, protocol, getters.value))
      .to.be.revertedWithCustomError(checks, "InvalidValue")
      .withArgs(FIELD, zeroPadValue("0x08", 32), zeroPadValue("0x07", 32));
    // a string of the same length differs only after the first two words of the answer
    await expect(checks.harness__sameValue(different, protocol, getters.name)).to.be.revertedWithCustomError(
      checks,
      "InvalidValue",
    );

    // no code, or no answer: a failed read is not an equal value
    await expect(checks.harness__sameValue(other, protocol, getters.value)).to.be.reverted;
    await expect(checks.harness__sameValue(same, protocol, "0xdeadbeef"))
      .to.be.revertedWithCustomError(checks, "InvalidValue")
      .withArgs(FIELD, "0x", "0x");
  });

  it("requires the exact set of role holders", async () => {
    await checks.harness__noRoleHolder(protocol, ROLE);

    await protocol.grantRole(ROLE, first);
    await checks.harness__singleRoleHolder(protocol, ROLE, first);
    await expect(checks.harness__noRoleHolder(protocol, ROLE))
      .to.be.revertedWithCustomError(checks, "InvalidUint")
      .withArgs(FIELD, 1, 0);
    await expect(checks.harness__singleRoleHolder(protocol, ROLE, second))
      .to.be.revertedWithCustomError(checks, "InvalidFlag")
      .withArgs(FIELD, second);

    await protocol.grantRole(ROLE, second);
    await checks.harness__twoRoleHolders(protocol, ROLE, first, second);
    // an extra holder next to the right one
    await expect(checks.harness__singleRoleHolder(protocol, ROLE, first))
      .to.be.revertedWithCustomError(checks, "InvalidUint")
      .withArgs(FIELD, 2, 1);
    await expect(checks.harness__twoRoleHolders(protocol, ROLE, first, third))
      .to.be.revertedWithCustomError(checks, "InvalidFlag")
      .withArgs(FIELD, third);

    // the same account twice must not hide the other holder
    await expect(checks.harness__twoRoleHolders(protocol, ROLE, first, first))
      .to.be.revertedWithCustomError(checks, "InvalidFlag")
      .withArgs(FIELD, first);

    await protocol.grantRole(ROLE, third);
    await expect(checks.harness__twoRoleHolders(protocol, ROLE, first, second))
      .to.be.revertedWithCustomError(checks, "InvalidUint")
      .withArgs(FIELD, 3, 2);
  });

  it("checks one account next to other holders", async () => {
    await protocol.grantRole(ROLE, first);
    await protocol.grantRole(ROLE, second);

    await checks.harness__role(protocol, ROLE, first);
    await expect(checks.harness__role(protocol, ROLE, third))
      .to.be.revertedWithCustomError(checks, "InvalidFlag")
      .withArgs(FIELD, third);

    await checks.harness__noRole(protocol, ROLE, third);
    await expect(checks.harness__noRole(protocol, ROLE, first))
      .to.be.revertedWithCustomError(checks, "InvalidFlag")
      .withArgs(FIELD, first);
  });

  it("checks pausers and tiebreaker blockers", async () => {
    await checks.harness__pauser(protocol, pausable, pauser);
    await checks.harness__pauser(protocol, other, ZeroAddress);
    await expect(checks.harness__pauser(protocol, pausable, ZeroAddress))
      .to.be.revertedWithCustomError(checks, "InvalidAddress")
      .withArgs(FIELD, pauser, ZeroAddress);

    // a used pause clears the pauser
    await checks.harness__pauserOrCleared(protocol, pausable, pauser);
    await checks.harness__pauserOrCleared(protocol, other, pauser);
    await expect(checks.harness__pauserOrCleared(protocol, pausable, other))
      .to.be.revertedWithCustomError(checks, "InvalidAddress")
      .withArgs(FIELD, pauser, other);

    await checks.harness__tiebreakerBlocker(protocol, blocker, true);
    await checks.harness__tiebreakerBlocker(protocol, pausable, false);
    await expect(checks.harness__tiebreakerBlocker(protocol, blocker, false))
      .to.be.revertedWithCustomError(checks, "InvalidFlag")
      .withArgs(FIELD, blocker);
    await expect(checks.harness__tiebreakerBlocker(protocol, pausable, true))
      .to.be.revertedWithCustomError(checks, "InvalidFlag")
      .withArgs(FIELD, pausable);
  });
});
