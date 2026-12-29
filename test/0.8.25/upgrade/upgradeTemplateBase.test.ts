import { expect } from "chai";
import { ZeroAddress } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";

import { Agent__MockForUpgradeTemplateBase, UpgradeTemplateBase__Harness } from "typechain-types";

import { getCurrentBlockTimestamp } from "lib";

import { Snapshot } from "test/suite";

const LIFETIME = 1000n;

describe("UpgradeTemplateBase.sol", () => {
  let template: UpgradeTemplateBase__Harness;
  let agent: Agent__MockForUpgradeTemplateBase;
  let stranger: HardhatEthersSigner;
  let expiry: bigint;

  let originalState: string;

  const callsOf = (...names: ("startUpgrade" | "finishUpgrade")[]) =>
    names.map((name) => template.interface.encodeFunctionData(name as "startUpgrade"));
  // All calls run in one transaction
  const callAsAgent = async (...names: ("startUpgrade" | "finishUpgrade")[]) =>
    agent.mock__call(template, callsOf(...names));

  before(async () => {
    [stranger] = await ethers.getSigners();
    agent = await ethers.deployContract("Agent__MockForUpgradeTemplateBase");
    expiry = (await getCurrentBlockTimestamp()) + LIFETIME;
    template = await ethers.deployContract("UpgradeTemplateBase__Harness", [agent, expiry]);
  });

  beforeEach(async () => (originalState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(originalState));

  it("rejects a zero agent and an expiry that is not in the future", async () => {
    await expect(
      ethers.deployContract("UpgradeTemplateBase__Harness", [ZeroAddress, expiry]),
    ).to.be.revertedWithCustomError(template, "ZeroAgent");
    // the expiry equal to the block of the deployment is already too early, one second later is enough
    const deployedAt = (await getCurrentBlockTimestamp()) + 10n;
    await time.setNextBlockTimestamp(deployedAt);
    await expect(
      ethers.deployContract("UpgradeTemplateBase__Harness", [agent, deployedAt]),
    ).to.be.revertedWithCustomError(template, "InvalidExpiry");
    await time.setNextBlockTimestamp(deployedAt + 1n);
    await ethers.deployContract("UpgradeTemplateBase__Harness", [agent, deployedAt + 2n]);
  });

  it("starts and finishes in one transaction of the agent, once", async () => {
    await expect(callAsAgent("startUpgrade", "finishUpgrade"))
      .to.emit(template, "UpgradeStarted")
      .and.to.emit(template, "UpgradeFinished");
    expect(await template.isUpgradeFinished()).to.equal(true);
    expect(await template.upgradeBlockNumber()).to.equal(await ethers.provider.getBlockNumber());

    await expect(callAsAgent("startUpgrade")).to.be.revertedWithCustomError(template, "UpgradeAlreadyFinished");
    await expect(callAsAgent("finishUpgrade")).to.be.revertedWithCustomError(template, "UpgradeAlreadyFinished");
  });

  it("rejects any caller but the agent", async () => {
    await expect(template.connect(stranger).startUpgrade()).to.be.revertedWithCustomError(
      template,
      "OnlyAgentCanUpgrade",
    );
    await expect(template.connect(stranger).finishUpgrade()).to.be.revertedWithCustomError(
      template,
      "OnlyAgentCanUpgrade",
    );
  });

  it("rejects a finish without a start in the same transaction", async () => {
    await expect(callAsAgent("finishUpgrade")).to.be.revertedWithCustomError(template, "StartAndFinishMustBeInSameTx");

    await callAsAgent("startUpgrade");
    await expect(callAsAgent("finishUpgrade")).to.be.revertedWithCustomError(template, "StartAndFinishMustBeInSameTx");
  });

  it("rejects a second start, in the same transaction and later", async () => {
    await expect(callAsAgent("startUpgrade", "startUpgrade")).to.be.revertedWithCustomError(
      template,
      "StartAlreadyCalledInThisTx",
    );

    await callAsAgent("startUpgrade");
    await expect(callAsAgent("startUpgrade", "finishUpgrade")).to.be.revertedWithCustomError(
      template,
      "UpgradeAlreadyStarted",
    );
  });

  it("starts one second before the expiry and not at the expiry", async () => {
    await time.setNextBlockTimestamp(expiry - 1n);
    await expect(callAsAgent("startUpgrade", "finishUpgrade")).to.emit(template, "UpgradeFinished");

    await Snapshot.restore(originalState);
    originalState = await Snapshot.take();
    await time.setNextBlockTimestamp(expiry);
    await expect(callAsAgent("startUpgrade", "finishUpgrade")).to.be.revertedWithCustomError(template, "Expired");
  });

  it("reverts the whole transaction when a check fails", async () => {
    await template.mock__breakChecks(true, false);
    await expect(callAsAgent("startUpgrade", "finishUpgrade")).to.be.revertedWithCustomError(
      template,
      "BeforeCheckFailed",
    );

    await template.mock__breakChecks(false, true);
    await expect(callAsAgent("startUpgrade", "finishUpgrade")).to.be.revertedWithCustomError(
      template,
      "AfterCheckFailed",
    );
    expect(await template.isUpgradeFinished()).to.equal(false);

    // A reverted attempt leaves no trace, so the vote can be executed again
    await template.mock__breakChecks(false, false);
    await expect(callAsAgent("startUpgrade", "finishUpgrade")).to.emit(template, "UpgradeFinished");
  });
});
