import { expect } from "chai";
import { toBeHex, ZeroAddress, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  BaseModule__MockForPQRegistrationAdapter,
  IPQRegistrationAdapter,
  PQRegistrationAdapter,
  PQRequestGateway,
  WithdrawalVault,
} from "typechain-types";

import { findEventsWithInterfaces, readPQRegistrationRequests } from "lib";

import { getSignedRegistration } from "test/0.8.9/withdrawalVault/pqRegistrations";
import { Snapshot } from "test/suite";

import { deployPQStack } from "./pqStack";

const OPERATOR = 1n;
const OTHER_OPERATOR = 2n;
const NONEXISTENT_OPERATOR = 7n;
const DEPOSITED = 3;
const SWEEP_THRESHOLD = 2048;

// Right field lengths, for calls that revert before the proof check.
const unsigned = (keyIndex: number) => ({
  keyIndex,
  pqData: "0x" + "aa".repeat(80),
  signature: "0x" + "aa".repeat(2264),
});

describe("PQRegistrationAdapter.sol", () => {
  let admin: HardhatEthersSigner;
  let owner: HardhatEthersSigner;
  let newOwner: HardhatEthersSigner;
  let registrant: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let gateway: PQRequestGateway;
  let vault: WithdrawalVault;
  let stakingModule: BaseModule__MockForPQRegistrationAdapter;
  let adapter: PQRegistrationAdapter;

  let testState: string;

  const signed = async (keyIndex: number) => {
    const { pqData, signature } = await getSignedRegistration(keyIndex);
    return { keyIndex, pqData, signature };
  };

  const register = (
    registrations: IPQRegistrationAdapter.PQRegistrationStruct[],
    { sender = owner, operator = OPERATOR }: { sender?: HardhatEthersSigner; operator?: bigint } = {},
  ) => adapter.connect(sender).registerPQMaterial(operator, registrations);

  before(async () => {
    [admin, owner, newOwner, registrant, stranger] = await ethers.getSigners();

    ({ gateway, vault } = await deployPQStack(admin));

    stakingModule = await ethers.deployContract("BaseModule__MockForPQRegistrationAdapter");
    await stakingModule.mock__setNodeOperatorOwner(OPERATOR, owner);
    await stakingModule.mock__setNodeOperatorOwner(OTHER_OPERATOR, owner);
    await stakingModule.mock__setDepositedKeysCount(OPERATOR, DEPOSITED);
    // The keys of the shared signed registrations, one more than are deposited.
    for (let i = 0; i <= DEPOSITED; i++) await stakingModule.mock__setKey(OPERATOR, i, toBeHex(i + 1, 48));

    adapter = await ethers.deployContract("PQRegistrationAdapter", [admin, gateway, stakingModule, SWEEP_THRESHOLD]);
    await gateway.grantRole(await gateway.ADD_PQ_REGISTRATION_REQUEST_ROLE(), adapter);
    await adapter.grantRole(await adapter.PAUSE_ROLE(), admin);
    await adapter.grantRole(await adapter.RESUME_ROLE(), admin);
  });

  beforeEach(async () => (testState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testState));

  context("Constructor", () => {
    it("Reverts on a zero argument", async () => {
      await expect(
        ethers.deployContract("PQRegistrationAdapter", [ZeroAddress, gateway, stakingModule, 32]),
      ).to.be.revertedWithCustomError(adapter, "AdminCannotBeZero");
      await expect(ethers.deployContract("PQRegistrationAdapter", [admin, ZeroAddress, stakingModule, 32]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("pqRequestGateway");
      await expect(ethers.deployContract("PQRegistrationAdapter", [admin, gateway, ZeroAddress, 32]))
        .to.be.revertedWithCustomError(adapter, "ZeroArgument")
        .withArgs("stakingModule");
    });

    it("Rejects a sweep threshold outside 32 to 8192 ETH", async () => {
      for (const sweepThreshold of [31, 8193]) {
        await expect(ethers.deployContract("PQRegistrationAdapter", [admin, gateway, stakingModule, sweepThreshold]))
          .to.be.revertedWithCustomError(adapter, "InvalidSweepThreshold")
          .withArgs(sweepThreshold);
      }
      const deployed = await ethers.deployContract("PQRegistrationAdapter", [admin, gateway, stakingModule, 8192]);
      expect(await deployed.SWEEP_THRESHOLD()).to.equal(8192);
    });

    it("Gives the admin role to the given address", async () => {
      // `admin` deploys, so another account is named as the admin here
      const deployed = await ethers.deployContract("PQRegistrationAdapter", [stranger, gateway, stakingModule, 32]);

      expect(await deployed.hasRole(ZeroHash, stranger)).to.equal(true);
      expect(await deployed.hasRole(ZeroHash, admin)).to.equal(false);
    });
  });

  context("requests", () => {
    it("Queues the registrations of several keys in the input order", async () => {
      const registrations = [await signed(0), await signed(DEPOSITED - 1)];

      const receipt = await (await register(registrations)).wait();

      const requested = findEventsWithInterfaces(receipt!, "PQRegistrationRequested", [adapter.interface]);
      expect(requested.map(({ args }) => args.toArray())).to.deep.equal(
        registrations.map(({ keyIndex }) => [OPERATOR, BigInt(keyIndex)]),
      );
      const vaultAddress = (await vault.getAddress()).toLowerCase();
      expect(await readPQRegistrationRequests()).to.deep.equal(
        registrations.map(({ keyIndex, pqData }) => ({
          address: vaultAddress,
          blsPubkey: toBeHex(keyIndex + 1, 48),
          pqData,
          sweepThreshold: SWEEP_THRESHOLD,
        })),
      );
    });

    it("Reverts on an empty list", async () => {
      await expect(register([])).to.be.revertedWithCustomError(adapter, "EmptyPQRegistrations");
    });

    it("Reverts the whole call if a request cannot be added", async () => {
      await expect(register([unsigned(0)])).to.be.revertedWithCustomError(vault, "RequestAdditionFailed");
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
  });

  context("sort order", () => {
    it("Reverts on a key index equal to the previous one", async () => {
      for (const keyIndex of [0, 2]) {
        await expect(register([unsigned(keyIndex), unsigned(keyIndex)])).to.be.revertedWithCustomError(
          adapter,
          "InvalidKeyIndicesSortOrder",
        );
      }
    });

    it("Reverts on a key index lower than the previous one", async () => {
      await expect(register([unsigned(0), unsigned(2), unsigned(1)])).to.be.revertedWithCustomError(
        adapter,
        "InvalidKeyIndicesSortOrder",
      );
    });
  });

  context("deposited keys", () => {
    it("Reverts if a later key is not deposited", async () => {
      for (const keyIndex of [DEPOSITED, DEPOSITED + 1]) {
        await expect(register([unsigned(0), unsigned(keyIndex)]))
          .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
          .withArgs(OPERATOR, keyIndex);
      }
    });
  });

  context("registrant", () => {
    const setRegistrant = (address: string, sender = owner) => adapter.connect(sender).setRegistrant(OPERATOR, address);

    const registerAs = async (sender: HardhatEthersSigner) => register([await signed(0)], { sender });

    it("Lets the registrant register, for its node operator only", async () => {
      await expect(setRegistrant(registrant.address))
        .to.emit(adapter, "RegistrantSet")
        .withArgs(OPERATOR, registrant.address);
      expect(await adapter.getRegistrant(OPERATOR)).to.equal(registrant.address);

      await expect(registerAs(registrant)).to.emit(vault, "PQRegistrationRequestAdded");
      await expect(registerAs(owner)).to.emit(adapter, "PQRegistrationRequested");
      expect(await adapter.getRegistrant(OTHER_OPERATOR)).to.equal(ZeroAddress);
      await expect(
        register([unsigned(0)], { sender: registrant, operator: OTHER_OPERATOR }),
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

    it("Keeps working when the owner changes, until the new owner replaces it", async () => {
      await setRegistrant(registrant.address);
      await stakingModule.mock__setNodeOperatorOwner(OPERATOR, newOwner);

      expect(await adapter.getRegistrant(OPERATOR)).to.equal(registrant.address);
      await expect(registerAs(registrant)).to.emit(adapter, "PQRegistrationRequested");
      await expect(registerAs(owner)).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
      await expect(setRegistrant(stranger.address, owner)).to.be.revertedWithCustomError(
        adapter,
        "SenderIsNotEligible",
      );

      await setRegistrant(stranger.address, newOwner);
      expect(await adapter.getRegistrant(OPERATOR)).to.equal(stranger.address);
      await expect(registerAs(registrant)).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
      await expect(registerAs(stranger)).to.emit(adapter, "PQRegistrationRequested");
    });

    it("Can be replaced or cleared, but not set to the same address", async () => {
      await expect(setRegistrant(ZeroAddress)).to.be.revertedWithCustomError(adapter, "SameAddress");
      await setRegistrant(registrant.address);
      await expect(setRegistrant(registrant.address)).to.be.revertedWithCustomError(adapter, "SameAddress");

      await setRegistrant(stranger.address);
      await expect(registerAs(registrant)).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
      await expect(registerAs(stranger)).to.emit(adapter, "PQRegistrationRequested");

      await expect(setRegistrant(ZeroAddress)).to.emit(adapter, "RegistrantSet").withArgs(OPERATOR, ZeroAddress);
      expect(await adapter.getRegistrant(OPERATOR)).to.equal(ZeroAddress);
      await expect(registerAs(stranger)).to.be.revertedWithCustomError(adapter, "SenderIsNotEligible");
      await expect(setRegistrant(ZeroAddress)).to.be.revertedWithCustomError(adapter, "SameAddress");
    });
  });

  context("pause", () => {
    it("Stops registrations, but not the registrant setting, until resumed", async () => {
      await adapter.pauseFor(100);

      await expect(register([await signed(0)])).to.be.revertedWithCustomError(adapter, "ResumedExpected");
      await expect(adapter.connect(owner).setRegistrant(OPERATOR, registrant)).to.emit(adapter, "RegistrantSet");
      expect(await adapter.getRegistrant(OPERATOR)).to.equal(registrant.address);

      await adapter.resume();
      await expect(register([await signed(0)])).to.emit(vault, "PQRegistrationRequestAdded");
    });
  });
});
