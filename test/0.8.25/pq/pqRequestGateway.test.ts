import { expect } from "chai";
import { id, ZeroAddress, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { LidoLocator, PQRequestGateway, WithdrawalVault } from "typechain-types";

import { readPQRegistrationRequests } from "lib";

import {
  getSignedRegistration,
  registrationArgs,
  registrationPayload,
} from "test/0.8.9/withdrawalVault/pqRegistrations";
import { Snapshot } from "test/suite";

import { deployPQStack } from "./pqStack";

const SOURCE = "0x" + "11".repeat(48);
const TARGET = "0x" + "22".repeat(48);

describe("PQRequestGateway.sol", () => {
  let admin: HardhatEthersSigner;
  let adder: HardhatEthersSigner;
  let consolidator: HardhatEthersSigner;
  let pauser: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let locator: LidoLocator;
  let gateway: PQRequestGateway;
  let vault: WithdrawalVault;

  let suiteState: string;
  let testState: string;

  const consolidate = () => gateway.connect(consolidator).addPQConsolidationRequests([SOURCE], [TARGET]);

  const register = async () =>
    gateway.connect(adder).addPQRegistrationRequests(...registrationArgs([await getSignedRegistration(0)], [32]));

  before(async () => {
    suiteState = await Snapshot.take();
    [admin, adder, consolidator, pauser, stranger] = await ethers.getSigners();

    ({ locator, gateway, vault } = await deployPQStack(admin, pauser));

    await gateway.grantRole(await gateway.ADD_PQ_REGISTRATION_REQUEST_ROLE(), adder);
    await gateway.grantRole(await gateway.ADD_PQ_CONSOLIDATION_REQUEST_ROLE(), consolidator);
  });

  after(async () => await Snapshot.restore(suiteState));

  beforeEach(async () => (testState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testState));

  context("Constructor", () => {
    it("Reverts if the admin or the locator is zero", async () => {
      await expect(ethers.deployContract("PQRequestGateway", [ZeroAddress, locator])).to.be.revertedWithCustomError(
        gateway,
        "AdminCannotBeZero",
      );
      await expect(ethers.deployContract("PQRequestGateway", [admin, ZeroAddress]))
        .to.be.revertedWithCustomError(gateway, "ZeroArgument")
        .withArgs("lidoLocator");
    });

    it("Gives the admin role to the given address", async () => {
      // `admin` deploys, so another account is named as the admin here
      const deployed = await ethers.deployContract("PQRequestGateway", [stranger, locator]);

      expect(await deployed.hasRole(ZeroHash, stranger)).to.equal(true);
      expect(await deployed.hasRole(ZeroHash, admin)).to.equal(false);
    });
  });

  context("roles", () => {
    it("Reverts each entry point without its own role", async () => {
      await expect(gateway.connect(consolidator).addPQRegistrationRequests([], [], [], []))
        .to.be.revertedWithCustomError(gateway, "AccessControlUnauthorizedAccount")
        .withArgs(consolidator.address, id("ADD_PQ_REGISTRATION_REQUEST_ROLE"));
      await expect(gateway.connect(adder).addPQConsolidationRequests([], []))
        .to.be.revertedWithCustomError(gateway, "AccessControlUnauthorizedAccount")
        .withArgs(adder.address, id("ADD_PQ_CONSOLIDATION_REQUEST_ROLE"));
    });
  });

  context("pause", () => {
    it("Stops both entry points until resumed", async () => {
      await gateway.connect(pauser).pauseFor(100);

      await expect(register()).to.be.revertedWithCustomError(gateway, "ResumedExpected");
      await expect(consolidate()).to.be.revertedWithCustomError(gateway, "ResumedExpected");

      await gateway.resume();

      await expect(register()).to.emit(vault, "PQRegistrationRequestAdded");
      await expect(consolidate()).to.emit(vault, "PQConsolidationRequestAdded");
    });
  });

  context("requests", () => {
    it("Queues a registration from the vault and emits no event of its own", async () => {
      const registration = await getSignedRegistration(0);

      const tx = await register();
      await expect(tx).to.emit(vault, "PQRegistrationRequestAdded").withArgs(registrationPayload(registration, 32));
      const receipt = await tx.wait();
      expect(receipt!.logs.filter((log) => log.address === gateway.target)).to.deep.equal([]);

      expect(await readPQRegistrationRequests()).to.deep.equal([
        {
          address: (await vault.getAddress()).toLowerCase(),
          blsPubkey: registration.blsPubkey,
          pqData: registration.pqData,
          sweepThreshold: 32,
        },
      ]);
    });
  });
});
