import { expect } from "chai";
import { ethers } from "hardhat";

import {
  ConsolidationBus__MockForConsolidationMigrator,
  StakingRouter__MockForConsolidationMigrator,
} from "typechain-types";

import { proxify } from "lib/proxy";

describe("ConsolidationController.sol: deployment", () => {
  let stakingRouter: StakingRouter__MockForConsolidationMigrator;
  let consolidationBus: ConsolidationBus__MockForConsolidationMigrator;

  before(async () => {
    stakingRouter = await ethers.deployContract("StakingRouter__MockForConsolidationMigrator");
    consolidationBus = await ethers.deployContract("ConsolidationBus__MockForConsolidationMigrator");
  });

  it("should deploy and initialize successfully with valid parameters", async () => {
    const [admin] = await ethers.getSigners();
    const stakingRouterAddr = await stakingRouter.getAddress();
    const consolidationBusAddr = await consolidationBus.getAddress();

    const impl = await ethers.deployContract("ConsolidationController", [stakingRouterAddr, consolidationBusAddr, 1]);
    const [controller] = await proxify({ impl, admin });
    await controller.initialize(admin.address);

    expect(await controller.hasRole(await controller.DEFAULT_ADMIN_ROLE(), admin.address)).to.be.true;
    expect(await controller.getStakingRouter()).to.equal(stakingRouterAddr);
    expect(await controller.getConsolidationBus()).to.equal(consolidationBusAddr);
    expect(await controller.moduleId()).to.equal(1);
  });

  it("should revert if admin is zero address on initialize", async () => {
    const [admin] = await ethers.getSigners();

    const impl = await ethers.deployContract("ConsolidationController", [
      await stakingRouter.getAddress(),
      await consolidationBus.getAddress(),
      1,
    ]);
    const [controller] = await proxify({ impl, admin });

    await expect(controller.initialize(ethers.ZeroAddress)).to.be.revertedWithCustomError(
      controller,
      "AdminCannotBeZero",
    );
  });

  it("should revert if stakingRouter is zero address", async () => {
    await expect(
      ethers.deployContract("ConsolidationController", [ethers.ZeroAddress, await consolidationBus.getAddress(), 1]),
    )
      .to.be.revertedWithCustomError(await ethers.getContractFactory("ConsolidationController"), "ZeroArgument")
      .withArgs("stakingRouter");
  });

  it("should revert if consolidationBus is zero address", async () => {
    await expect(
      ethers.deployContract("ConsolidationController", [await stakingRouter.getAddress(), ethers.ZeroAddress, 1]),
    )
      .to.be.revertedWithCustomError(await ethers.getContractFactory("ConsolidationController"), "ZeroArgument")
      .withArgs("consolidationBus");
  });

  it("should revert if moduleId is zero", async () => {
    await expect(
      ethers.deployContract("ConsolidationController", [
        await stakingRouter.getAddress(),
        await consolidationBus.getAddress(),
        0,
      ]),
    )
      .to.be.revertedWithCustomError(await ethers.getContractFactory("ConsolidationController"), "ZeroArgument")
      .withArgs("moduleId");
  });

  it("should revert on double initialization", async () => {
    const [admin] = await ethers.getSigners();

    const impl = await ethers.deployContract("ConsolidationController", [
      await stakingRouter.getAddress(),
      await consolidationBus.getAddress(),
      1,
    ]);
    const [controller] = await proxify({ impl, admin });
    await controller.initialize(admin.address);

    await expect(controller.initialize(admin.address)).to.be.revertedWithCustomError(
      controller,
      "InvalidInitialization",
    );
  });
});
