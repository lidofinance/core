import { expect } from "chai";
import { concat, id, toBeHex, ZeroAddress, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  PQConsolidationAdapter,
  PQRequestGateway,
  TargetModule__MockForConsolidationMigrator,
  WithdrawalVault,
} from "typechain-types";

import { EIP8483_ADDRESS, findEventsWithInterfaces, readPQRegistrationRequests } from "lib";

import { Snapshot } from "test/suite";

import { deployPQStack } from "./pqStack";

// Fewer than node operator 0 has, so that a count read from it would accept a key that is not deposited.
const OTHER_DEPOSITED = 2n;

const key = (nodeOperatorId: bigint, keyIndex: bigint) => toBeHex(nodeOperatorId * 100n + keyIndex + 1n, 48);

const item = (
  sourceNodeOperatorId: bigint,
  sourceKeyIndex: bigint,
  targetNodeOperatorId: bigint,
  targetKeyIndex: bigint,
) => ({ sourceNodeOperatorId, sourceKeyIndex, targetNodeOperatorId, targetKeyIndex });

describe("PQConsolidationAdapter.sol", () => {
  let admin: HardhatEthersSigner;
  let consolidator: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let gateway: PQRequestGateway;
  let vault: WithdrawalVault;
  let stakingModule: TargetModule__MockForConsolidationMigrator;
  let adapter: PQConsolidationAdapter;

  let testState: string;

  const register = (items: ReturnType<typeof item>[], sender = consolidator) =>
    adapter.connect(sender).registerPQConsolidations(items);

  before(async () => {
    [admin, consolidator, stranger] = await ethers.getSigners();

    ({ gateway, vault } = await deployPQStack(admin));

    stakingModule = await ethers.deployContract("TargetModule__MockForConsolidationMigrator");
    // More keys than are deposited, so that a test can name a key that the module holds but that is not deposited.
    const keys = (operator: bigint) => [0n, 1n, 2n, 3n].map((index) => key(operator, index));
    await stakingModule.mock__setOperatorData(0n, 3n, keys(0n));
    await stakingModule.mock__setOperatorData(1n, OTHER_DEPOSITED, keys(1n));

    adapter = await ethers.deployContract("PQConsolidationAdapter", [admin, gateway, stakingModule]);
    await gateway.grantRole(await gateway.ADD_PQ_CONSOLIDATION_REQUEST_ROLE(), adapter);
    await adapter.grantRole(await adapter.REGISTER_PQ_CONSOLIDATION_ROLE(), consolidator);
    await adapter.grantRole(await adapter.PAUSE_ROLE(), admin);
    await adapter.grantRole(await adapter.RESUME_ROLE(), admin);
  });

  beforeEach(async () => (testState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testState));

  context("Constructor", () => {
    it("Reverts if the admin, the gateway or the staking module is zero", async () => {
      await expect(
        ethers.deployContract("PQConsolidationAdapter", [ZeroAddress, gateway, stakingModule]),
      ).to.be.revertedWithCustomError(adapter, "AdminCannotBeZero");
      await expect(ethers.deployContract("PQConsolidationAdapter", [admin, ZeroAddress, stakingModule]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("pqRequestGateway");
      await expect(ethers.deployContract("PQConsolidationAdapter", [admin, gateway, ZeroAddress]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("stakingModule");
    });

    it("Gives the admin role to the given address", async () => {
      // `admin` deploys, so another account is named as the admin here
      const deployed = await ethers.deployContract("PQConsolidationAdapter", [stranger, gateway, stakingModule]);

      expect(await deployed.hasRole(ZeroHash, stranger)).to.equal(true);
      expect(await deployed.hasRole(ZeroHash, admin)).to.equal(false);
    });
  });

  context("requests", () => {
    it("Queues consolidations of two node operators in the input order", async () => {
      const items = [item(0n, 0n, 0n, 2n), item(0n, 2n, 1n, 0n), item(1n, 1n, 0n, 1n)];

      const receipt = await (await register(items)).wait();

      const requested = findEventsWithInterfaces(receipt!, "PQConsolidationRequested", [adapter.interface]);
      expect(requested.map(({ args }) => args.toArray())).to.deep.equal(items.map((i) => Object.values(i)));
      const vaultAddress = (await vault.getAddress()).toLowerCase();
      expect(await readPQRegistrationRequests()).to.deep.equal(
        items.map((i) => ({
          address: vaultAddress,
          blsPubkey: key(i.sourceNodeOperatorId, i.sourceKeyIndex),
          pqData: concat([ZeroHash, key(i.targetNodeOperatorId, i.targetKeyIndex)]),
          sweepThreshold: 0,
        })),
      );
    });

    it("Reverts on an empty list", async () => {
      await expect(register([])).to.be.revertedWithCustomError(adapter, "EmptyPQConsolidations");
    });

    it("Reverts the whole call if a request cannot be added", async () => {
      await ethers.provider.send("hardhat_setCode", [EIP8483_ADDRESS, "0x"]);

      await expect(register([item(0n, 0n, 0n, 1n)])).to.be.revertedWithCustomError(vault, "RequestAdditionFailed");
    });
  });

  context("access", () => {
    it("Reverts without the consolidation role", async () => {
      await expect(register([item(0n, 0n, 0n, 1n)], stranger))
        .to.be.revertedWithCustomError(adapter, "AccessControlUnauthorizedAccount")
        .withArgs(stranger.address, id("REGISTER_PQ_CONSOLIDATION_ROLE"));
    });
  });

  context("sort order", () => {
    it("Reverts on a source equal to the previous one with a different target", async () => {
      for (const items of [
        [item(1n, 0n, 0n, 1n), item(1n, 0n, 1n, 1n)],
        [item(0n, 0n, 0n, 1n), item(0n, 0n, 0n, 2n)],
      ]) {
        await expect(register(items)).to.be.revertedWithCustomError(adapter, "InvalidSourcesSortOrder");
      }
    });

    it("Reverts on a decrease of the key index", async () => {
      await expect(register([item(0n, 2n, 0n, 0n), item(0n, 1n, 0n, 0n)])).to.be.revertedWithCustomError(
        adapter,
        "InvalidSourcesSortOrder",
      );
    });

    it("Reverts on a decrease of the node operator ID, even if the key index increases", async () => {
      await expect(
        register([item(0n, 0n, 0n, 2n), item(1n, 0n, 0n, 2n), item(0n, 1n, 0n, 2n)]),
      ).to.be.revertedWithCustomError(adapter, "InvalidSourcesSortOrder");
    });
  });

  context("deposited keys", () => {
    it("Reverts for a source key that is not deposited", async () => {
      for (const keyIndex of [OTHER_DEPOSITED, OTHER_DEPOSITED + 1n]) {
        await expect(register([item(0n, 0n, 0n, 1n), item(1n, keyIndex, 0n, 1n)]))
          .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
          .withArgs(1n, keyIndex);
      }
    });

    it("Reverts for a target key that is not deposited", async () => {
      await expect(register([item(0n, 0n, 1n, OTHER_DEPOSITED)]))
        .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
        .withArgs(1n, OTHER_DEPOSITED);
    });
  });

  context("pause", () => {
    it("Reverts while paused, until resumed", async () => {
      const one = item(0n, 0n, 0n, 1n);
      await adapter.pauseFor(100);

      await expect(register([one])).to.be.revertedWithCustomError(adapter, "ResumedExpected");

      await adapter.resume();
      await expect(register([one])).to.emit(vault, "PQConsolidationRequestAdded");
    });
  });
});
