import { expect } from "chai";
import { encodeBytes32String, ZeroAddress } from "ethers";
import { ethers } from "hardhat";

import {
  PausableUntil__Harness,
  SRPhase2PreUpgradeChecks__Harness,
  SRPhase2UpgradeConfig__MockForPreUpgradeChecks,
} from "typechain-types";

import { Snapshot } from "test/suite";

const PAUSE_DURATION = 3600n;

// The cutover of the SR phase 2 vote: the new triggerable withdrawals gateway and the new DSM do not take over a pause.
// The pre-upgrade checks keep the vote from lifting a pause of a replaced route.
describe("SRPhase2PreUpgradeChecks.sol: cutover", () => {
  let checks: SRPhase2PreUpgradeChecks__Harness;
  let config: SRPhase2UpgradeConfig__MockForPreUpgradeChecks;
  let oldGateway: PausableUntil__Harness;
  let topUpGateway: PausableUntil__Harness;

  let originalState: string;

  before(async () => {
    oldGateway = await ethers.deployContract("PausableUntil__Harness");
    topUpGateway = await ethers.deployContract("PausableUntil__Harness");

    // the DSM checks are covered in srPhase2PreUpgradeChecks.dsm.test.ts; these checks read no DSM
    config = await ethers.deployContract("SRPhase2UpgradeConfig__MockForPreUpgradeChecks", [
      ZeroAddress,
      ZeroAddress,
      ZeroAddress,
      ZeroAddress,
      ZeroAddress,
      await topUpGateway.getAddress(),
      await oldGateway.getAddress(),
    ]);
    checks = await ethers.deployContract("SRPhase2PreUpgradeChecks__Harness");
  });

  beforeEach(async () => (originalState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(originalState));

  context("replaced routes", () => {
    it("passes when neither the old gateway nor the TopUpGateway is paused", async () => {
      await expect(checks.harness__assertReplacedRoutesNotPaused(config)).not.to.be.reverted;
    });

    it("reverts while the old gateway is paused and passes once it resumes", async () => {
      await oldGateway.harness__pauseFor(PAUSE_DURATION);

      await expect(checks.harness__assertReplacedRoutesNotPaused(config))
        .to.be.revertedWithCustomError(checks, "InvalidFlag")
        .withArgs(encodeBytes32String("old-gateway-paused"), await oldGateway.getAddress());

      await oldGateway.harness__resume();
      await expect(checks.harness__assertReplacedRoutesNotPaused(config)).not.to.be.reverted;
    });

    it("reverts while the TopUpGateway is paused and passes once it resumes", async () => {
      await topUpGateway.harness__pauseFor(PAUSE_DURATION);

      await expect(checks.harness__assertReplacedRoutesNotPaused(config))
        .to.be.revertedWithCustomError(checks, "InvalidFlag")
        .withArgs(encodeBytes32String("top-up-gateway-paused"), await topUpGateway.getAddress());

      await topUpGateway.harness__resume();
      await expect(checks.harness__assertReplacedRoutesNotPaused(config)).not.to.be.reverted;
    });
  });
});
