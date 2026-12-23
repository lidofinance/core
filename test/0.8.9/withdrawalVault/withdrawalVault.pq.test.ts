import { expect } from "chai";
import { concat, dataSlice, ZeroAddress, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { WithdrawalVault } from "typechain-types";

import {
  certainAddress,
  EIP7002_ADDRESS,
  EIP7251_ADDRESS,
  EIP8483_ADDRESS,
  EIP8483_VERIFIER_ADDRESS,
  ensureEIP8483PQRegistrationRequestContractPresent,
  impersonate,
  proxify,
  readPQRegistrationRequests,
} from "lib";

import { Snapshot } from "test/suite";

import {
  consolidationPayload,
  getSignedRegistration,
  registrationArgs,
  registrationPayload,
  SignedPQRegistration,
} from "./pqRegistrations";

const bytes = (length: number, fill = "aa") => "0x" + fill.repeat(length);
const SOURCE = bytes(48, "11");
const TARGET = bytes(48, "22");

describe("WithdrawalVault.sol: PQ requests", () => {
  let owner: HardhatEthersSigner;
  let gateway: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let vault: WithdrawalVault;
  let vaultAddress: string;

  let suiteState: string;
  let testState: string;

  const deployImpl = (pqRequestGateway: string, pqRegistrationRequest: string) =>
    ethers.deployContract("WithdrawalVault", [
      certainAddress("lido"),
      certainAddress("treasury"),
      certainAddress("triggerableWithdrawalsGateway"),
      certainAddress("consolidationGateway"),
      EIP7002_ADDRESS,
      EIP7251_ADDRESS,
      pqRequestGateway,
      pqRegistrationRequest,
    ]);

  const register = (registrations: SignedPQRegistration[], sweepThresholds: number[]) =>
    vault.connect(gateway).addPQRegistrationRequests(...registrationArgs(registrations, sweepThresholds));

  const consolidate = (sources: string[], targets: string[]) =>
    vault.connect(gateway).addPQConsolidationRequests(sources, targets);

  // Unsigned registration with the right field lengths, for calls that revert before the proof check.
  const dummy = () => ({ blsPubkey: bytes(48), pqData: bytes(80), signature: bytes(2264) });

  before(async () => {
    suiteState = await Snapshot.take();
    [owner, gateway, stranger] = await ethers.getSigners();

    await ensureEIP8483PQRegistrationRequestContractPresent();

    [vault] = await proxify({ impl: await deployImpl(gateway.address, EIP8483_ADDRESS), admin: owner });
    await vault.initialize();
    vaultAddress = await vault.getAddress();
  });

  after(async () => await Snapshot.restore(suiteState));

  beforeEach(async () => (testState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testState));

  context("Constructor", () => {
    it("Reverts if a PQ address is zero", async () => {
      await expect(deployImpl(ZeroAddress, EIP8483_ADDRESS)).to.be.revertedWithCustomError(vault, "ZeroAddress");
      await expect(deployImpl(gateway.address, ZeroAddress)).to.be.revertedWithCustomError(vault, "ZeroAddress");
    });

    it("Sets the PQ immutables", async () => {
      expect(await vault.PQ_REQUEST_GATEWAY()).to.equal(gateway.address);
      expect(await vault.PQ_REGISTRATION_REQUEST()).to.equal(EIP8483_ADDRESS);
    });
  });

  context("access", () => {
    it("Reverts if the caller is not the PQ request gateway", async () => {
      const otherGateways = [await vault.TRIGGERABLE_WITHDRAWALS_GATEWAY(), await vault.CONSOLIDATION_GATEWAY()];
      const senders = [stranger, ...(await Promise.all(otherGateways.map((a) => impersonate(a, 10n ** 18n))))];

      for (const sender of senders) {
        await expect(vault.connect(sender).addPQRegistrationRequests([], [], [], [])).to.be.revertedWithCustomError(
          vault,
          "NotPQRequestGateway",
        );
        await expect(vault.connect(sender).addPQConsolidationRequests([], [])).to.be.revertedWithCustomError(
          vault,
          "NotPQRequestGateway",
        );
      }
    });
  });

  context("requests to the real contract", () => {
    it("Queues registrations with a big-endian threshold, dequeued little-endian", async () => {
      const registrations = await Promise.all([0, 1, 2].map(getSignedRegistration));
      const thresholds = [32, 2048, 8192];
      const payloads = registrations.map((r, i) => registrationPayload(r, thresholds[i]));

      expect(payloads.map((p) => p.slice(2 + 128 * 2, 2 + 130 * 2))).to.deep.equal(["0020", "0800", "2000"]);

      const tx = register(registrations, thresholds);
      await expect(tx)
        .to.emit(vault, "PQRegistrationRequestAdded")
        .withArgs(payloads[0])
        .and.to.emit(vault, "PQRegistrationRequestAdded")
        .withArgs(payloads[1])
        .and.to.emit(vault, "PQRegistrationRequestAdded")
        .withArgs(payloads[2]);
      await expect(tx).not.to.emit(vault, "PQConsolidationRequestAdded");

      expect(await readPQRegistrationRequests()).to.deep.equal(
        registrations.map((r, i) => ({
          address: vaultAddress.toLowerCase(),
          blsPubkey: r.blsPubkey,
          pqData: r.pqData,
          sweepThreshold: thresholds[i],
        })),
      );
    });

    it("Queues consolidations with 32 zero bytes and the target key", async () => {
      const sources = [SOURCE, bytes(48, "33")];
      const targets = [TARGET, TARGET];

      const tx = consolidate(sources, targets);
      await expect(tx)
        .to.emit(vault, "PQConsolidationRequestAdded")
        .withArgs(consolidationPayload(sources[0], targets[0]))
        .and.to.emit(vault, "PQConsolidationRequestAdded")
        .withArgs(consolidationPayload(sources[1], targets[1]));
      await expect(tx).not.to.emit(vault, "PQRegistrationRequestAdded");

      expect(await readPQRegistrationRequests()).to.deep.equal(
        sources.map((blsPubkey, i) => ({
          address: vaultAddress.toLowerCase(),
          blsPubkey,
          pqData: concat([ZeroHash, targets[i]]),
          sweepThreshold: 0,
        })),
      );
    });

    it("Rolls back the first registration if the second one fails", async () => {
      const first = await getSignedRegistration(0);
      const second = { ...first, blsPubkey: bytes(48) };

      await expect(register([first, second], [32, 32]))
        .to.be.revertedWithCustomError(vault, "RequestAdditionFailed")
        .withArgs(registrationPayload(second, 32));

      expect(await readPQRegistrationRequests()).to.deep.equal([]);
    });

    it("Reverts if the PQ material of a registration starts with the 32 zero bytes of a consolidation", async () => {
      const signed = await getSignedRegistration(0);
      const registration = { ...signed, pqData: concat([ZeroHash, dataSlice(signed.pqData, 32)]) };

      // With a verifier that accepts every proof, only the registration contract can still reject the zero bytes
      await ethers.provider.send("hardhat_setCode", [EIP8483_VERIFIER_ADDRESS, "0x600160005260206000f3"]);
      await expect(register([{ ...signed, blsPubkey: SOURCE }], [32])).to.emit(vault, "PQRegistrationRequestAdded");

      await expect(register([registration], [32]))
        .to.be.revertedWithCustomError(vault, "RequestAdditionFailed")
        .withArgs(registrationPayload(registration, 32));
    });

    it("Reverts while the queue is disabled", async () => {
      const system = await impersonate("0xfffffffffffffffffffffffffffffffffffffffe", 10n ** 18n);
      await system.sendTransaction({ to: EIP8483_ADDRESS, data: "0x00" });

      await expect(register([await getSignedRegistration(0)], [32])).to.be.revertedWithCustomError(
        vault,
        "RequestAdditionFailed",
      );
      await expect(consolidate([SOURCE], [TARGET])).to.be.revertedWithCustomError(vault, "RequestAdditionFailed");
    });

    it("Reverts if there is no code at the request address", async () => {
      await ethers.provider.send("hardhat_setCode", [EIP8483_ADDRESS, "0x"]);

      await expect(register([dummy()], [32])).to.be.revertedWithCustomError(vault, "RequestAdditionFailed");
      await expect(consolidate([SOURCE], [TARGET])).to.be.revertedWithCustomError(vault, "RequestAdditionFailed");
    });
  });

  context("input checks", () => {
    it("Reverts on empty arrays", async () => {
      await expect(register([], [])).to.be.revertedWithCustomError(vault, "ZeroArgument").withArgs("blsPubkeys");
      await expect(consolidate([], []))
        .to.be.revertedWithCustomError(vault, "ZeroArgument")
        .withArgs("sourceBLSPubkeys");
    });

    it("Reverts if the array lengths do not match", async () => {
      const full = registrationArgs([dummy(), dummy()], [32, 32]);

      for (const companion of [1, 2, 3]) {
        for (const length of [1, 3]) {
          const args = full.map((array, i) =>
            i === companion ? [...array, array[0]].slice(0, length) : array,
          ) as unknown as typeof full;
          await expect(vault.connect(gateway).addPQRegistrationRequests(...args))
            .to.be.revertedWithCustomError(vault, "ArraysLengthMismatch")
            .withArgs(2, length);
        }
      }

      await expect(consolidate([SOURCE, SOURCE], [TARGET]))
        .to.be.revertedWithCustomError(vault, "ArraysLengthMismatch")
        .withArgs(2, 1);
      await expect(consolidate([SOURCE], [TARGET, TARGET]))
        .to.be.revertedWithCustomError(vault, "ArraysLengthMismatch")
        .withArgs(1, 2);
    });

    it("Reverts if a BLS public key of a registration is not 48 bytes", async () => {
      const registration = { blsPubkey: bytes(47), pqData: bytes(81), signature: bytes(2264) };

      await expect(register([registration], [32]))
        .to.be.revertedWithCustomError(vault, "InvalidPublicKeyLength")
        .withArgs(registration.blsPubkey);
    });

    it("Reverts if the PQ material is not 80 bytes", async () => {
      // adds up to the 128 bytes of a consolidation
      const registration = { blsPubkey: bytes(48), pqData: bytes(78), signature: "0x" };

      await expect(register([registration], [32]))
        .to.be.revertedWithCustomError(vault, "InvalidPQDataLength")
        .withArgs(registration.pqData);
    });

    it("Reverts if the signature is not 2264 bytes", async () => {
      const registration = { ...dummy(), signature: bytes(2263) };

      await expect(register([registration], [32]))
        .to.be.revertedWithCustomError(vault, "InvalidSignatureLength")
        .withArgs(registration.signature);
    });

    it("Reverts if a consolidation key is not 48 bytes", async () => {
      await expect(consolidate([bytes(47)], [bytes(49)]))
        .to.be.revertedWithCustomError(vault, "InvalidPublicKeyLength")
        .withArgs(bytes(47));
      await expect(consolidate([SOURCE], [bytes(47)]))
        .to.be.revertedWithCustomError(vault, "InvalidPublicKeyLength")
        .withArgs(bytes(47));
    });
  });
});
