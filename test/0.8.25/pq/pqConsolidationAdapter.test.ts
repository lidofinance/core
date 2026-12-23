import { expect } from "chai";
import { concat, id, toBeHex, ZeroAddress, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  PQConsolidationAdapter,
  PQRequestGateway,
  SourceModule__MockForConsolidationMigrator,
  StakingRouter__Harness,
  TargetModule__MockForConsolidationMigrator,
  WithdrawalVault,
} from "typechain-types";

import { MAX_TOP_UP_PER_BLOCK_GWEI, randomWCType1, readPQRegistrationRequests, WithdrawalCredentialsType } from "lib";

import { consolidationPayload } from "test/0.8.9/withdrawalVault/pqRegistrations";
import { deployStakingRouter } from "test/deploy/stakingRouter";
import { Snapshot } from "test/suite";

import { deployPQStack } from "./pqStack";

const TARGET_MODULE = 1n;
const SECOND_MODULE = 2n;
const OTHER_MODULE = 3n;
const UNKNOWN_MODULE = 99n;
const DEPOSITED = 3n;
const SECOND_DEPOSITED = 2n;

const key = (moduleId: bigint, nodeOperatorId: bigint, keyIndex: bigint) =>
  toBeHex(moduleId * 10000n + nodeOperatorId * 100n + keyIndex + 1n, 48);

const item = (
  sourceModuleId: bigint,
  sourceNodeOperatorId: bigint,
  sourceKeyIndex: bigint,
  targetNodeOperatorId: bigint,
  targetKeyIndex: bigint,
) => ({ sourceModuleId, sourceNodeOperatorId, sourceKeyIndex, targetNodeOperatorId, targetKeyIndex });

describe("PQConsolidationAdapter.sol", () => {
  let admin: HardhatEthersSigner;
  let submitter: HardhatEthersSigner;
  let pauser: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let gateway: PQRequestGateway;
  let vault: WithdrawalVault;
  let stakingRouter: StakingRouter__Harness;
  let targetModule: TargetModule__MockForConsolidationMigrator;
  let secondModule: SourceModule__MockForConsolidationMigrator;
  let adapter: PQConsolidationAdapter;

  let suiteState: string;
  let testState: string;

  const register = (
    items: ReturnType<typeof item>[],
    { sender = submitter, to = adapter }: { sender?: HardhatEthersSigner; to?: PQConsolidationAdapter } = {},
  ) => to.connect(sender).registerPQConsolidations(items);

  const deployAdapter = async (targetModuleId: bigint, secondSourceModuleId: bigint) => {
    const deployed = await ethers.deployContract("PQConsolidationAdapter", [
      admin,
      stakingRouter,
      gateway,
      targetModuleId,
      secondSourceModuleId,
    ]);
    await gateway.grantRole(await gateway.ADD_PQ_CONSOLIDATION_REQUEST_ROLE(), deployed);
    await deployed.grantRole(await deployed.REGISTER_PQ_CONSOLIDATION_ROLE(), submitter);
    await deployed.grantRole(await deployed.PAUSE_ROLE(), pauser);
    await deployed.grantRole(await deployed.RESUME_ROLE(), admin);
    return deployed;
  };

  const addModule = async (name: string, address: string) =>
    stakingRouter.addStakingModule(name, address, {
      stakeShareLimit: 100_00n,
      priorityExitShareThreshold: 100_00n,
      stakingModuleFee: 5_00n,
      treasuryFee: 5_00n,
      maxDepositsPerBlock: 150n,
      minDepositBlockDistance: 25n,
      withdrawalCredentialsType: WithdrawalCredentialsType.WC0x01,
    });

  before(async () => {
    suiteState = await Snapshot.take();
    [admin, submitter, pauser, stranger] = await ethers.getSigners();

    const stack = await deployPQStack(admin, pauser);
    ({ gateway, vault } = stack);

    ({ stakingRouter } = await deployStakingRouter({ deployer: admin, admin }, { lidoLocator: stack.locator }));
    await stakingRouter.initialize(admin, randomWCType1(), MAX_TOP_UP_PER_BLOCK_GWEI);
    await stakingRouter.grantRole(await stakingRouter.STAKING_MODULE_MANAGE_ROLE(), admin);

    targetModule = await ethers.deployContract("TargetModule__MockForConsolidationMigrator");
    secondModule = await ethers.deployContract("SourceModule__MockForConsolidationMigrator");
    const otherModule = await ethers.deployContract("TargetModule__MockForConsolidationMigrator");
    await addModule("target", await targetModule.getAddress());
    await addModule("second", await secondModule.getAddress());
    await addModule("other", await otherModule.getAddress());

    // One key more than is deposited, so that a test can name a key that the module holds but that is not deposited.
    for (const [stakingModule, moduleId] of [
      [targetModule, TARGET_MODULE],
      [secondModule, SECOND_MODULE],
      [otherModule, OTHER_MODULE],
    ] as const) {
      for (const operator of [0n, 1n]) {
        const keys = [0n, 1n, 2n, 3n].map((index) => key(moduleId, operator, index));
        // One operator has fewer, so that a count read from another module or node operator would accept its key.
        const deposited = moduleId === SECOND_MODULE && operator === 1n ? SECOND_DEPOSITED : DEPOSITED;
        await stakingModule.mock__setOperatorData(operator, deposited, keys);
      }
    }

    adapter = await deployAdapter(TARGET_MODULE, SECOND_MODULE);
  });

  after(async () => await Snapshot.restore(suiteState));

  beforeEach(async () => (testState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testState));

  context("Constructor", () => {
    const deploy = (args: [string, string, string, bigint, bigint]) =>
      ethers.deployContract("PQConsolidationAdapter", args);

    it("Reverts if the admin, the router, the gateway or the target module ID is zero", async () => {
      const routerAddress = stakingRouter.target as string;
      const gatewayAddress = gateway.target as string;

      await expect(deploy([ZeroAddress, routerAddress, gatewayAddress, 1n, 2n])).to.be.revertedWithCustomError(
        adapter,
        "AdminCannotBeZero",
      );
      await expect(deploy([admin.address, ZeroAddress, gatewayAddress, 1n, 2n]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("stakingRouter");
      await expect(deploy([admin.address, routerAddress, ZeroAddress, 1n, 2n]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("pqRequestGateway");
      await expect(deploy([admin.address, routerAddress, gatewayAddress, 0n, 2n]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("targetModuleId");
    });

    it("Sets the immutables and gives the admin role to the given address", async () => {
      expect(await adapter.PQ_REQUEST_GATEWAY()).to.equal(gateway.target);
      expect(await adapter.TARGET_MODULE_ID()).to.equal(TARGET_MODULE);
      expect(await adapter.SECOND_SOURCE_MODULE_ID()).to.equal(SECOND_MODULE);
      expect(await adapter.TARGET_MODULE()).to.equal(targetModule.target);
      expect(await adapter.SECOND_SOURCE_MODULE()).to.equal(secondModule.target);

      // `admin` deploys, so another account is named as the admin here
      const deployed = await deploy([
        stranger.address,
        stakingRouter.target as string,
        gateway.target as string,
        TARGET_MODULE,
        SECOND_MODULE,
      ]);
      expect(await deployed.hasRole(ZeroHash, stranger)).to.equal(true);
      expect(await deployed.hasRole(ZeroHash, admin)).to.equal(false);
    });

    it("Reverts in the router on an unknown module ID", async () => {
      for (const moduleIds of [
        [UNKNOWN_MODULE, SECOND_MODULE],
        [TARGET_MODULE, UNKNOWN_MODULE],
      ]) {
        await expect(
          deploy([admin.address, stakingRouter.target as string, gateway.target as string, moduleIds[0], moduleIds[1]]),
        ).to.be.revertedWithCustomError(stakingRouter, "StakingModuleUnregistered");
      }
    });
  });

  context("requests", () => {
    it("Queues consolidations of both source modules in the input order", async () => {
      const items = [
        item(TARGET_MODULE, 0n, 0n, 0n, 2n),
        item(TARGET_MODULE, 1n, 2n, 0n, 0n),
        item(SECOND_MODULE, 0n, 1n, 1n, 1n),
      ];
      const sources = items.map((i) => key(i.sourceModuleId, i.sourceNodeOperatorId, i.sourceKeyIndex));
      const targets = items.map((i) => key(TARGET_MODULE, i.targetNodeOperatorId, i.targetKeyIndex));

      const receipt = await (await register(items)).wait();

      const requested = receipt!.logs
        .filter((log) => log.address === adapter.target)
        .map((log) => adapter.interface.parseLog(log)!.args.toArray());
      expect(requested).to.deep.equal(items.map((i) => Object.values(i)));
      const added = receipt!.logs
        .filter((log) => log.address === vault.target)
        .map((log) => vault.interface.parseLog(log)!);
      expect(added.map((log) => [log.name, log.args.request])).to.deep.equal(
        sources.map((source, i) => ["PQConsolidationRequestAdded", consolidationPayload(source, targets[i])]),
      );
      const vaultAddress = (await vault.getAddress()).toLowerCase();
      expect(await readPQRegistrationRequests()).to.deep.equal(
        sources.map((blsPubkey, i) => ({
          address: vaultAddress,
          blsPubkey,
          pqData: concat([ZeroHash, targets[i]]),
          sweepThreshold: 0,
        })),
      );
    });
  });

  context("access", () => {
    it("Reverts without the submitter role", async () => {
      await expect(register([item(TARGET_MODULE, 0n, 0n, 0n, 1n)], { sender: stranger }))
        .to.be.revertedWithCustomError(adapter, "AccessControlUnauthorizedAccount")
        .withArgs(stranger.address, id("REGISTER_PQ_CONSOLIDATION_ROLE"));
    });

    it("Reverts on an empty list", async () => {
      await expect(register([])).to.be.revertedWithCustomError(adapter, "EmptyPQConsolidations");
    });
  });

  context("source modules", () => {
    it("Reverts on a module that is neither the target nor the second source", async () => {
      for (const moduleId of [0n, OTHER_MODULE, UNKNOWN_MODULE]) {
        await expect(register([item(TARGET_MODULE, 0n, 0n, 0n, 1n), item(moduleId, 0n, 0n, 0n, 1n)]))
          .to.be.revertedWithCustomError(adapter, "InvalidSourceModule")
          .withArgs(moduleId);
      }
    });

    it("Accepts only the target module if the second source module ID is zero", async () => {
      const single = await deployAdapter(TARGET_MODULE, 0n);
      expect(await single.SECOND_SOURCE_MODULE()).to.equal(ZeroAddress);

      for (const moduleId of [0n, SECOND_MODULE]) {
        await expect(register([item(moduleId, 0n, 0n, 0n, 1n)], { to: single }))
          .to.be.revertedWithCustomError(single, "InvalidSourceModule")
          .withArgs(moduleId);
      }
      await expect(register([item(TARGET_MODULE, 0n, 0n, 0n, 1n)], { to: single })).to.emit(
        single,
        "PQConsolidationRequested",
      );
    });
  });

  context("sort order", () => {
    const first = item(TARGET_MODULE, 0n, 0n, 0n, 2n);

    it("Reverts on a source equal to the previous one with a different target", async () => {
      const source = item(SECOND_MODULE, 1n, 0n, 0n, 1n);

      await expect(
        register([first, source, { ...source, targetNodeOperatorId: 1n, targetKeyIndex: 0n }]),
      ).to.be.revertedWithCustomError(adapter, "InvalidSourcesSortOrder");
    });

    it("Reverts on a decrease of the module ID, the node operator ID or the key index", async () => {
      for (const [previous, next] of [
        [item(SECOND_MODULE, 0n, 0n, 0n, 2n), item(TARGET_MODULE, 1n, 1n, 0n, 2n)],
        [item(TARGET_MODULE, 1n, 0n, 0n, 2n), item(TARGET_MODULE, 0n, 1n, 0n, 2n)],
        [item(TARGET_MODULE, 0n, 2n, 0n, 2n), item(TARGET_MODULE, 0n, 1n, 0n, 2n)],
      ]) {
        await expect(register([first, previous, next])).to.be.revertedWithCustomError(
          adapter,
          "InvalidSourcesSortOrder",
        );
      }
    });

    it("Orders sources by the module ID, then the node operator ID, then the key index", async () => {
      await register([
        item(TARGET_MODULE, 0n, 2n, 0n, 2n),
        item(TARGET_MODULE, 1n, 1n, 0n, 2n),
        item(SECOND_MODULE, 0n, 0n, 0n, 2n),
        item(SECOND_MODULE, 0n, 1n, 0n, 2n),
      ]);

      expect((await readPQRegistrationRequests()).map((r) => r.blsPubkey)).to.deep.equal([
        key(TARGET_MODULE, 0n, 2n),
        key(TARGET_MODULE, 1n, 1n),
        key(SECOND_MODULE, 0n, 0n),
        key(SECOND_MODULE, 0n, 1n),
      ]);
    });
  });

  context("deposited keys", () => {
    it("Reverts for a source key that is not deposited", async () => {
      await expect(register([item(TARGET_MODULE, 0n, 0n, 0n, 1n), item(SECOND_MODULE, 1n, SECOND_DEPOSITED, 0n, 1n)]))
        .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
        .withArgs(SECOND_MODULE, 1n, SECOND_DEPOSITED);
    });

    it("Reverts for a target key that is not deposited", async () => {
      await expect(register([item(SECOND_MODULE, 0n, 0n, 1n, DEPOSITED)]))
        .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
        .withArgs(TARGET_MODULE, 1n, DEPOSITED);
    });
  });

  context("pause", () => {
    it("Reverts while paused, until resumed", async () => {
      const one = item(TARGET_MODULE, 0n, 0n, 0n, 1n);
      await adapter.connect(pauser).pauseFor(100);

      await expect(register([one])).to.be.revertedWithCustomError(adapter, "ResumedExpected");

      await adapter.resume();
      await expect(register([one])).to.emit(vault, "PQConsolidationRequestAdded");
    });
  });
});
