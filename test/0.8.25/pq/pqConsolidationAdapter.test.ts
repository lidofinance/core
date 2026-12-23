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

import { readPQRegistrationRequests } from "lib";

import { consolidationPayload } from "test/0.8.9/withdrawalVault/pqRegistrations";
import { Snapshot } from "test/suite";

import { deployPQStack } from "./pqStack";

const DEPOSITED = 3n;
// Fewer, so that a count read from the other node operator would accept a key that is not deposited.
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
  let submitter: HardhatEthersSigner;
  let pauser: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let gateway: PQRequestGateway;
  let vault: WithdrawalVault;
  let stakingModule: TargetModule__MockForConsolidationMigrator;
  let adapter: PQConsolidationAdapter;

  let suiteState: string;
  let testState: string;

  const register = (items: ReturnType<typeof item>[], { sender = submitter }: { sender?: HardhatEthersSigner } = {}) =>
    adapter.connect(sender).registerPQConsolidations(items);

  before(async () => {
    suiteState = await Snapshot.take();
    [admin, submitter, pauser, stranger] = await ethers.getSigners();

    ({ gateway, vault } = await deployPQStack(admin, pauser));

    stakingModule = await ethers.deployContract("TargetModule__MockForConsolidationMigrator");
    // More keys than are deposited, so that a test can name a key that the module holds but that is not deposited.
    for (const [operator, deposited] of [
      [0n, DEPOSITED],
      [1n, OTHER_DEPOSITED],
    ]) {
      const keys = [0n, 1n, 2n, 3n].map((index) => key(operator, index));
      await stakingModule.mock__setOperatorData(operator, deposited, keys);
    }

    adapter = await ethers.deployContract("PQConsolidationAdapter", [admin, gateway, stakingModule]);
    await gateway.grantRole(await gateway.ADD_PQ_CONSOLIDATION_REQUEST_ROLE(), adapter);
    await adapter.grantRole(await adapter.REGISTER_PQ_CONSOLIDATION_ROLE(), submitter);
    await adapter.grantRole(await adapter.PAUSE_ROLE(), pauser);
    await adapter.grantRole(await adapter.RESUME_ROLE(), admin);
  });

  after(async () => await Snapshot.restore(suiteState));

  beforeEach(async () => (testState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testState));

  context("Constructor", () => {
    const deploy = (args: [string, string, string]) => ethers.deployContract("PQConsolidationAdapter", args);

    it("Reverts if the admin, the gateway or the staking module is zero", async () => {
      const gatewayAddress = gateway.target as string;
      const moduleAddress = stakingModule.target as string;

      await expect(deploy([ZeroAddress, gatewayAddress, moduleAddress])).to.be.revertedWithCustomError(
        adapter,
        "AdminCannotBeZero",
      );
      await expect(deploy([admin.address, ZeroAddress, moduleAddress]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("pqRequestGateway");
      await expect(deploy([admin.address, gatewayAddress, ZeroAddress]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("stakingModule");
    });

    it("Sets the immutables and gives the admin role to the given address", async () => {
      expect(await adapter.PQ_REQUEST_GATEWAY()).to.equal(gateway.target);
      expect(await adapter.STAKING_MODULE()).to.equal(stakingModule.target);

      // `admin` deploys, so another account is named as the admin here
      const deployed = await deploy([stranger.address, gateway.target as string, stakingModule.target as string]);
      expect(await deployed.hasRole(ZeroHash, stranger)).to.equal(true);
      expect(await deployed.hasRole(ZeroHash, admin)).to.equal(false);
    });
  });

  context("requests", () => {
    it("Queues consolidations of two node operators in the input order", async () => {
      const items = [item(0n, 0n, 0n, 2n), item(0n, 2n, 1n, 0n), item(1n, 1n, 1n, 1n)];
      const sources = items.map((i) => key(i.sourceNodeOperatorId, i.sourceKeyIndex));
      const targets = items.map((i) => key(i.targetNodeOperatorId, i.targetKeyIndex));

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
      await expect(register([item(0n, 0n, 0n, 1n)], { sender: stranger }))
        .to.be.revertedWithCustomError(adapter, "AccessControlUnauthorizedAccount")
        .withArgs(stranger.address, id("REGISTER_PQ_CONSOLIDATION_ROLE"));
    });

    it("Reverts on an empty list", async () => {
      await expect(register([])).to.be.revertedWithCustomError(adapter, "EmptyPQConsolidations");
    });
  });

  context("sort order", () => {
    const first = item(0n, 0n, 0n, 2n);

    it("Reverts on a source equal to the previous one with a different target", async () => {
      const source = item(1n, 0n, 0n, 1n);
      const repeated = { ...source, targetNodeOperatorId: 1n, targetKeyIndex: 0n };

      for (const items of [
        [first, source, repeated],
        [source, repeated],
      ]) {
        await expect(register(items)).to.be.revertedWithCustomError(adapter, "InvalidSourcesSortOrder");
      }
    });

    it("Reverts on a decrease of the node operator ID or the key index", async () => {
      for (const items of [
        [first, item(1n, 0n, 0n, 2n), item(0n, 1n, 0n, 2n)],
        [first, item(0n, 2n, 0n, 2n), item(0n, 1n, 0n, 2n)],
        [item(0n, 2n, 0n, 2n), item(0n, 1n, 0n, 2n)],
      ]) {
        await expect(register(items)).to.be.revertedWithCustomError(adapter, "InvalidSourcesSortOrder");
      }
    });

    it("Orders sources by the node operator ID, then the key index", async () => {
      await register([item(0n, 1n, 0n, 2n), item(0n, 2n, 0n, 2n), item(1n, 0n, 0n, 2n), item(1n, 1n, 0n, 2n)]);

      expect((await readPQRegistrationRequests()).map((r) => r.blsPubkey)).to.deep.equal([
        key(0n, 1n),
        key(0n, 2n),
        key(1n, 0n),
        key(1n, 1n),
      ]);
    });
  });

  context("deposited keys", () => {
    it("Reverts for a source key that is not deposited", async () => {
      await expect(register([item(0n, 0n, 0n, 1n), item(1n, OTHER_DEPOSITED, 0n, 1n)]))
        .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
        .withArgs(1n, OTHER_DEPOSITED);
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
      await adapter.connect(pauser).pauseFor(100);

      await expect(register([one])).to.be.revertedWithCustomError(adapter, "ResumedExpected");

      await adapter.resume();
      await expect(register([one])).to.emit(vault, "PQConsolidationRequestAdded");
    });
  });
});
