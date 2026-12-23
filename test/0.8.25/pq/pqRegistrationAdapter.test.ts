import { expect } from "chai";
import { dataSlice, toBeHex, ZeroAddress, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  BaseModule__MockForPQRegistrationAdapter,
  IPQRegistrationAdapter,
  PQRegistrationAdapter,
  PQRequestGateway,
  WithdrawalVault,
} from "typechain-types";

import { readPQRegistrationRequests } from "lib";

import { getSignedRegistration } from "test/0.8.9/withdrawalVault/pqRegistrations";
import { Snapshot } from "test/suite";

import { deployPQStack } from "./pqStack";

const OPERATOR = 1n;
const OTHER_OPERATOR = 2n;
const NONEXISTENT_OPERATOR = 7n;
const DEPOSITED = 6n;
const SWEEP_THRESHOLD = 2048;

// Key indices of OPERATOR that hold the BLS public keys of the shared signed registrations, in their order.
const KEY_INDICES = [0n, 2n, 3n, DEPOSITED - 1n];

// Right field lengths, for calls that revert before the proof check.
const unsigned = (keyIndex: bigint) => ({
  keyIndex,
  pqData: "0x" + "aa".repeat(80),
  signature: "0x" + "aa".repeat(2264),
});

describe("PQRegistrationAdapter.sol", () => {
  let admin: HardhatEthersSigner;
  let owner: HardhatEthersSigner;
  let newOwner: HardhatEthersSigner;
  let registrant: HardhatEthersSigner;
  let pauser: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let gateway: PQRequestGateway;
  let vault: WithdrawalVault;
  let stakingModule: BaseModule__MockForPQRegistrationAdapter;
  let adapter: PQRegistrationAdapter;

  let suiteState: string;
  let testState: string;

  const signed = async (key: number) => {
    const { pqData, signature } = await getSignedRegistration(key);
    return { keyIndex: KEY_INDICES[key], pqData, signature };
  };

  const register = (
    registrations: IPQRegistrationAdapter.PQRegistrationStruct[],
    { sender = owner, operator = OPERATOR }: { sender?: HardhatEthersSigner; operator?: bigint } = {},
  ) => adapter.connect(sender).registerPQMaterial(operator, registrations);

  before(async () => {
    suiteState = await Snapshot.take();
    [admin, owner, newOwner, registrant, pauser, stranger] = await ethers.getSigners();

    ({ gateway, vault } = await deployPQStack(admin, pauser));

    stakingModule = await ethers.deployContract("BaseModule__MockForPQRegistrationAdapter");
    for (const operator of [OPERATOR, OTHER_OPERATOR]) {
      await stakingModule.mock__setNodeOperatorOwner(operator, owner);
      await stakingModule.mock__setDepositedKeysCount(operator, DEPOSITED);
    }
    for (const [key, keyIndex] of KEY_INDICES.entries()) {
      await stakingModule.mock__setKey(OPERATOR, keyIndex, toBeHex(key + 1, 48));
    }

    adapter = await ethers.deployContract("PQRegistrationAdapter", [admin, gateway, stakingModule, SWEEP_THRESHOLD]);
    await gateway.grantRole(await gateway.ADD_PQ_REGISTRATION_REQUEST_ROLE(), adapter);
    await adapter.grantRole(await adapter.PAUSE_ROLE(), pauser);
    await adapter.grantRole(await adapter.RESUME_ROLE(), admin);
  });

  after(async () => await Snapshot.restore(suiteState));

  beforeEach(async () => (testState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testState));

  context("Constructor", () => {
    const deploy = (args: [string, string, string, number]) => ethers.deployContract("PQRegistrationAdapter", args);

    it("Reverts on a zero argument", async () => {
      const gatewayAddress = gateway.target as string;
      const moduleAddress = stakingModule.target as string;

      await expect(deploy([ZeroAddress, gatewayAddress, moduleAddress, 32])).to.be.revertedWithCustomError(
        adapter,
        "AdminCannotBeZero",
      );
      await expect(deploy([admin.address, ZeroAddress, moduleAddress, 32]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("pqRequestGateway");
      await expect(deploy([admin.address, gatewayAddress, ZeroAddress, 32]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("stakingModule");
      await expect(deploy([admin.address, gatewayAddress, moduleAddress, 0]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("sweepThreshold");
    });

    it("Sets the immutables and gives the admin role to the given address", async () => {
      expect(await adapter.PQ_REQUEST_GATEWAY()).to.equal(gateway.target);
      expect(await adapter.STAKING_MODULE()).to.equal(stakingModule.target);
      expect(await adapter.SWEEP_THRESHOLD()).to.equal(SWEEP_THRESHOLD);

      // `admin` deploys, so another account is named as the admin here
      const deployed = await deploy([stranger.address, gateway.target as string, stakingModule.target as string, 32]);
      expect(await deployed.hasRole(ZeroHash, stranger)).to.equal(true);
      expect(await deployed.hasRole(ZeroHash, admin)).to.equal(false);
    });
  });

  context("requests", () => {
    it("Queues the registrations of several keys in the input order", async () => {
      const order = [0, 1, 2, 3];
      const registrations = await Promise.all(order.map(signed));

      const receipt = await (await register(registrations)).wait();

      const requested = receipt!.logs
        .filter((log) => log.address === adapter.target)
        .map((log) => adapter.interface.parseLog(log)!.args.toArray());
      expect(requested).to.deep.equal(order.map((key) => [OPERATOR, KEY_INDICES[key]]));
      const added = receipt!.logs
        .filter((log) => log.address === vault.target)
        .map((log) => vault.interface.parseLog(log)!);
      const signedRegistrations = await Promise.all(order.map(getSignedRegistration));
      expect(added.map((log) => [log.name, dataSlice(log.args.request, 0, 48)])).to.deep.equal(
        signedRegistrations.map((r) => ["PQRegistrationRequestAdded", r.blsPubkey]),
      );
      const vaultAddress = (await vault.getAddress()).toLowerCase();
      expect(await readPQRegistrationRequests()).to.deep.equal(
        signedRegistrations.map(({ blsPubkey, pqData }) => ({
          address: vaultAddress,
          blsPubkey,
          pqData,
          sweepThreshold: SWEEP_THRESHOLD,
        })),
      );
    });
  });

  context("access", () => {
    it("Reverts for a node operator that does not exist", async () => {
      await expect(register([], { operator: NONEXISTENT_OPERATOR })).to.be.revertedWithCustomError(
        adapter,
        "NodeOperatorDoesNotExist",
      );
      await expect(
        adapter.connect(owner).setRegistrant(NONEXISTENT_OPERATOR, registrant),
      ).to.be.revertedWithCustomError(adapter, "NodeOperatorDoesNotExist");
      expect(await adapter.getRegistrant(NONEXISTENT_OPERATOR)).to.equal(ZeroAddress);
    });

    it("Reverts if the caller is neither the owner nor the registrant", async () => {
      await expect(register([], { sender: stranger })).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
    });

    it("Reverts on an empty list", async () => {
      await expect(register([])).to.be.revertedWithCustomError(adapter, "EmptyRegistrations");
    });
  });

  context("sort order", () => {
    it("Reverts on a key index equal to the previous one", async () => {
      for (const keyIndices of [
        [0n, 2n, 2n],
        [2n, 2n],
      ]) {
        await expect(register(keyIndices.map(unsigned))).to.be.revertedWithCustomError(
          adapter,
          "InvalidKeyIndicesSortOrder",
        );
      }
    });

    it("Reverts on a key index lower than the previous one", async () => {
      for (const keyIndices of [
        [0n, 3n, 2n],
        [3n, 2n],
      ]) {
        await expect(register(keyIndices.map(unsigned))).to.be.revertedWithCustomError(
          adapter,
          "InvalidKeyIndicesSortOrder",
        );
      }
    });
  });

  context("deposited keys", () => {
    it("Reverts if a later key is not deposited", async () => {
      await expect(register([unsigned(0n), unsigned(DEPOSITED)]))
        .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
        .withArgs(OPERATOR, DEPOSITED);
    });
  });

  context("registrant", () => {
    const setRegistrant = (address: string, sender = owner, operator = OPERATOR) =>
      adapter.connect(sender).setRegistrant(operator, address);

    const registerAs = async (sender: HardhatEthersSigner) => register([await signed(0)], { sender });

    it("Lets the registrant register, for its node operator only", async () => {
      await expect(setRegistrant(registrant.address))
        .to.emit(adapter, "RegistrantSet")
        .withArgs(OPERATOR, owner.address, registrant.address);
      expect(await adapter.getRegistrant(OPERATOR)).to.equal(registrant.address);

      await expect(registerAs(registrant)).to.emit(adapter, "PQRegistrationRequested");
      expect((await readPQRegistrationRequests()).map((r) => r.blsPubkey)).to.deep.equal([
        (await getSignedRegistration(0)).blsPubkey,
      ]);
      await expect(registerAs(owner)).to.emit(adapter, "PQRegistrationRequested");
      expect(await adapter.getRegistrant(OTHER_OPERATOR)).to.equal(ZeroAddress);
      await expect(
        register([unsigned(0n)], { sender: registrant, operator: OTHER_OPERATOR }),
      ).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
    });

    it("Can be set only by the owner", async () => {
      await setRegistrant(registrant.address);

      for (const sender of [registrant, stranger, admin]) {
        await expect(setRegistrant(sender.address, sender)).to.be.revertedWithCustomError(
          adapter,
          "SenderIsNotEligible",
        );
      }
    });

    it("Stops working when the owner changes and works again when it returns", async () => {
      await setRegistrant(registrant.address);
      await stakingModule.mock__setNodeOperatorOwner(OPERATOR, newOwner);

      expect(await adapter.getRegistrant(OPERATOR)).to.equal(ZeroAddress);
      await expect(registerAs(registrant)).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
      await expect(registerAs(owner)).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
      await expect(setRegistrant(stranger.address, owner)).to.be.revertedWithCustomError(
        adapter,
        "SenderIsNotEligible",
      );

      await setRegistrant(stranger.address, newOwner);
      expect(await adapter.getRegistrant(OPERATOR)).to.equal(stranger.address);

      await stakingModule.mock__setNodeOperatorOwner(OPERATOR, owner);
      expect(await adapter.getRegistrant(OPERATOR)).to.equal(registrant.address);
      await expect(registerAs(stranger)).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
      await expect(registerAs(registrant)).to.emit(adapter, "PQRegistrationRequested");
    });

    it("Can be replaced or cleared, and emits even if nothing changes", async () => {
      await setRegistrant(registrant.address);

      await expect(setRegistrant(stranger.address))
        .to.emit(adapter, "RegistrantSet")
        .withArgs(OPERATOR, owner.address, stranger.address);
      expect(await adapter.getRegistrant(OPERATOR)).to.equal(stranger.address);
      await expect(registerAs(registrant)).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
      await expect(registerAs(stranger)).to.emit(adapter, "PQRegistrationRequested");

      for (let i = 0; i < 2; i++) {
        await expect(setRegistrant(ZeroAddress))
          .to.emit(adapter, "RegistrantSet")
          .withArgs(OPERATOR, owner.address, ZeroAddress);
      }
      expect(await adapter.getRegistrant(OPERATOR)).to.equal(ZeroAddress);
      await expect(registerAs(stranger)).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
    });
  });

  context("pause", () => {
    it("Stops registrations, but not the registrant setting, until resumed", async () => {
      await adapter.connect(pauser).pauseFor(100);

      await expect(register([await signed(0)])).to.be.revertedWithCustomError(adapter, "ResumedExpected");
      await expect(adapter.connect(owner).setRegistrant(OPERATOR, registrant)).to.emit(adapter, "RegistrantSet");
      expect(await adapter.getRegistrant(OPERATOR)).to.equal(registrant.address);

      await adapter.resume();
      await expect(register([await signed(0)])).to.emit(vault, "PQRegistrationRequestAdded");
    });
  });
});
