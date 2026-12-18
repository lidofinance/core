import { expect } from "chai";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  ConsolidationBus__MockForConsolidationMigrator,
  ConsolidationController,
  CuratedModule__MockForConsolidationController,
  StakingRouter__MockForConsolidationMigrator,
} from "typechain-types";

import { proxify } from "lib/proxy";

import { Snapshot } from "test/suite";

describe("ConsolidationController.sol: management", () => {
  let controller: ConsolidationController;
  let stakingRouter: StakingRouter__MockForConsolidationMigrator;
  let curatedModule: CuratedModule__MockForConsolidationController;
  let consolidationBus: ConsolidationBus__MockForConsolidationMigrator;
  let admin: HardhatEthersSigner;
  let allowManager: HardhatEthersSigner;
  let disallowManager: HardhatEthersSigner;
  let owner: HardhatEthersSigner;
  let newOwner: HardhatEthersSigner;
  let submitter: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let ALLOW_OPERATOR_ROLE: string;
  let DISALLOW_OPERATOR_ROLE: string;

  const MODULE_ID = 1;
  const OPERATOR_ID = 100;

  let originalState: string;

  before(async () => {
    [admin, allowManager, disallowManager, owner, newOwner, submitter, stranger] = await ethers.getSigners();

    stakingRouter = await ethers.deployContract("StakingRouter__MockForConsolidationMigrator");
    curatedModule = await ethers.deployContract("CuratedModule__MockForConsolidationController");
    consolidationBus = await ethers.deployContract("ConsolidationBus__MockForConsolidationMigrator");

    await stakingRouter.mock__setStakingModule(MODULE_ID, await curatedModule.getAddress());
    await curatedModule.mock__setOwner(OPERATOR_ID, owner.address);

    const impl = await ethers.deployContract("ConsolidationController", [
      await stakingRouter.getAddress(),
      await consolidationBus.getAddress(),
      MODULE_ID,
    ]);
    [controller] = await proxify({ impl, admin });
    await controller.initialize(admin.address);

    ALLOW_OPERATOR_ROLE = await controller.ALLOW_OPERATOR_ROLE();
    DISALLOW_OPERATOR_ROLE = await controller.DISALLOW_OPERATOR_ROLE();

    await controller.connect(admin).grantRole(ALLOW_OPERATOR_ROLE, allowManager.address);
    await controller.connect(admin).grantRole(DISALLOW_OPERATOR_ROLE, disallowManager.address);
  });

  beforeEach(async () => (originalState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(originalState));

  context("allowOperator", () => {
    it("should disallow all operators by default", async () => {
      expect(await controller.isOperatorAllowed(OPERATOR_ID)).to.be.false;
      expect(await controller.canSubmit(OPERATOR_ID, owner.address)).to.be.false;
    });

    it("should allow an operator", async () => {
      await expect(controller.connect(allowManager).allowOperator(OPERATOR_ID))
        .to.emit(controller, "OperatorAllowed")
        .withArgs(OPERATOR_ID);

      expect(await controller.isOperatorAllowed(OPERATOR_ID)).to.be.true;
      expect(await controller.canSubmit(OPERATOR_ID, owner.address)).to.be.true;
    });

    it("should revert if caller does not have ALLOW_OPERATOR_ROLE", async () => {
      await expect(controller.connect(stranger).allowOperator(OPERATOR_ID))
        .to.be.revertedWithCustomError(controller, "AccessControlUnauthorizedAccount")
        .withArgs(stranger.address, ALLOW_OPERATOR_ROLE);
    });

    it("should revert if operator is already allowed", async () => {
      await controller.connect(allowManager).allowOperator(OPERATOR_ID);

      await expect(controller.connect(allowManager).allowOperator(OPERATOR_ID))
        .to.be.revertedWithCustomError(controller, "OperatorAlreadyAllowed")
        .withArgs(OPERATOR_ID);
    });
  });

  context("disallowOperator", () => {
    beforeEach(async () => {
      await controller.connect(allowManager).allowOperator(OPERATOR_ID);
    });

    it("should disallow an operator", async () => {
      await expect(controller.connect(disallowManager).disallowOperator(OPERATOR_ID))
        .to.emit(controller, "OperatorDisallowed")
        .withArgs(OPERATOR_ID);

      expect(await controller.isOperatorAllowed(OPERATOR_ID)).to.be.false;
      expect(await controller.canSubmit(OPERATOR_ID, owner.address)).to.be.false;
    });

    it("should revert if caller does not have DISALLOW_OPERATOR_ROLE", async () => {
      await expect(controller.connect(stranger).disallowOperator(OPERATOR_ID))
        .to.be.revertedWithCustomError(controller, "AccessControlUnauthorizedAccount")
        .withArgs(stranger.address, DISALLOW_OPERATOR_ROLE);
    });

    it("should revert if operator is not allowed", async () => {
      await controller.connect(disallowManager).disallowOperator(OPERATOR_ID);

      await expect(controller.connect(disallowManager).disallowOperator(OPERATOR_ID))
        .to.be.revertedWithCustomError(controller, "OperatorNotAllowed")
        .withArgs(OPERATOR_ID);
    });

    it("should reset the submitter", async () => {
      await controller.connect(owner).setSubmitter(OPERATOR_ID, submitter.address);

      await controller.connect(disallowManager).disallowOperator(OPERATOR_ID);
      await controller.connect(allowManager).allowOperator(OPERATOR_ID);

      expect(await controller.getSubmitter(OPERATOR_ID)).to.equal(ethers.ZeroAddress);
      expect(await controller.canSubmit(OPERATOR_ID, submitter.address)).to.be.false;
    });

    it("should allow the operator again after disallow", async () => {
      await controller.connect(disallowManager).disallowOperator(OPERATOR_ID);
      await controller.connect(allowManager).allowOperator(OPERATOR_ID);

      expect(await controller.isOperatorAllowed(OPERATOR_ID)).to.be.true;
    });
  });

  context("setSubmitter", () => {
    beforeEach(async () => {
      await controller.connect(allowManager).allowOperator(OPERATOR_ID);
    });

    it("should set submitter by the Node Operator Owner", async () => {
      await expect(controller.connect(owner).setSubmitter(OPERATOR_ID, submitter.address))
        .to.emit(controller, "SubmitterSet")
        .withArgs(OPERATOR_ID, submitter.address, owner.address);

      expect(await controller.getSubmitter(OPERATOR_ID)).to.equal(submitter.address);
      expect(await controller.canSubmit(OPERATOR_ID, submitter.address)).to.be.true;
    });

    it("should reset submitter with zero address", async () => {
      await controller.connect(owner).setSubmitter(OPERATOR_ID, submitter.address);
      await controller.connect(owner).setSubmitter(OPERATOR_ID, ethers.ZeroAddress);

      expect(await controller.getSubmitter(OPERATOR_ID)).to.equal(ethers.ZeroAddress);
      expect(await controller.canSubmit(OPERATOR_ID, submitter.address)).to.be.false;
    });

    it("should revert if caller is not the Node Operator Owner", async () => {
      await expect(controller.connect(submitter).setSubmitter(OPERATOR_ID, submitter.address))
        .to.be.revertedWithCustomError(controller, "NotAuthorized")
        .withArgs(submitter.address, OPERATOR_ID);
    });

    it("should invalidate submitter after the Node Operator Owner changes", async () => {
      await controller.connect(owner).setSubmitter(OPERATOR_ID, submitter.address);
      await curatedModule.mock__setOwner(OPERATOR_ID, newOwner.address);

      expect(await controller.getSubmitter(OPERATOR_ID)).to.equal(ethers.ZeroAddress);
      expect(await controller.canSubmit(OPERATOR_ID, submitter.address)).to.be.false;
      expect(await controller.canSubmit(OPERATOR_ID, owner.address)).to.be.false;
      expect(await controller.canSubmit(OPERATOR_ID, newOwner.address)).to.be.true;
    });
  });
});
