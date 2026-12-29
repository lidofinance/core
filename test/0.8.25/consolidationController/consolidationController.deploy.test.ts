import { expect } from "chai";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  ConsolidationBus__MockForConsolidationMigrator,
  ConsolidationController__factory,
  StakingRouter__MockForConsolidationMigrator,
} from "typechain-types";

describe("ConsolidationController.sol: deployment", () => {
  let admin: HardhatEthersSigner;
  let stakingRouter: StakingRouter__MockForConsolidationMigrator;
  let consolidationBus: ConsolidationBus__MockForConsolidationMigrator;
  let factory: ConsolidationController__factory;

  before(async () => {
    // not the deployer, so the test sees who gets the admin role
    [, admin] = await ethers.getSigners();
    stakingRouter = await ethers.deployContract("StakingRouter__MockForConsolidationMigrator");
    consolidationBus = await ethers.deployContract("ConsolidationBus__MockForConsolidationMigrator");
    factory = await ethers.getContractFactory("ConsolidationController");
  });

  it("should deploy with valid parameters and the only admin", async () => {
    const controller = await factory.deploy(admin, stakingRouter, consolidationBus, 1);

    const DEFAULT_ADMIN_ROLE = await controller.DEFAULT_ADMIN_ROLE();
    expect(await controller.getRoleMembers(DEFAULT_ADMIN_ROLE)).to.deep.equal([admin.address]);
    expect(await controller.getRoleMemberCount(await controller.ALLOW_OPERATOR_ROLE())).to.equal(0);
    expect(await controller.getRoleMemberCount(await controller.DISALLOW_OPERATOR_ROLE())).to.equal(0);
    expect(await controller.getStakingRouter()).to.equal(await stakingRouter.getAddress());
    expect(await controller.getConsolidationBus()).to.equal(await consolidationBus.getAddress());
    expect(await controller.moduleId()).to.equal(1);
  });

  it("should revert if admin is zero address", async () => {
    await expect(factory.deploy(ethers.ZeroAddress, stakingRouter, consolidationBus, 1)).to.be.revertedWithCustomError(
      factory,
      "AdminCannotBeZero",
    );
  });

  it("should revert if stakingRouter is zero address", async () => {
    await expect(factory.deploy(admin, ethers.ZeroAddress, consolidationBus, 1))
      .to.be.revertedWithCustomError(factory, "ZeroArgument")
      .withArgs("stakingRouter");
  });

  it("should revert if consolidationBus is zero address", async () => {
    await expect(factory.deploy(admin, stakingRouter, ethers.ZeroAddress, 1))
      .to.be.revertedWithCustomError(factory, "ZeroArgument")
      .withArgs("consolidationBus");
  });

  it("should revert if moduleId is zero", async () => {
    await expect(factory.deploy(admin, stakingRouter, consolidationBus, 0))
      .to.be.revertedWithCustomError(factory, "ZeroArgument")
      .withArgs("moduleId");
  });
});
