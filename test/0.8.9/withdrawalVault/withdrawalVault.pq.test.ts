import { expect } from "chai";
import { concat, dataSlice, ZeroAddress, ZeroHash, zeroPadValue } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { WithdrawalVault } from "typechain-types";

import {
  certainAddress,
  EIP8483_ADDRESS,
  EIP8483_VERIFIER_ADDRESS,
  ensureEIP8483PQRegistrationRequestContractPresent,
  findEventsWithInterfaces,
  impersonate,
  readPQRegistrationRequests,
  streccak,
} from "lib";

import { Snapshot } from "test/suite";

import {
  consolidationPayload,
  deployPQVault,
  getSignedRegistration,
  registrationArgs,
  registrationPayload,
  SignedPQRegistration,
} from "./pqRegistrations";

const bytes = (length: number, fill = "aa") => "0x" + fill.repeat(length);
const SOURCE = bytes(48, "11");
const TARGET = bytes(48, "22");

describe("WithdrawalVault.sol: PQ requests", () => {
  let admin: HardhatEthersSigner;
  let gateway: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;
  let setter: HardhatEthersSigner;

  let vault: WithdrawalVault;
  let vaultAddress: string;

  let testState: string;

  const register = (registrations: SignedPQRegistration[], sweepThresholds: number[]) =>
    vault.connect(gateway).addPQRegistrationRequests(...registrationArgs(registrations, sweepThresholds));

  const consolidate = (sources: string[], targets: string[]) =>
    vault.connect(gateway).addPQConsolidationRequests(sources, targets);

  // Unsigned registration with the right field lengths, for calls that revert before the proof check.
  const dummy = () => ({ blsPubkey: bytes(48), pqData: bytes(80), signature: bytes(2264) });

  before(async () => {
    [admin, gateway, stranger, setter] = await ethers.getSigners();

    await ensureEIP8483PQRegistrationRequestContractPresent();

    vault = await deployPQVault(gateway.address);
    vaultAddress = (await vault.getAddress()).toLowerCase();
  });

  beforeEach(async () => (testState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testState));

  context("Constructor", () => {
    it("Reverts if a PQ address is zero", async () => {
      await expect(deployPQVault(ZeroAddress)).to.be.revertedWithCustomError(vault, "ZeroAddress");
      await expect(deployPQVault(gateway.address, ZeroAddress)).to.be.revertedWithCustomError(vault, "ZeroAddress");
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

  context("address of the registration contract", () => {
    let unsetVault: WithdrawalVault;

    before(async () => {
      unsetVault = await deployPQVault(gateway.address, setter.address);
    });

    it("Is zero after the deployment, and the requests revert", async () => {
      expect(await unsetVault.PQ_REGISTRATION_REQUEST_SETTER()).to.equal(setter.address);
      expect(await unsetVault.getPQRegistrationRequest()).to.equal(ZeroAddress);

      await expect(
        unsetVault.connect(gateway).addPQRegistrationRequests(...registrationArgs([dummy()], [32])),
      ).to.be.revertedWithCustomError(unsetVault, "PQRegistrationRequestNotSet");
      await expect(
        unsetVault.connect(gateway).addPQConsolidationRequests([SOURCE], [TARGET]),
      ).to.be.revertedWithCustomError(unsetVault, "PQRegistrationRequestNotSet");
    });

    it("Reverts if the caller is not the setter", async () => {
      for (const sender of [admin, gateway, stranger]) {
        await expect(
          unsetVault.connect(sender).setPQRegistrationRequest(EIP8483_ADDRESS),
        ).to.be.revertedWithCustomError(unsetVault, "NotPQRegistrationRequestSetter");
      }
    });

    it("Reverts if the address is zero", async () => {
      await expect(unsetVault.connect(setter).setPQRegistrationRequest(ZeroAddress)).to.be.revertedWithCustomError(
        unsetVault,
        "ZeroAddress",
      );
    });

    it("Sets the address", async () => {
      await expect(unsetVault.connect(setter).setPQRegistrationRequest(EIP8483_ADDRESS))
        .to.emit(unsetVault, "PQRegistrationRequestSet")
        .withArgs(EIP8483_ADDRESS);

      expect(await unsetVault.getPQRegistrationRequest()).to.equal(EIP8483_ADDRESS);
      expect(
        await ethers.provider.getStorage(unsetVault, streccak("lido.WithdrawalVaultEIP7685.pqRegistrationRequest")),
      ).to.equal(zeroPadValue(EIP8483_ADDRESS, 32).toLowerCase());
    });

    it("Sends the requests to the address that was set", async () => {
      // A second registration contract, at an address that no deployment uses
      const other = certainAddress("anotherRegistrationContract");
      await ethers.provider.send("hardhat_setCode", [other, await ethers.provider.getCode(EIP8483_ADDRESS)]);

      await unsetVault.connect(setter).setPQRegistrationRequest(other);
      await unsetVault.connect(gateway).addPQConsolidationRequests([SOURCE], [TARGET]);

      expect((await readPQRegistrationRequests(other)).map(({ address }) => address)).to.deep.equal([
        (await unsetVault.getAddress()).toLowerCase(),
      ]);
      expect(await readPQRegistrationRequests()).to.deep.equal([]);
    });

    it("Reverts if the address is already set", async () => {
      await unsetVault.connect(setter).setPQRegistrationRequest(EIP8483_ADDRESS);

      for (const address of [EIP8483_ADDRESS, certainAddress("anotherRegistrationContract")]) {
        await expect(unsetVault.connect(setter).setPQRegistrationRequest(address)).to.be.revertedWithCustomError(
          unsetVault,
          "PQRegistrationRequestAlreadySet",
        );
      }
      // The zero address does not clear it
      await expect(unsetVault.connect(setter).setPQRegistrationRequest(ZeroAddress)).to.be.revertedWithCustomError(
        unsetVault,
        "ZeroAddress",
      );
      expect(await unsetVault.getPQRegistrationRequest()).to.equal(EIP8483_ADDRESS);
    });
  });

  context("requests to the real contract", () => {
    it("Queues registrations", async () => {
      const registrations = [await getSignedRegistration(0), await getSignedRegistration(1)];
      const thresholds = [32, 8192];

      const tx = await register(registrations, thresholds);

      const added = findEventsWithInterfaces((await tx.wait())!, "PQRegistrationRequestAdded", [vault.interface]);
      expect(added.map(({ args }) => args.request)).to.deep.equal(
        registrations.map((r, i) => registrationPayload(r, thresholds[i])),
      );
      await expect(tx).not.to.emit(vault, "PQConsolidationRequestAdded");
      expect(await readPQRegistrationRequests()).to.deep.equal(
        registrations.map((r, i) => ({
          address: vaultAddress,
          blsPubkey: r.blsPubkey,
          pqData: r.pqData,
          sweepThreshold: thresholds[i],
        })),
      );
    });

    it("Queues consolidations with 32 zero bytes and the target key", async () => {
      const sources = [SOURCE, bytes(48, "33")];

      const tx = await consolidate(sources, [TARGET, TARGET]);

      const added = findEventsWithInterfaces((await tx.wait())!, "PQConsolidationRequestAdded", [vault.interface]);
      expect(added.map(({ args }) => args.request)).to.deep.equal(
        sources.map((source) => consolidationPayload(source, TARGET)),
      );
      await expect(tx).not.to.emit(vault, "PQRegistrationRequestAdded");
      expect(await readPQRegistrationRequests()).to.deep.equal(
        sources.map((blsPubkey) => ({
          address: vaultAddress,
          blsPubkey,
          pqData: concat([ZeroHash, TARGET]),
          sweepThreshold: 0,
        })),
      );
    });

    it("Reverts if the PQ material of a registration starts with the 32 zero bytes of a consolidation", async () => {
      const signed = await getSignedRegistration(0);
      const registration = { ...signed, pqData: concat([ZeroHash, dataSlice(signed.pqData, 32)]) };

      // With a verifier that accepts every proof, only the registration contract can still reject the zero bytes
      await ethers.provider.send("hardhat_setCode", [EIP8483_VERIFIER_ADDRESS, "0x600160005260206000f3"]);

      await expect(register([{ ...signed, blsPubkey: SOURCE }, registration], [32, 32]))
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
      const expectMismatch = (call: Promise<unknown>, first: number, second: number) =>
        expect(call).to.be.revertedWithCustomError(vault, "ArraysLengthMismatch").withArgs(first, second);

      const { addPQRegistrationRequests } = vault.connect(gateway);
      const [keys, pqData, thresholds, signatures] = registrationArgs([dummy(), dummy()], [32, 32]);
      await expectMismatch(addPQRegistrationRequests(keys, pqData.slice(1), thresholds, signatures), 2, 1);
      await expectMismatch(addPQRegistrationRequests(keys, [...pqData, pqData[0]], thresholds, signatures), 2, 3);
      await expectMismatch(addPQRegistrationRequests(keys, pqData, thresholds.slice(1), signatures), 2, 1);
      await expectMismatch(addPQRegistrationRequests(keys, pqData, [...thresholds, 32], signatures), 2, 3);
      await expectMismatch(addPQRegistrationRequests(keys, pqData, thresholds, signatures.slice(1)), 2, 1);
      await expectMismatch(addPQRegistrationRequests(keys, pqData, thresholds, [...signatures, "0x"]), 2, 3);

      await expectMismatch(consolidate([SOURCE, SOURCE], [TARGET]), 2, 1);
      await expectMismatch(consolidate([SOURCE], [TARGET, TARGET]), 1, 2);
    });

    it("Reverts if a BLS public key of a registration is not 48 bytes", async () => {
      const first = await getSignedRegistration(0);

      for (const blsPubkey of [bytes(47), bytes(49)]) {
        await expect(register([first, { ...dummy(), blsPubkey }], [32, 32]))
          .to.be.revertedWithCustomError(vault, "InvalidPublicKeyLength")
          .withArgs(blsPubkey);
      }
    });

    it("Reverts if a sweep threshold is outside 32 to 8192 ETH", async () => {
      const registrations = [await getSignedRegistration(0), await getSignedRegistration(1)];

      for (const sweepThreshold of [31, 8193]) {
        await expect(register(registrations, [32, sweepThreshold]))
          .to.be.revertedWithCustomError(vault, "InvalidSweepThreshold")
          .withArgs(sweepThreshold);
      }
    });

    it("Reverts if the PQ material is not 80 bytes", async () => {
      const first = await getSignedRegistration(0);

      for (const pqData of [bytes(79), bytes(81)]) {
        await expect(register([{ ...dummy(), pqData }], [32]))
          .to.be.revertedWithCustomError(vault, "InvalidPQDataLength")
          .withArgs(pqData);
        await expect(register([first, { ...dummy(), pqData }], [32, 32]))
          .to.be.revertedWithCustomError(vault, "InvalidPQDataLength")
          .withArgs(pqData);
      }
    });

    it("Reverts if the signature is not 2264 bytes", async () => {
      const first = await getSignedRegistration(0);

      for (const signature of [bytes(2263), bytes(2265)]) {
        await expect(register([{ ...dummy(), signature }], [32]))
          .to.be.revertedWithCustomError(vault, "InvalidPQSignatureLength")
          .withArgs(signature);
        await expect(register([first, { ...dummy(), signature }], [32, 32]))
          .to.be.revertedWithCustomError(vault, "InvalidPQSignatureLength")
          .withArgs(signature);
      }
    });

    it("Reverts if a consolidation names its source as the target", async () => {
      const samePrefix = concat([dataSlice(SOURCE, 0, 32), bytes(16, "33")]);
      const other = bytes(48, "44");

      await expect(consolidate([SOURCE, other], [samePrefix, other]))
        .to.be.revertedWithCustomError(vault, "SourceEqualsTarget")
        .withArgs(other);
    });

    it("Reverts if a consolidation key is not 48 bytes", async () => {
      for (const key of [bytes(47), bytes(49)]) {
        await expect(consolidate([SOURCE, key], [TARGET, TARGET]))
          .to.be.revertedWithCustomError(vault, "InvalidPublicKeyLength")
          .withArgs(key);
        await expect(consolidate([SOURCE, SOURCE], [TARGET, key]))
          .to.be.revertedWithCustomError(vault, "InvalidPublicKeyLength")
          .withArgs(key);
      }
    });
  });
});
