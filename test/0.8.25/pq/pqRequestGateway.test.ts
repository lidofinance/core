import { expect } from "chai";
import { id, ZeroAddress, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { LidoLocator, PQRequestGateway, WithdrawalVault } from "typechain-types";

import { EIP8483_ADDRESS, findEventsWithInterfaces } from "lib";

import {
  consolidationPayload,
  deployPQVault,
  getSignedRegistration,
  registrationArgs,
  registrationPayload,
} from "test/0.8.9/withdrawalVault/pqRegistrations";
import { updateLidoLocatorImplementation } from "test/deploy";
import { Snapshot } from "test/suite";

import { deployPQStack } from "./pqStack";

const SOURCE = "0x" + "11".repeat(48);
const TARGET = "0x" + "22".repeat(48);

describe("PQRequestGateway.sol", () => {
  let admin: HardhatEthersSigner;
  let adder: HardhatEthersSigner;
  let consolidator: HardhatEthersSigner;
  let committee: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let locator: LidoLocator;
  let gateway: PQRequestGateway;
  let vault: WithdrawalVault;

  let testState: string;

  const consolidate = () => gateway.connect(consolidator).addPQConsolidationRequests([SOURCE], [TARGET]);

  const registrations = () => Promise.all([0, 1].map(getSignedRegistration));

  const register = async () =>
    gateway.connect(adder).addPQRegistrationRequests(...registrationArgs(await registrations(), [32, 8192]));

  before(async () => {
    [admin, adder, consolidator, committee, stranger] = await ethers.getSigners();

    ({ locator, gateway, vault } = await deployPQStack(admin));

    await gateway.grantRole(await gateway.ADD_PQ_REGISTRATION_REQUEST_ROLE(), adder);
    await gateway.grantRole(await gateway.ADD_PQ_CONSOLIDATION_REQUEST_ROLE(), consolidator);
    await gateway.grantRole(await gateway.PAUSE_ROLE(), admin);
    await gateway.grantRole(await gateway.RESUME_ROLE(), admin);
    await gateway.grantRole(await gateway.SHUTDOWN_ROLE(), committee);
  });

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
      await gateway.pauseFor(100);

      await expect(register()).to.be.revertedWithCustomError(gateway, "ResumedExpected");
      await expect(consolidate()).to.be.revertedWithCustomError(gateway, "ResumedExpected");

      await gateway.resume();

      await expect(register()).to.emit(vault, "PQRegistrationRequestAdded");
      await expect(consolidate()).to.emit(vault, "PQConsolidationRequestAdded");
    });
  });

  context("shutdown", () => {
    it("Reverts without the role", async () => {
      // `admin` holds the admin, pause and resume roles
      for (const sender of [admin, adder, consolidator, stranger]) {
        await expect(gateway.connect(sender).shutdown())
          .to.be.revertedWithCustomError(gateway, "AccessControlUnauthorizedAccount")
          .withArgs(sender.address, id("SHUTDOWN_ROLE"));
      }
      expect(await gateway.isShutdown()).to.equal(false);
    });

    it("Stops both entry points, and a resume does not undo it", async () => {
      await expect(gateway.connect(committee).shutdown()).to.emit(gateway, "Shutdown");

      expect(await gateway.isShutdown()).to.equal(true);
      expect(await gateway.isPaused()).to.equal(false);
      await expect(register()).to.be.revertedWithCustomError(gateway, "GatewayShutdown");
      await expect(consolidate()).to.be.revertedWithCustomError(gateway, "GatewayShutdown");

      await gateway.pauseFor(100);
      await gateway.resume();

      await expect(register()).to.be.revertedWithCustomError(gateway, "GatewayShutdown");
      await expect(consolidate()).to.be.revertedWithCustomError(gateway, "GatewayShutdown");
    });

    it("Works while the gateway is paused", async () => {
      await gateway.pauseFor(100);

      await gateway.connect(committee).shutdown();
      await gateway.resume();

      expect(await gateway.isPaused()).to.equal(false);
      await expect(register()).to.be.revertedWithCustomError(gateway, "GatewayShutdown");
      await expect(consolidate()).to.be.revertedWithCustomError(gateway, "GatewayShutdown");
    });

    it("Reverts if the gateway is already shut down", async () => {
      await gateway.connect(committee).shutdown();

      await expect(gateway.connect(committee).shutdown()).to.be.revertedWithCustomError(gateway, "GatewayShutdown");
    });
  });

  context("requests", () => {
    it("Forwards the requests to the vault in order and emits no event of its own", async () => {
      const [first, second] = await registrations();

      const receipt = (await (await register()).wait())!;
      const consolidationReceipt = (await (await consolidate()).wait())!;

      const added = findEventsWithInterfaces(receipt, "PQRegistrationRequestAdded", [vault.interface]);
      expect(added.map(({ args }) => args.request)).to.deep.equal([
        registrationPayload(first, 32),
        registrationPayload(second, 8192),
      ]);
      const consolidated = findEventsWithInterfaces(consolidationReceipt, "PQConsolidationRequestAdded", [
        vault.interface,
      ]);
      expect(consolidated.map(({ args }) => args.request)).to.deep.equal([consolidationPayload(SOURCE, TARGET)]);
      for (const { logs } of [receipt, consolidationReceipt]) {
        expect(logs.filter((log) => log.address === gateway.target)).to.deep.equal([]);
      }
    });

    it("Reverts the whole call while the vault has no address of the registration contract", async () => {
      const unsetVault = await deployPQVault(await gateway.getAddress(), stranger.address);
      await updateLidoLocatorImplementation(await locator.getAddress(), {
        withdrawalVault: await unsetVault.getAddress(),
      });

      await expect(register()).to.be.revertedWithCustomError(unsetVault, "PQRegistrationRequestNotSet");
      await expect(consolidate()).to.be.revertedWithCustomError(unsetVault, "PQRegistrationRequestNotSet");
    });

    it("Reverts the whole call if a request cannot be added", async () => {
      await ethers.provider.send("hardhat_setCode", [EIP8483_ADDRESS, "0x"]);

      await expect(register()).to.be.revertedWithCustomError(vault, "RequestAdditionFailed");
      await expect(consolidate()).to.be.revertedWithCustomError(vault, "RequestAdditionFailed");
    });
  });
});
