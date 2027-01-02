import { expect } from "chai";
import { ZeroAddress } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { setBalance, setStorageAt } from "@nomicfoundation/hardhat-network-helpers";

import {
  EIP7002WithdrawalRequest__Mock,
  EIP7251ConsolidationRequest__Mock,
  ERC20__Harness,
  ERC721__Harness,
  Lido__MockForWithdrawalVault,
  WithdrawalVault__Harness,
} from "typechain-types";

import {
  certainAddress,
  deployEIP7002WithdrawalRequestContract,
  deployEIP7251ConsolidationRequestContract,
  EIP7002_ADDRESS,
  EIP7002_MIN_WITHDRAWAL_REQUEST_FEE,
  EIP7251_ADDRESS,
  EIP7251_MIN_CONSOLIDATION_FEE,
  EIP8483_ADDRESS,
  ensureEIP8483PQRegistrationRequestContractPresent,
  MAX_UINT256,
  proxify,
  readConsolidationRequests,
  readPQRegistrationRequests,
  readWithdrawalRequests,
} from "lib";

import { Snapshot } from "test/suite";

import {
  deployEIP7002WithdrawalRequestContractMock,
  encodeEIP7002Payload,
  findEIP7002MockEvents,
  testEIP7002Mock,
} from "./eip7002Mock";
import {
  deployEIP7251ConsolidationRequestContractMock,
  encodeEIP7251Payload,
  findEIP7251MockEvents,
  testEIP7251Mock,
} from "./eip7251Mock";
import { consolidationPayload } from "./pqRegistrations";
import { generateConsolidationRequestPayload, generateWithdrawalRequestPayload } from "./utils";

const PETRIFIED_VERSION = MAX_UINT256;
const PQ_REQUEST_GATEWAY = certainAddress("pqRequestGateway");
const PQ_REGISTRATION_REQUEST_SETTER = certainAddress("pqRegistrationRequestSetter");

describe("WithdrawalVault.sol", () => {
  let owner: HardhatEthersSigner;
  let user: HardhatEthersSigner;
  let treasury: HardhatEthersSigner;
  let triggerableWithdrawalsGateway: HardhatEthersSigner;
  let consolidationGateway: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let originalState: string;

  let withdrawalsPredeployed: EIP7002WithdrawalRequest__Mock;
  let consolidationPredeployed: EIP7251ConsolidationRequest__Mock;
  let lido: Lido__MockForWithdrawalVault;
  let lidoAddress: string;

  let impl: WithdrawalVault__Harness;
  let vault: WithdrawalVault__Harness;
  let vaultAddress: string;

  before(async () => {
    [owner, user, treasury] = await ethers.getSigners();
    // TODO
    [owner, treasury, triggerableWithdrawalsGateway, consolidationGateway, stranger] = await ethers.getSigners();

    withdrawalsPredeployed = await deployEIP7002WithdrawalRequestContractMock(EIP7002_MIN_WITHDRAWAL_REQUEST_FEE);

    expect(await withdrawalsPredeployed.getAddress()).to.equal(EIP7002_ADDRESS);

    consolidationPredeployed = await deployEIP7251ConsolidationRequestContractMock(EIP7251_MIN_CONSOLIDATION_FEE);

    expect(await consolidationPredeployed.getAddress()).to.equal(EIP7251_ADDRESS);

    lido = await ethers.deployContract("Lido__MockForWithdrawalVault");
    lidoAddress = await lido.getAddress();

    impl = await ethers.deployContract(
      "WithdrawalVault__Harness",
      [
        lidoAddress,
        treasury.address,
        triggerableWithdrawalsGateway.address,
        consolidationGateway.address,
        PQ_REQUEST_GATEWAY,
        PQ_REGISTRATION_REQUEST_SETTER,
        EIP7002_ADDRESS,
        EIP7251_ADDRESS,
      ],
      owner,
    );

    [vault] = await proxify({ impl, admin: owner });

    vaultAddress = await vault.getAddress();
  });

  beforeEach(async () => (originalState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(originalState));

  context("Constructor", () => {
    it("Reverts if the Lido address is zero", async () => {
      await expect(
        ethers.deployContract("WithdrawalVault", [
          ZeroAddress,
          treasury.address,
          triggerableWithdrawalsGateway.address,
          consolidationGateway.address,
          PQ_REQUEST_GATEWAY,
          PQ_REGISTRATION_REQUEST_SETTER,
          EIP7002_ADDRESS,
          EIP7251_ADDRESS,
        ]),
      ).to.be.revertedWithCustomError(vault, "ZeroAddress");
    });

    it("Reverts if the treasury address is zero", async () => {
      await expect(
        ethers.deployContract("WithdrawalVault", [
          lidoAddress,
          ZeroAddress,
          triggerableWithdrawalsGateway.address,
          consolidationGateway.address,
          PQ_REQUEST_GATEWAY,
          PQ_REGISTRATION_REQUEST_SETTER,
          EIP7002_ADDRESS,
          EIP7251_ADDRESS,
        ]),
      ).to.be.revertedWithCustomError(vault, "ZeroAddress");
    });

    it("Reverts if the triggerable withdrawal gateway address is zero", async () => {
      await expect(
        ethers.deployContract("WithdrawalVault", [
          lidoAddress,
          treasury.address,
          ZeroAddress,
          consolidationGateway.address,
          PQ_REQUEST_GATEWAY,
          PQ_REGISTRATION_REQUEST_SETTER,
          EIP7002_ADDRESS,
          EIP7251_ADDRESS,
        ]),
      ).to.be.revertedWithCustomError(vault, "ZeroAddress");
    });

    it("Reverts if the consolidation gateway address is zero", async () => {
      await expect(
        ethers.deployContract("WithdrawalVault", [
          lidoAddress,
          treasury.address,
          triggerableWithdrawalsGateway.address,
          ZeroAddress,
          PQ_REQUEST_GATEWAY,
          PQ_REGISTRATION_REQUEST_SETTER,
          EIP7002_ADDRESS,
          EIP7251_ADDRESS,
        ]),
      ).to.be.revertedWithCustomError(vault, "ZeroAddress");
    });

    it("Reverts if the withdrawal request address is zero", async () => {
      await expect(
        ethers.deployContract("WithdrawalVault", [
          lidoAddress,
          treasury.address,
          triggerableWithdrawalsGateway.address,
          consolidationGateway.address,
          PQ_REQUEST_GATEWAY,
          PQ_REGISTRATION_REQUEST_SETTER,
          ZeroAddress,
          EIP7251_ADDRESS,
        ]),
      ).to.be.revertedWithCustomError(vault, "ZeroAddress");
    });

    it("Reverts if the consolidation request address is zero", async () => {
      await expect(
        ethers.deployContract("WithdrawalVault", [
          lidoAddress,
          treasury.address,
          triggerableWithdrawalsGateway.address,
          consolidationGateway.address,
          PQ_REQUEST_GATEWAY,
          PQ_REGISTRATION_REQUEST_SETTER,
          EIP7002_ADDRESS,
          ZeroAddress,
        ]),
      ).to.be.revertedWithCustomError(vault, "ZeroAddress");
    });

    it("Sets initial properties", async () => {
      expect(await vault.LIDO()).to.equal(lidoAddress, "Lido address");
      expect(await vault.TREASURY()).to.equal(treasury.address, "Treasury address");
      expect(await vault.TRIGGERABLE_WITHDRAWALS_GATEWAY()).to.equal(
        triggerableWithdrawalsGateway.address,
        "Triggerable Withdrawals Gateway address",
      );
      expect(await vault.CONSOLIDATION_GATEWAY()).to.equal(
        consolidationGateway.address,
        "Consolidation Gateway address",
      );
      expect(await vault.PQ_REQUEST_GATEWAY()).to.equal(PQ_REQUEST_GATEWAY, "PQ Request Gateway address");
      expect(await vault.PQ_REGISTRATION_REQUEST_SETTER()).to.equal(
        PQ_REGISTRATION_REQUEST_SETTER,
        "PQ Registration Request setter address",
      );
      expect(await vault.WITHDRAWAL_REQUEST()).to.equal(EIP7002_ADDRESS, "Withdrawal Request address");
      expect(await vault.CONSOLIDATION_REQUEST()).to.equal(EIP7251_ADDRESS, "Consolidation Request address");
    });

    it("Petrifies the implementation", async () => {
      expect(await impl.getContractVersion()).to.equal(PETRIFIED_VERSION);
    });

    it("Returns 0 as the initial contract version", async () => {
      expect(await vault.getContractVersion()).to.equal(0n);
    });
  });

  context("initialize", () => {
    it("Should revert if the contract is already initialized", async () => {
      await vault.initialize();

      await expect(vault.initialize()).to.be.revertedWithCustomError(vault, "UnexpectedContractVersion").withArgs(5, 0);
    });

    it("Initializes the contract", async () => {
      await expect(vault.initialize()).to.emit(vault, "ContractVersionSet").withArgs(5);
    });
  });

  context("finalizeUpgrade_v5()", () => {
    it("Should revert with UnexpectedContractVersion error when called on implementation", async () => {
      await expect(impl.finalizeUpgrade_v5())
        .to.be.revertedWithCustomError(impl, "UnexpectedContractVersion")
        .withArgs(MAX_UINT256, 4);
    });

    it("Should revert with UnexpectedContractVersion error when called on deployed from scratch WithdrawalVaultV5", async () => {
      await vault.initialize();

      await expect(vault.finalizeUpgrade_v5())
        .to.be.revertedWithCustomError(impl, "UnexpectedContractVersion")
        .withArgs(5, 4);
    });

    it("Should revert on v3, before the LIP-46 upgrade", async () => {
      await vault.harness__initializeContractVersionTo(3);

      await expect(vault.finalizeUpgrade_v5())
        .to.be.revertedWithCustomError(vault, "UnexpectedContractVersion")
        .withArgs(3, 4);
    });

    context("Simulate upgrade from v4", () => {
      beforeEach(async () => {
        await vault.harness__initializeContractVersionTo(4);
      });

      it("Should set correct contract version", async () => {
        expect(await vault.getContractVersion()).to.equal(4);
        await vault.finalizeUpgrade_v5();
        expect(await vault.getContractVersion()).to.be.equal(5);
      });

      it("Should revert when called again", async () => {
        await vault.finalizeUpgrade_v5();

        await expect(vault.finalizeUpgrade_v5())
          .to.be.revertedWithCustomError(vault, "UnexpectedContractVersion")
          .withArgs(5, 4);
      });
    });
  });

  context("withdrawWithdrawals", () => {
    beforeEach(async () => await vault.initialize());

    it("Reverts if the caller is not Lido", async () => {
      await expect(vault.connect(user).withdrawWithdrawals(0)).to.be.revertedWithCustomError(vault, "NotLido");
    });

    it("Reverts if amount is 0", async () => {
      await expect(lido.mock_withdrawFromVault(vaultAddress, 0)).to.be.revertedWithCustomError(vault, "ZeroAmount");
    });

    it("Reverts if not enough funds are available", async () => {
      await expect(lido.mock_withdrawFromVault(vaultAddress, 1))
        .to.be.revertedWithCustomError(vault, "NotEnoughEther")
        .withArgs(1, 0);
    });

    it("Withdraws the requested amount", async () => {
      await setBalance(vaultAddress, 10);

      await expect(lido.mock_withdrawFromVault(vaultAddress, 1)).to.emit(lido, "WithdrawalsReceived").withArgs(1);
    });
  });

  context("recoverERC20", () => {
    let token: ERC20__Harness;
    let tokenAddress: string;

    before(async () => {
      token = await ethers.deployContract("ERC20__Harness", ["Test Token", "TT"]);

      tokenAddress = await token.getAddress();
    });

    it("Reverts if the token is not a contract", async () => {
      await expect(vault.recoverERC20(ZeroAddress, 1)).to.be.revertedWith("Address: call to non-contract");
    });

    it("Reverts if the recovered amount is 0", async () => {
      await expect(vault.recoverERC20(ZeroAddress, 0)).to.be.revertedWithCustomError(vault, "ZeroAmount");
    });

    it("Transfers the requested amount", async () => {
      await token.mint(vaultAddress, 10);

      expect(await token.balanceOf(vaultAddress)).to.equal(10);
      expect(await token.balanceOf(treasury.address)).to.equal(0);

      await expect(vault.recoverERC20(tokenAddress, 1))
        .to.emit(vault, "ERC20Recovered")
        .withArgs(owner, tokenAddress, 1);

      expect(await token.balanceOf(vaultAddress)).to.equal(9);
      expect(await token.balanceOf(treasury.address)).to.equal(1);
    });
  });

  context("recoverERC721", () => {
    let token: ERC721__Harness;
    let tokenAddress: string;

    before(async () => {
      token = await ethers.deployContract("ERC721__Harness", ["Test NFT", "tNFT"]);

      tokenAddress = await token.getAddress();
    });

    it("Reverts if the token is not a contract", async () => {
      await expect(vault.recoverERC721(ZeroAddress, 0)).to.be.reverted;
    });

    it("Transfers the requested token id", async () => {
      await token.mint(vaultAddress, 1);

      expect(await token.ownerOf(1)).to.equal(vaultAddress);
      expect(await token.ownerOf(1)).to.not.equal(treasury.address);

      await expect(vault.recoverERC721(tokenAddress, 1))
        .to.emit(vault, "ERC721Recovered")
        .withArgs(owner, tokenAddress, 1);

      expect(await token.ownerOf(1)).to.equal(treasury.address);
    });
  });

  // A request contract takes its caller as the source of a request,
  // and both recover functions call an address that their caller chooses
  context("recovery calls to the request contracts", () => {
    const SOURCE = "0x" + "11".repeat(48);
    const TARGET = "0x" + "22".repeat(48);

    const requestContracts = [
      {
        name: "EIP-7002 withdrawal",
        address: EIP7002_ADDRESS,
        deploy: deployEIP7002WithdrawalRequestContract,
        request: encodeEIP7002Payload(SOURCE, 0n),
        fee: EIP7002_MIN_WITHDRAWAL_REQUEST_FEE,
        readRequests: readWithdrawalRequests,
      },
      {
        name: "EIP-7251 consolidation",
        address: EIP7251_ADDRESS,
        deploy: deployEIP7251ConsolidationRequestContract,
        request: encodeEIP7251Payload(SOURCE, TARGET),
        fee: EIP7251_MIN_CONSOLIDATION_FEE,
        readRequests: readConsolidationRequests,
      },
      {
        name: "EIP-8483 PQ registration",
        address: EIP8483_ADDRESS,
        deploy: ensureEIP8483PQRegistrationRequestContractPresent,
        request: consolidationPayload(SOURCE, TARGET),
        fee: 0n,
        readRequests: readPQRegistrationRequests,
      },
    ];

    for (const { name, address, deploy, request, fee, readRequests } of requestContracts) {
      it(`Cannot add a request to the ${name} request contract`, async () => {
        // The real contract, with an empty queue and the minimal fee
        await deploy();
        for (const slot of [0, 1, 2, 3]) await setStorageAt(address, slot, 0);

        await expect(vault.connect(stranger).recoverERC20(address, 1)).to.be.revertedWith(
          "SafeERC20: low-level call failed",
        );
        await expect(vault.connect(stranger).recoverERC721(address, 1)).to.be.revertedWithoutReason();

        // The contract works: it queues a request of the right length, with the sender as its source
        await stranger.sendTransaction({ to: address, data: request, value: fee });
        const queued = await readRequests();
        expect(queued.map((queuedRequest) => queuedRequest.address)).to.deep.equal([stranger.address.toLowerCase()]);
      });
    }
  });

  context("get triggerable withdrawal request fee", () => {
    it("Should get fee from the EIP 7002 contract", async function () {
      await withdrawalsPredeployed.mock__setFee(333n);
      expect(
        await vault.getWithdrawalRequestFee(),
        "withdrawal request should use fee from the EIP 7002 contract",
      ).to.equal(333n);
    });

    it("Should revert if fee read fails", async function () {
      await withdrawalsPredeployed.mock__setFailOnGetFee(true);
      await expect(vault.getWithdrawalRequestFee()).to.be.revertedWithCustomError(vault, "FeeReadFailed");
    });

    ["0x", "0x01", "0x" + "0".repeat(61) + "1", "0x" + "0".repeat(65) + "1"].forEach((unexpectedFee) => {
      it(`Should revert if unexpected fee value ${unexpectedFee} is returned`, async function () {
        await withdrawalsPredeployed.mock__setFeeRaw(unexpectedFee);

        await expect(vault.getWithdrawalRequestFee()).to.be.revertedWithCustomError(vault, "FeeInvalidData");
      });
    });
  });

  async function getFee(): Promise<bigint> {
    const fee = await vault.getWithdrawalRequestFee();

    return ethers.parseUnits(fee.toString(), "wei");
  }

  async function getWithdrawalCredentialsContractBalance(): Promise<bigint> {
    const contractAddress = await vault.getAddress();
    return await ethers.provider.getBalance(contractAddress);
  }

  async function getWithdrawalsPredeployedContractBalance(): Promise<bigint> {
    const contractAddress = await withdrawalsPredeployed.getAddress();
    return await ethers.provider.getBalance(contractAddress);
  }

  context("add triggerable withdrawal requests", () => {
    beforeEach(async () => {
      await vault.initialize();
    });

    it("Should revert if the caller is not Triggerable Withdrawal Gateway", async () => {
      await expect(vault.connect(stranger).addWithdrawalRequests(["0x1234"], [1n])).to.be.revertedWithCustomError(
        vault,
        "NotTriggerableWithdrawalsGateway",
      );
    });

    it("Should revert if empty arrays are provided", async function () {
      await expect(vault.connect(triggerableWithdrawalsGateway).addWithdrawalRequests([], [], { value: 1n }))
        .to.be.revertedWithCustomError(vault, "ZeroArgument")
        .withArgs("pubkeys");
    });

    it("Should revert if array lengths do not match", async function () {
      const requestCount = 2;
      const { pubkeysHexArray } = generateWithdrawalRequestPayload(requestCount);
      const amounts = [1n];

      const totalWithdrawalFee = (await getFee()) * BigInt(requestCount);

      await expect(
        vault
          .connect(triggerableWithdrawalsGateway)
          .addWithdrawalRequests(pubkeysHexArray, amounts, { value: totalWithdrawalFee }),
      )
        .to.be.revertedWithCustomError(vault, "ArraysLengthMismatch")
        .withArgs(requestCount, amounts.length);

      await expect(
        vault
          .connect(triggerableWithdrawalsGateway)
          .addWithdrawalRequests(pubkeysHexArray, [], { value: totalWithdrawalFee }),
      )
        .to.be.revertedWithCustomError(vault, "ArraysLengthMismatch")
        .withArgs(requestCount, 0);
    });

    it("Should revert if not enough fee is sent", async function () {
      const { pubkeysHexArray, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(1);

      await withdrawalsPredeployed.mock__setFee(3n); // Set fee to 3 gwei

      // 1. Should revert if no fee is sent
      await expect(
        vault.connect(triggerableWithdrawalsGateway).addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts),
      )
        .to.be.revertedWithCustomError(vault, "IncorrectFee")
        .withArgs(3n, 0);

      // 2. Should revert if fee is less than required
      const insufficientFee = 2n;
      await expect(
        vault
          .connect(triggerableWithdrawalsGateway)
          .addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, { value: insufficientFee }),
      )
        .to.be.revertedWithCustomError(vault, "IncorrectFee")
        .withArgs(3n, 2n);
    });

    it("Should revert if pubkey is not 48 bytes", async function () {
      // Invalid pubkey (only 2 bytes)
      const invalidPubkeyHexString = ["0x1234"];

      const fee = await getFee();
      await expect(
        vault
          .connect(triggerableWithdrawalsGateway)
          .addWithdrawalRequests(invalidPubkeyHexString, [1n], { value: fee }),
      )
        .to.be.revertedWithCustomError(vault, "InvalidPublicKeyLength")
        .withArgs(invalidPubkeyHexString[0]);
    });

    it("Should revert if last pubkey not 48 bytes", async function () {
      const validPubkey =
        "0x000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f";
      const invalidPubkey = `0x${"12345".repeat(10)}`; // 50 characters, i.e. 25 bytes
      const pubkeysHexArray = [validPubkey, invalidPubkey];

      const fee = (await getFee()) * 2n; // 2 requests

      await expect(
        vault.connect(triggerableWithdrawalsGateway).addWithdrawalRequests(pubkeysHexArray, [1n, 2n], { value: fee }),
      )
        .to.be.revertedWithCustomError(vault, "InvalidPublicKeyLength")
        .withArgs(invalidPubkey);
    });

    it("Should revert if addition fails at the withdrawal request contract", async function () {
      const { pubkeysHexArray, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(1);
      const fee = await getFee();

      // Set mock to fail on add
      await withdrawalsPredeployed.mock__setFailOnAddRequest(true);

      await expect(
        vault
          .connect(triggerableWithdrawalsGateway)
          .addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, { value: fee }),
      ).to.be.revertedWithCustomError(vault, "RequestAdditionFailed");
    });

    it("Should revert when fee read fails", async function () {
      await withdrawalsPredeployed.mock__setFailOnGetFee(true);

      const { pubkeysHexArray, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(2);
      const fee = 10n;

      await expect(
        vault
          .connect(triggerableWithdrawalsGateway)
          .addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, { value: fee }),
      ).to.be.revertedWithCustomError(vault, "FeeReadFailed");
    });

    it("Should revert when the provided fee exceeds the required amount", async function () {
      const requestCount = 3;
      const { pubkeysHexArray, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(requestCount);

      const fee = 3n;
      await withdrawalsPredeployed.mock__setFee(fee);
      const withdrawalFee = 9n + 1n; // 3 request * 3 gwei (fee) + 1 gwei (extra fee)= 10 gwei

      await expect(
        vault
          .connect(triggerableWithdrawalsGateway)
          .addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, { value: withdrawalFee }),
      )
        .to.be.revertedWithCustomError(vault, "IncorrectFee")
        .withArgs(9n, 10n);
    });

    ["0x", "0x01", "0x" + "0".repeat(61) + "1", "0x" + "0".repeat(65) + "1"].forEach((unexpectedFee) => {
      it(`Should revert if unexpected fee value ${unexpectedFee} is returned`, async function () {
        await withdrawalsPredeployed.mock__setFeeRaw(unexpectedFee);

        const { pubkeysHexArray, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(2);
        const fee = 10n;

        await expect(
          vault
            .connect(triggerableWithdrawalsGateway)
            .addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, { value: fee }),
        ).to.be.revertedWithCustomError(vault, "FeeInvalidData");
      });
    });

    it("Should accept withdrawal requests when the provided fee matches the exact required amount", async function () {
      const requestCount = 3;
      const { pubkeysHexArray, pubkeys, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(requestCount);

      const fee = 3n;
      await withdrawalsPredeployed.mock__setFee(3n);
      const expectedTotalWithdrawalFee = 9n;

      await testEIP7002Mock(
        () =>
          vault.connect(triggerableWithdrawalsGateway).addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, {
            value: expectedTotalWithdrawalFee,
          }),
        pubkeys,
        mixedWithdrawalAmounts,
        fee,
      );

      // Check extremely high fee
      const highFee = ethers.parseEther("10");
      await withdrawalsPredeployed.mock__setFee(highFee);
      const expectedLargeTotalWithdrawalFee = ethers.parseEther("30");

      await testEIP7002Mock(
        () =>
          vault.connect(triggerableWithdrawalsGateway).addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, {
            value: expectedLargeTotalWithdrawalFee,
          }),
        pubkeys,
        mixedWithdrawalAmounts,
        highFee,
      );
    });

    it("Should emit withdrawal event", async function () {
      const requestCount = 3;
      const { pubkeysHexArray, pubkeys, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(requestCount);

      const fee = 3n;
      await withdrawalsPredeployed.mock__setFee(fee);
      const expectedTotalWithdrawalFee = 9n; // 3 requests * 3 gwei (fee) = 9 gwei

      await expect(
        vault.connect(triggerableWithdrawalsGateway).addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, {
          value: expectedTotalWithdrawalFee,
        }),
      )
        .to.emit(vault, "WithdrawalRequestAdded")
        .withArgs(encodeEIP7002Payload(pubkeys[0], mixedWithdrawalAmounts[0]))
        .and.to.emit(vault, "WithdrawalRequestAdded")
        .withArgs(encodeEIP7002Payload(pubkeys[1], mixedWithdrawalAmounts[1]))
        .and.to.emit(vault, "WithdrawalRequestAdded")
        .withArgs(encodeEIP7002Payload(pubkeys[2], mixedWithdrawalAmounts[2]));
    });

    it("Should not affect contract balance", async function () {
      const requestCount = 3;
      const { pubkeysHexArray, pubkeys, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(requestCount);

      const fee = 3n;
      await withdrawalsPredeployed.mock__setFee(fee);
      const expectedTotalWithdrawalFee = 9n; // 3 requests * 3 gwei (fee) = 9 gwei

      const initialBalance = await getWithdrawalCredentialsContractBalance();

      await testEIP7002Mock(
        () =>
          vault.connect(triggerableWithdrawalsGateway).addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, {
            value: expectedTotalWithdrawalFee,
          }),
        pubkeys,
        mixedWithdrawalAmounts,
        fee,
      );
      expect(await getWithdrawalCredentialsContractBalance()).to.equal(initialBalance);
    });

    it("Should transfer the total calculated fee to the EIP-7002 withdrawal contract", async function () {
      const requestCount = 3;
      const { pubkeysHexArray, pubkeys, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(requestCount);

      const fee = 3n;
      await withdrawalsPredeployed.mock__setFee(3n);
      const expectedTotalWithdrawalFee = 9n;

      const initialBalance = await getWithdrawalsPredeployedContractBalance();
      await testEIP7002Mock(
        () =>
          vault.connect(triggerableWithdrawalsGateway).addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, {
            value: expectedTotalWithdrawalFee,
          }),
        pubkeys,
        mixedWithdrawalAmounts,
        fee,
      );

      expect(await getWithdrawalsPredeployedContractBalance()).to.equal(initialBalance + expectedTotalWithdrawalFee);
    });

    it("Should ensure withdrawal requests are encoded as expected with a 48-byte pubkey and 8-byte amount", async function () {
      const requestCount = 16;
      const { pubkeysHexArray, pubkeys, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(requestCount);

      const tx = await vault
        .connect(triggerableWithdrawalsGateway)
        .addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, { value: 16n });

      const receipt = await tx.wait();

      const events = findEIP7002MockEvents(receipt!);
      expect(events.length).to.equal(requestCount);

      for (let i = 0; i < requestCount; i++) {
        const encodedRequest = events[i].args[0];
        // 0x (2 characters) + 48-byte pubkey (96 characters) + 8-byte amount (16 characters) = 114 characters
        expect(encodedRequest.length).to.equal(114);

        expect(encodedRequest.slice(0, 2)).to.equal("0x");
        expect(encodedRequest.slice(2, 98)).to.equal(pubkeys[i]);
        expect(encodedRequest.slice(98, 114)).to.equal(mixedWithdrawalAmounts[i].toString(16).padStart(16, "0"));
      }
    });

    const testCasesForWithdrawalRequests = [
      { requestCount: 1 },
      { requestCount: 3 },
      { requestCount: 7 },
      { requestCount: 10 },
      { requestCount: 100 },
    ];

    testCasesForWithdrawalRequests.forEach(({ requestCount }) => {
      it(`Should successfully add ${requestCount} requests`, async () => {
        const { pubkeysHexArray, pubkeys, mixedWithdrawalAmounts } = generateWithdrawalRequestPayload(requestCount);
        const expectedFee = await getFee();
        const expectedTotalWithdrawalFee = expectedFee * BigInt(requestCount);

        const initialBalance = await getWithdrawalCredentialsContractBalance();
        const vebInitialBalance = await ethers.provider.getBalance(triggerableWithdrawalsGateway.address);

        const { receipt: receiptPartialWithdrawal } = await testEIP7002Mock(
          () =>
            vault
              .connect(triggerableWithdrawalsGateway)
              .addWithdrawalRequests(pubkeysHexArray, mixedWithdrawalAmounts, {
                value: expectedTotalWithdrawalFee,
              }),
          pubkeys,
          mixedWithdrawalAmounts,
          expectedFee,
        );

        expect(await getWithdrawalCredentialsContractBalance()).to.equal(initialBalance);
        expect(await ethers.provider.getBalance(triggerableWithdrawalsGateway.address)).to.equal(
          vebInitialBalance -
            expectedTotalWithdrawalFee -
            receiptPartialWithdrawal.gasUsed * receiptPartialWithdrawal.gasPrice,
        );
      });
    });
  });

  context("get consolidation request fee", () => {
    it("Should get fee from the EIP-7251 contract", async function () {
      await consolidationPredeployed.mock__setFee(333n);
      expect(
        await vault.getConsolidationRequestFee(),
        "consolidation request should use fee from the EIP-7251 contract",
      ).to.equal(333n);
    });

    it("Should revert if fee read fails", async function () {
      await consolidationPredeployed.mock__setFailOnGetFee(true);
      await expect(vault.getConsolidationRequestFee()).to.be.revertedWithCustomError(vault, "FeeReadFailed");
    });

    ["0x", "0x01", "0x" + "0".repeat(61) + "1", "0x" + "0".repeat(65) + "1"].forEach((unexpectedFee) => {
      it(`Should revert if unexpected fee value ${unexpectedFee} is returned`, async function () {
        await consolidationPredeployed.mock__setFeeRaw(unexpectedFee);
        await expect(vault.getConsolidationRequestFee()).to.be.revertedWithCustomError(vault, "FeeInvalidData");
      });
    });
  });

  async function getConsolidationFee(): Promise<bigint> {
    const fee = await vault.getConsolidationRequestFee();

    return ethers.parseUnits(fee.toString(), "wei");
  }

  async function getConsolidationPredeployedContractBalance(): Promise<bigint> {
    const contractAddress = await consolidationPredeployed.getAddress();
    return await ethers.provider.getBalance(contractAddress);
  }

  context("add consolidation requests", () => {
    beforeEach(async () => {
      await vault.initialize();
    });

    it("Should revert if the caller is not Consolidation Gateway", async () => {
      await expect(
        vault.connect(stranger).addConsolidationRequests(["0x1234"], ["0x5678"]),
      ).to.be.revertedWithCustomError(vault, "NotConsolidationGateway");
    });

    it("Should revert if empty arrays are provided", async function () {
      await expect(vault.connect(consolidationGateway).addConsolidationRequests([], [], { value: 1n }))
        .to.be.revertedWithCustomError(vault, "ZeroArgument")
        .withArgs("sourcePubkeys");
    });

    it("Should revert if array lengths do not match", async function () {
      const requestCount = 2;
      const { sourcePubkeysHexArray } = generateConsolidationRequestPayload(requestCount);
      const { targetPubkeysHexArray } = generateConsolidationRequestPayload(1); // Only one target pubkey

      const totalConsolidationFee = (await getConsolidationFee()) * BigInt(requestCount);

      await expect(
        vault
          .connect(consolidationGateway)
          .addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, { value: totalConsolidationFee }),
      )
        .to.be.revertedWithCustomError(vault, "ArraysLengthMismatch")
        .withArgs(requestCount, targetPubkeysHexArray.length);

      await expect(
        vault
          .connect(consolidationGateway)
          .addConsolidationRequests(sourcePubkeysHexArray, [], { value: totalConsolidationFee }),
      )
        .to.be.revertedWithCustomError(vault, "ArraysLengthMismatch")
        .withArgs(requestCount, 0);
    });

    it("Should revert if not enough fee is sent", async function () {
      const { sourcePubkeysHexArray, targetPubkeysHexArray } = generateConsolidationRequestPayload(1);

      await consolidationPredeployed.mock__setFee(3n); // Set fee to 3 gwei

      // 1. Should revert if no fee is sent
      await expect(
        vault.connect(consolidationGateway).addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray),
      )
        .to.be.revertedWithCustomError(vault, "IncorrectFee")
        .withArgs(3n, 0);

      // 2. Should revert if fee is less than required
      const insufficientFee = 2n;
      await expect(
        vault
          .connect(consolidationGateway)
          .addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, { value: insufficientFee }),
      )
        .to.be.revertedWithCustomError(vault, "IncorrectFee")
        .withArgs(3n, 2n);
    });

    it("Should revert if source pubkey is not 48 bytes", async function () {
      // Invalid source pubkey (only 2 bytes)
      const invalidSourcePubkey = "0x1234";
      const validTargetPubkey = "0x" + "5".repeat(96); // 48 bytes

      const fee = await getConsolidationFee();
      await expect(
        vault
          .connect(consolidationGateway)
          .addConsolidationRequests([invalidSourcePubkey], [validTargetPubkey], { value: fee }),
      )
        .to.be.revertedWithCustomError(vault, "InvalidPublicKeyLength")
        .withArgs(invalidSourcePubkey);
    });

    it("Should revert if target pubkey is not 48 bytes", async function () {
      const validSourcePubkey = "0x" + "1".repeat(96); // 48 bytes
      // Invalid target pubkey (only 2 bytes)
      const invalidTargetPubkey = "0x5678";

      const fee = await getConsolidationFee();
      await expect(
        vault
          .connect(consolidationGateway)
          .addConsolidationRequests([validSourcePubkey], [invalidTargetPubkey], { value: fee }),
      )
        .to.be.revertedWithCustomError(vault, "InvalidPublicKeyLength")
        .withArgs(invalidTargetPubkey);
    });

    it("Should revert if addition fails at the consolidation request contract", async function () {
      const { sourcePubkeysHexArray, targetPubkeysHexArray } = generateConsolidationRequestPayload(1);
      const fee = await getConsolidationFee();

      // Set mock to fail on add
      await consolidationPredeployed.mock__setFailOnAddRequest(true);

      await expect(
        vault
          .connect(consolidationGateway)
          .addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, { value: fee }),
      ).to.be.revertedWithCustomError(vault, "RequestAdditionFailed");
    });

    it("Should revert when fee read fails", async function () {
      await consolidationPredeployed.mock__setFailOnGetFee(true);

      const { sourcePubkeysHexArray, targetPubkeysHexArray } = generateConsolidationRequestPayload(2);
      const fee = 10n;

      await expect(
        vault
          .connect(consolidationGateway)
          .addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, { value: fee }),
      ).to.be.revertedWithCustomError(vault, "FeeReadFailed");
    });

    it("Should revert when the provided fee exceeds the required amount", async function () {
      const requestCount = 3;
      const { sourcePubkeysHexArray, targetPubkeysHexArray } = generateConsolidationRequestPayload(requestCount);

      const fee = 3n;
      await consolidationPredeployed.mock__setFee(fee);
      const consolidationFee = 9n + 1n; // 3 request * 3 gwei (fee) + 1 gwei (extra fee)= 10 gwei

      await expect(
        vault
          .connect(consolidationGateway)
          .addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, { value: consolidationFee }),
      )
        .to.be.revertedWithCustomError(vault, "IncorrectFee")
        .withArgs(9n, 10n);
    });

    ["0x", "0x01", "0x" + "0".repeat(61) + "1", "0x" + "0".repeat(65) + "1"].forEach((unexpectedFee) => {
      it(`Should revert if unexpected fee value ${unexpectedFee} is returned`, async function () {
        await consolidationPredeployed.mock__setFeeRaw(unexpectedFee);

        const { sourcePubkeysHexArray, targetPubkeysHexArray } = generateConsolidationRequestPayload(1);
        const fee = 10n;

        await expect(
          vault
            .connect(consolidationGateway)
            .addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, { value: fee }),
        ).to.be.revertedWithCustomError(vault, "FeeInvalidData");
      });
    });

    it("Should accept consolidation requests when the provided fee matches the exact required amount", async function () {
      const requestCount = 3;
      const { sourcePubkeysHexArray, sourcePubkeys, targetPubkeysHexArray, targetPubkeys } =
        generateConsolidationRequestPayload(requestCount);

      const fee = 3n;
      await consolidationPredeployed.mock__setFee(3n);
      const expectedTotalConsolidationFee = 9n;

      await testEIP7251Mock(
        () =>
          vault.connect(consolidationGateway).addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, {
            value: expectedTotalConsolidationFee,
          }),
        sourcePubkeys,
        targetPubkeys,
        fee,
      );

      // Check extremely high fee
      const highFee = ethers.parseEther("10");
      await consolidationPredeployed.mock__setFee(highFee);
      const expectedLargeTotalConsolidationFee = ethers.parseEther("30");

      await testEIP7251Mock(
        () =>
          vault.connect(consolidationGateway).addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, {
            value: expectedLargeTotalConsolidationFee,
          }),
        sourcePubkeys,
        targetPubkeys,
        highFee,
      );
    });

    it("Should emit consolidation event", async function () {
      const requestCount = 3;
      const { sourcePubkeysHexArray, sourcePubkeys, targetPubkeysHexArray, targetPubkeys } =
        generateConsolidationRequestPayload(requestCount);

      const fee = 3n;
      await consolidationPredeployed.mock__setFee(fee);
      const expectedTotalConsolidationFee = 9n; // 3 requests * 3 gwei (fee) = 9 gwei

      await expect(
        vault.connect(consolidationGateway).addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, {
          value: expectedTotalConsolidationFee,
        }),
      )
        .to.emit(vault, "ConsolidationRequestAdded")
        .withArgs(encodeEIP7251Payload(sourcePubkeys[0], targetPubkeys[0]))
        .and.to.emit(vault, "ConsolidationRequestAdded")
        .withArgs(encodeEIP7251Payload(sourcePubkeys[1], targetPubkeys[1]))
        .and.to.emit(vault, "ConsolidationRequestAdded")
        .withArgs(encodeEIP7251Payload(sourcePubkeys[2], targetPubkeys[2]));
    });

    it("Should not affect contract balance", async function () {
      const requestCount = 3;
      const { sourcePubkeysHexArray, sourcePubkeys, targetPubkeysHexArray, targetPubkeys } =
        generateConsolidationRequestPayload(requestCount);

      const fee = 3n;
      await consolidationPredeployed.mock__setFee(fee);
      const expectedTotalConsolidationFee = 9n; // 3 requests * 3 gwei (fee) = 9 gwei

      const initialBalance = await getWithdrawalCredentialsContractBalance();

      await testEIP7251Mock(
        () =>
          vault.connect(consolidationGateway).addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, {
            value: expectedTotalConsolidationFee,
          }),
        sourcePubkeys,
        targetPubkeys,
        fee,
      );
      expect(await getWithdrawalCredentialsContractBalance()).to.equal(initialBalance);
    });

    it("Should transfer the total calculated fee to the EIP-7251 consolidation contract", async function () {
      const requestCount = 3;
      const { sourcePubkeysHexArray, sourcePubkeys, targetPubkeysHexArray, targetPubkeys } =
        generateConsolidationRequestPayload(requestCount);

      const fee = 3n;
      await consolidationPredeployed.mock__setFee(3n);
      const expectedTotalConsolidationFee = 9n;

      const initialBalance = await getConsolidationPredeployedContractBalance();
      await testEIP7251Mock(
        () =>
          vault.connect(consolidationGateway).addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, {
            value: expectedTotalConsolidationFee,
          }),
        sourcePubkeys,
        targetPubkeys,
        fee,
      );

      expect(await getConsolidationPredeployedContractBalance()).to.equal(
        initialBalance + expectedTotalConsolidationFee,
      );
    });

    it("Should ensure consolidation requests are encoded as expected with a 96-byte pubkeys ", async function () {
      const requestCount = 16;
      const { sourcePubkeysHexArray, sourcePubkeys, targetPubkeysHexArray, targetPubkeys } =
        generateConsolidationRequestPayload(requestCount);

      const tx = await vault
        .connect(consolidationGateway)
        .addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, { value: 16n });

      const receipt = await tx.wait();

      const events = findEIP7251MockEvents(receipt!);
      expect(events.length).to.equal(requestCount);

      for (let i = 0; i < requestCount; i++) {
        const encodedRequest = events[i].args[0];
        // 0x (2 characters) + 48-byte pubkey (96 characters) + 48-byte pubkey (96 characters) = 194 characters
        expect(encodedRequest.length).to.equal(194);

        expect(encodedRequest.slice(0, 2)).to.equal("0x");
        expect(encodedRequest.slice(2, 98)).to.equal(sourcePubkeys[i]);
        expect(encodedRequest.slice(98, 194)).to.equal(targetPubkeys[i]);
      }
    });

    const testCasesForConsolidationRequests = [
      { requestCount: 1 },
      { requestCount: 3 },
      { requestCount: 7 },
      { requestCount: 10 },
      { requestCount: 100 },
    ];

    testCasesForConsolidationRequests.forEach(({ requestCount }) => {
      it(`Should process ${requestCount} consolidation request(s) successfully`, async function () {
        const { sourcePubkeysHexArray, sourcePubkeys, targetPubkeysHexArray, targetPubkeys } =
          generateConsolidationRequestPayload(requestCount);

        const fee = 1n;
        const expectedTotalConsolidationFee = BigInt(requestCount) * fee;

        await testEIP7251Mock(
          () =>
            vault.connect(consolidationGateway).addConsolidationRequests(sourcePubkeysHexArray, targetPubkeysHexArray, {
              value: expectedTotalConsolidationFee,
            }),
          sourcePubkeys,
          targetPubkeys,
          fee,
        );
      });
    });
  });
});
