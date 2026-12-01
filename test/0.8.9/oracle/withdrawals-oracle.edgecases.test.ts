import { expect } from "chai";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  OracleReportSanityChecker__MockForWithdrawalsOracleWeights,
  StakingModule__MockBadKeys,
  StakingRouter__MockForWithdrawalsOracle,
  WithdrawalsOracle__Harness,
} from "typechain-types";

import {
  deployWithdrawalsOracle,
  encodeWithdrawalRequests,
  initWithdrawalsOracle,
  updateLidoLocatorImplementation,
} from "test/deploy";

const PUBKEY_AA = "0x" + "aa".repeat(48);

const fwr = (moduleId: number) => encodeWithdrawalRequests([{ moduleId, nodeOpId: 1, keyIndex: 1, amount: 0n }]);

describe("WithdrawalsOracle.sol:edge coverage", () => {
  let oracle: WithdrawalsOracle__Harness;
  let stakingRouter: StakingRouter__MockForWithdrawalsOracle;
  let admin: HardhatEthersSigner;
  let locatorAddr: string;

  beforeEach(async () => {
    [admin] = await ethers.getSigners();
    const deployed = await deployWithdrawalsOracle(admin.address);
    oracle = deployed.oracle;
    stakingRouter = deployed.stakingRouter;
    locatorAddr = deployed.locatorAddr;

    await initWithdrawalsOracle({
      admin: admin.address,
      oracle,
      consensus: deployed.consensus,
      resumeAfterDeploy: true,
      lastProcessingRefSlot: 0,
    });
  });

  it("reverts on unexpected WC type", async () => {
    await stakingRouter.setStakingModuleWithdrawalCredentialsType(30, 0x03); // unsupported

    await expect(oracle.processWithdrawalRequests(fwr(30))).to.be.revertedWithCustomError(oracle, "UnexpectedWCType");
  });

  context("max effective balance weights", () => {
    const useSanityCheckerWeights = async (weightType1: bigint, weightType2: bigint) => {
      const mockSanity = (await ethers.deployContract("OracleReportSanityChecker__MockForWithdrawalsOracleWeights", [
        weightType1,
        weightType2,
      ])) as OracleReportSanityChecker__MockForWithdrawalsOracleWeights;

      await updateLidoLocatorImplementation(locatorAddr, {
        oracleReportSanityChecker: await mockSanity.getAddress(),
      });
    };

    it("InvalidMaxEBWeight when sanity checker returns zero", async () => {
      await useSanityCheckerWeights(0n, 32n);

      await expect(oracle.processWithdrawalRequests(fwr(1))).to.be.revertedWithCustomError(
        oracle,
        "InvalidMaxEBWeight",
      );
    });

    it("InvalidMaxEBWeight when weight exceeds uint16", async () => {
      await useSanityCheckerWeights(32n, 2n ** 16n);

      await expect(oracle.processWithdrawalRequests(fwr(1))).to.be.revertedWithCustomError(
        oracle,
        "InvalidMaxEBWeight",
      );
    });
  });

  context("pubkey retrieved from the module", () => {
    const BAD_MODULE_ID = 40;
    let badModule: StakingModule__MockBadKeys;

    beforeEach(async () => {
      badModule = (await ethers.deployContract("StakingModule__MockBadKeys")) as StakingModule__MockBadKeys;
      await stakingRouter.setStakingModuleWithdrawalCredentialsType(BAD_MODULE_ID, 0x01);
      await stakingRouter.setStakingModuleAddress(BAD_MODULE_ID, await badModule.getAddress());
    });

    it("reverts if the module returns empty data", async () => {
      await badModule.setReturned("0x");

      await expect(oracle.processWithdrawalRequests(fwr(BAD_MODULE_ID))).to.be.revertedWithCustomError(
        oracle,
        "InvalidRetrievedKeyLength",
      );
    });

    it("reverts if the module returns a too short key", async () => {
      await badModule.setReturned("0x" + "aa".repeat(47));

      await expect(oracle.processWithdrawalRequests(fwr(BAD_MODULE_ID))).to.be.revertedWithCustomError(
        oracle,
        "InvalidRetrievedKeyLength",
      );
    });

    it("reverts if the module returns more than one key", async () => {
      await badModule.setReturned("0x" + "aa".repeat(96));

      await expect(oracle.processWithdrawalRequests(fwr(BAD_MODULE_ID))).to.be.revertedWithCustomError(
        oracle,
        "InvalidRetrievedKeyLength",
      );
    });

    it("accepts a single key returned by the new module interface", async () => {
      // StakingModule__MockBadKeys returns plain `bytes`, as CSM and CMv2 do
      await badModule.setReturned(PUBKEY_AA);

      const [intents] = await oracle.processWithdrawalRequests.staticCall(fwr(BAD_MODULE_ID));
      expect(intents.length).to.equal(1);
      expect(intents[0].pubkey).to.equal(PUBKEY_AA);
    });

    context("legacy return data", () => {
      // `(bytes pubkeys, bytes signatures, bool[] used)`, as NOR and SDVT return it
      const legacyData = (used: boolean[]) =>
        ethers.AbiCoder.defaultAbiCoder().encode(["bytes", "bytes", "bool[]"], [PUBKEY_AA, "0x", used]);
      // Replaces the ABI word at `index`
      const setWord = (data: string, index: number, value: bigint) =>
        data.slice(0, 2 + index * 64) + ethers.toBeHex(value, 32).slice(2) + data.slice(2 + (index + 1) * 64);

      beforeEach(async () => await badModule.setRaw(true));

      it("accepts a key with the used flag set", async () => {
        await badModule.setReturned(legacyData([true]));

        const [intents] = await oracle.processWithdrawalRequests.staticCall(fwr(BAD_MODULE_ID));
        expect(intents[0].pubkey).to.equal(PUBKEY_AA);
      });

      it("rejects a key without the used flag", async () => {
        await badModule.setReturned(legacyData([false]));

        await expect(oracle.processWithdrawalRequests(fwr(BAD_MODULE_ID)))
          .to.be.revertedWithCustomError(oracle, "KeyNotDeposited")
          .withArgs(0);
      });

      it("rejects data with more than one used flag", async () => {
        await badModule.setReturned(legacyData([true, true]));

        await expect(oracle.processWithdrawalRequests(fwr(BAD_MODULE_ID)))
          .to.be.revertedWithCustomError(oracle, "KeyNotDeposited")
          .withArgs(0);
      });

      it("rejects a used flag other than 1", async () => {
        const data = legacyData([true]);
        await badModule.setReturned(setWord(data, (data.length - 2) / 64 - 1, 2n)); // used[0] is the last word

        await expect(oracle.processWithdrawalRequests(fwr(BAD_MODULE_ID)))
          .to.be.revertedWithCustomError(oracle, "KeyNotDeposited")
          .withArgs(0);
      });

      it("rejects a used offset outside the data", async () => {
        await badModule.setReturned(setWord(legacyData([true]), 2, 0x1000n)); // the third head word

        await expect(oracle.processWithdrawalRequests(fwr(BAD_MODULE_ID)))
          .to.be.revertedWithCustomError(oracle, "KeyNotDeposited")
          .withArgs(0);
      });
    });
  });
});
