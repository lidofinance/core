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

import { PUBKEYS } from "../consolidation-helpers";

describe("ConsolidationController.sol: submit", () => {
  let controller: ConsolidationController;
  let stakingRouter: StakingRouter__MockForConsolidationMigrator;
  let curatedModule: CuratedModule__MockForConsolidationController;
  let consolidationBus: ConsolidationBus__MockForConsolidationMigrator;
  let admin: HardhatEthersSigner;
  let manager: HardhatEthersSigner;
  let owner: HardhatEthersSigner;
  let otherOwner: HardhatEthersSigner;
  let submitter: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  const MODULE_ID = 1;
  const SOURCE_OPERATOR_ID = 100;
  const TARGET_OPERATOR_ID = 200;

  let originalState: string;

  before(async () => {
    [admin, manager, owner, otherOwner, submitter, stranger] = await ethers.getSigners();

    stakingRouter = await ethers.deployContract("StakingRouter__MockForConsolidationMigrator");
    curatedModule = await ethers.deployContract("CuratedModule__MockForConsolidationController");
    consolidationBus = await ethers.deployContract("ConsolidationBus__MockForConsolidationMigrator");

    await stakingRouter.mock__setStakingModule(MODULE_ID, await curatedModule.getAddress());

    const impl = await ethers.deployContract("ConsolidationController", [
      await stakingRouter.getAddress(),
      await consolidationBus.getAddress(),
      MODULE_ID,
    ]);
    [controller] = await proxify({ impl, admin });
    await controller.initialize(admin.address);

    await controller.connect(admin).grantRole(await controller.ALLOW_OPERATOR_ROLE(), manager.address);
    await controller.connect(admin).grantRole(await controller.DISALLOW_OPERATOR_ROLE(), manager.address);

    // Source operator: keys 0..1 deposited, key 2 is not
    await curatedModule.mock__setOperatorData(SOURCE_OPERATOR_ID, owner.address, 2, [
      PUBKEYS[0],
      PUBKEYS[1],
      PUBKEYS[2],
    ]);
    // Target operator: key 0 deposited, key 1 is not
    await curatedModule.mock__setOperatorData(TARGET_OPERATOR_ID, otherOwner.address, 1, [PUBKEYS[3], PUBKEYS[2]]);

    await controller.connect(manager).allowOperator(SOURCE_OPERATOR_ID);
  });

  beforeEach(async () => (originalState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(originalState));

  context("submitConsolidationBatch", () => {
    it("should forward pubkeys of source and target operators to ConsolidationBus", async () => {
      const groups = [
        { sourceKeyIndices: [0n, 1n], targetOperatorId: TARGET_OPERATOR_ID, targetKeyIndex: 0n },
        { sourceKeyIndices: [1n], targetOperatorId: SOURCE_OPERATOR_ID, targetKeyIndex: 0n },
      ];

      await expect(controller.connect(owner).submitConsolidationBatch(SOURCE_OPERATOR_ID, groups))
        .to.emit(controller, "ConsolidationSubmitted")
        .withArgs(
          SOURCE_OPERATOR_ID,
          groups.map((g) => [g.sourceKeyIndices, g.targetOperatorId, g.targetKeyIndex]),
        );

      expect(await consolidationBus.lastCaller()).to.equal(await controller.getAddress());
      expect(await consolidationBus.getLastGroupsCount()).to.equal(2);
      expect(await consolidationBus.getLastSourcePubkeyFromGroup(0, 0)).to.equal(PUBKEYS[0]);
      expect(await consolidationBus.getLastSourcePubkeyFromGroup(0, 1)).to.equal(PUBKEYS[1]);
      expect(await consolidationBus.getLastTargetPubkey(0)).to.equal(PUBKEYS[3]);
      expect(await consolidationBus.getLastSourcePubkeyFromGroup(1, 0)).to.equal(PUBKEYS[1]);
      expect(await consolidationBus.getLastTargetPubkey(1)).to.equal(PUBKEYS[0]);
    });

    it("should accept a batch from the submitter set by the Owner", async () => {
      await controller.connect(owner).setSubmitter(SOURCE_OPERATOR_ID, submitter.address);

      await expect(
        controller
          .connect(submitter)
          .submitConsolidationBatch(SOURCE_OPERATOR_ID, [
            { sourceKeyIndices: [0n], targetOperatorId: TARGET_OPERATOR_ID, targetKeyIndex: 0n },
          ]),
      ).to.emit(controller, "ConsolidationSubmitted");
    });

    it("should revert if the submitter was set by a previous Owner", async () => {
      await controller.connect(owner).setSubmitter(SOURCE_OPERATOR_ID, submitter.address);
      await curatedModule.mock__setOwner(SOURCE_OPERATOR_ID, otherOwner.address);

      await expect(
        controller
          .connect(submitter)
          .submitConsolidationBatch(SOURCE_OPERATOR_ID, [
            { sourceKeyIndices: [0n], targetOperatorId: TARGET_OPERATOR_ID, targetKeyIndex: 0n },
          ]),
      )
        .to.be.revertedWithCustomError(controller, "NotAuthorized")
        .withArgs(submitter.address, SOURCE_OPERATOR_ID);
    });

    it("should revert if caller is neither the Owner nor the submitter", async () => {
      await expect(
        controller
          .connect(stranger)
          .submitConsolidationBatch(SOURCE_OPERATOR_ID, [
            { sourceKeyIndices: [0n], targetOperatorId: TARGET_OPERATOR_ID, targetKeyIndex: 0n },
          ]),
      )
        .to.be.revertedWithCustomError(controller, "NotAuthorized")
        .withArgs(stranger.address, SOURCE_OPERATOR_ID);
    });

    it("should revert if the source operator is not allowed", async () => {
      await controller.connect(manager).disallowOperator(SOURCE_OPERATOR_ID);

      await expect(
        controller
          .connect(owner)
          .submitConsolidationBatch(SOURCE_OPERATOR_ID, [
            { sourceKeyIndices: [0n], targetOperatorId: TARGET_OPERATOR_ID, targetKeyIndex: 0n },
          ]),
      )
        .to.be.revertedWithCustomError(controller, "OperatorNotAllowed")
        .withArgs(SOURCE_OPERATOR_ID);
    });

    it("should revert if a source key is not deposited", async () => {
      await expect(
        controller
          .connect(owner)
          .submitConsolidationBatch(SOURCE_OPERATOR_ID, [
            { sourceKeyIndices: [2n], targetOperatorId: TARGET_OPERATOR_ID, targetKeyIndex: 0n },
          ]),
      )
        .to.be.revertedWithCustomError(controller, "KeyNotDeposited")
        .withArgs(SOURCE_OPERATOR_ID, 2);
    });

    it("should revert if a target key is not deposited", async () => {
      await expect(
        controller
          .connect(owner)
          .submitConsolidationBatch(SOURCE_OPERATOR_ID, [
            { sourceKeyIndices: [0n], targetOperatorId: TARGET_OPERATOR_ID, targetKeyIndex: 1n },
          ]),
      )
        .to.be.revertedWithCustomError(controller, "KeyNotDeposited")
        .withArgs(TARGET_OPERATOR_ID, 1);
    });
  });
});
