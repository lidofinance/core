import { expect } from "chai";
import { ContractTransactionResponse, hexlify } from "ethers";
import { ethers } from "hardhat";

import {
  SSZMerkleTree,
  StakingRouter_Mock,
  ValidatorExitDelayVerifier,
  ValidatorsExitBusOracle_Mock,
} from "typechain-types";
import { LidoLocator } from "typechain-types";
import { ValidatorExitDelayVerifier__Harness } from "typechain-types/test/0.8.25/contracts/ValidatorExitDelayVerifier__Harness";

import { generateBeaconHeader, generateValidator, updateBeaconBlockRoot } from "lib";

import {
  giBlockRootInSummary,
  giHistoricalBlockRoot,
  giHistoricalSummaries,
  giHistoricalSummariesPreGloas,
  giValidator,
  giValidatorPreGloas,
  giValidators,
  giValidatorsPreGloas,
} from "test/common/lib/clGIndices";
import { deployLidoLocator } from "test/deploy";
import { Snapshot } from "test/suite";

import {
  encodeExitRequestsDataListWithFormat,
  ExitRequest,
  findStakingRouterMockEvents,
  GeneratedValidatorProof,
  generateHistoricalValidatorStateProof,
  generateValidatorStateProof,
  toHistoricalHeaderWitness,
  toProvableBeaconBlockHeader,
  toValidatorWitness,
} from "./validatorExitDelayVerifierHelpers";
import { ACTIVE_VALIDATOR_PROOF } from "./validatorState";

const EMPTY_REPORT = { data: "0x", dataFormat: 1n };
const MAX_UINT64 = (1n << 64n) - 1n;

describe("ValidatorExitDelayVerifier.sol", () => {
  let originalState: string;

  beforeEach(async () => {
    originalState = await Snapshot.take();
  });

  afterEach(async () => {
    await Snapshot.restore(originalState);
  });

  // Mainnet values
  // Keep the fixed-depth validator fixture on the pre-Gloas path.
  const FIRST_SUPPORTED_SLOT = 11649024;
  const GLOAS_SLOT = MAX_UINT64;
  // Capella hardfork slot
  // https://github.com/ethereum/consensus-specs/blob/365320e778965631cbef11fd93328e82a746b1f6/specs/capella/fork.md#configuration
  const CAPELLA_SLOT = 194048 * 32;
  const SLOTS_PER_EPOCH = 32;
  const SECONDS_PER_SLOT = 12;
  const GENESIS_TIME = 1606824000;
  const SHARD_COMMITTEE_PERIOD_IN_SECONDS = 8192;
  const LIDO_LOCATOR = "0x0000000000000000000000000000000000000001";
  const SLOTS_PER_HISTORICAL_ROOT = 8192;

  describe("ValidatorExitDelayVerifier Constructor", () => {
    // Derived rather than restated, so a wrong constant cannot be "fixed" by pasting it here too.
    const GI_VALIDATORS_PRE_GLOAS = giValidatorsPreGloas();
    const GI_VALIDATORS = giValidators();
    const GI_HISTORICAL_SUMMARIES_PRE_GLOAS = giHistoricalSummariesPreGloas();
    const GI_HISTORICAL_SUMMARIES = giHistoricalSummaries();
    const GI_BLOCK_ROOT_IN_SUMMARY = giBlockRootInSummary();

    let validatorExitDelayVerifier: ValidatorExitDelayVerifier;

    before(async () => {
      validatorExitDelayVerifier = await ethers.deployContract("ValidatorExitDelayVerifier", [
        LIDO_LOCATOR,
        FIRST_SUPPORTED_SLOT,
        GLOAS_SLOT,
        CAPELLA_SLOT,
        SLOTS_PER_HISTORICAL_ROOT,
        SLOTS_PER_EPOCH,
        SECONDS_PER_SLOT,
        GENESIS_TIME,
        SHARD_COMMITTEE_PERIOD_IN_SECONDS,
      ]);
    });

    it("sets all parameters correctly", async () => {
      expect(await validatorExitDelayVerifier.LOCATOR()).to.equal(LIDO_LOCATOR);
      expect(await validatorExitDelayVerifier.GI_VALIDATORS_PRE_GLOAS()).to.equal(GI_VALIDATORS_PRE_GLOAS);
      expect(await validatorExitDelayVerifier.GI_VALIDATORS()).to.equal(GI_VALIDATORS);
      expect(await validatorExitDelayVerifier.GI_HISTORICAL_SUMMARIES_PRE_GLOAS()).to.equal(
        GI_HISTORICAL_SUMMARIES_PRE_GLOAS,
      );
      expect(await validatorExitDelayVerifier.GI_HISTORICAL_SUMMARIES()).to.equal(GI_HISTORICAL_SUMMARIES);
      expect(await validatorExitDelayVerifier.GI_BLOCK_ROOT_IN_SUMMARY()).to.equal(GI_BLOCK_ROOT_IN_SUMMARY);
      expect(await validatorExitDelayVerifier.FIRST_SUPPORTED_SLOT()).to.equal(FIRST_SUPPORTED_SLOT);
      expect(await validatorExitDelayVerifier.GLOAS_SLOT()).to.equal(GLOAS_SLOT);
      expect(await validatorExitDelayVerifier.SLOTS_PER_EPOCH()).to.equal(SLOTS_PER_EPOCH);
      expect(await validatorExitDelayVerifier.SECONDS_PER_SLOT()).to.equal(SECONDS_PER_SLOT);
      expect(await validatorExitDelayVerifier.GENESIS_TIME()).to.equal(GENESIS_TIME);
      expect(await validatorExitDelayVerifier.SHARD_COMMITTEE_PERIOD_IN_SECONDS()).to.equal(
        SHARD_COMMITTEE_PERIOD_IN_SECONDS,
      );
      expect(await validatorExitDelayVerifier.CAPELLA_SLOT()).to.equal(CAPELLA_SLOT);
      expect(await validatorExitDelayVerifier.SLOTS_PER_HISTORICAL_ROOT()).to.equal(SLOTS_PER_HISTORICAL_ROOT);
    });

    it("derives the block roots vector depth from slotsPerHistoricalRoot", async () => {
      const slotsPerHistoricalRoot = 16;
      const verifier: ValidatorExitDelayVerifier__Harness = await ethers.deployContract(
        "ValidatorExitDelayVerifier__Harness",
        [
          LIDO_LOCATOR,
          FIRST_SUPPORTED_SLOT,
          GLOAS_SLOT,
          CAPELLA_SLOT,
          slotsPerHistoricalRoot,
          SLOTS_PER_EPOCH,
          SECONDS_PER_SLOT,
          GENESIS_TIME,
          SHARD_COMMITTEE_PERIOD_IN_SECONDS,
        ],
      );

      // historicalSummaries[3].blockRoots[5]
      const targetSlot = CAPELLA_SLOT + slotsPerHistoricalRoot * 3 + 5;
      const recentSlot = targetSlot + slotsPerHistoricalRoot;

      const gI = await verifier.getHistoricalBlockRootGI.staticCall(recentSlot, targetSlot);
      expect(gI).to.equal(0x16c0000065n);
      expect(gI).to.equal(
        giHistoricalBlockRoot(giHistoricalSummariesPreGloas(), 3n, 5n, BigInt(slotsPerHistoricalRoot)),
      );
    });

    it("reverts with 'InvalidGloasSlot' if firstSupportedSlot > gloasSlot", async () => {
      await expect(
        ethers.deployContract("ValidatorExitDelayVerifier", [
          LIDO_LOCATOR,
          200_000, // firstSupportedSlot
          100_000, // gloasSlot < firstSupportedSlot
          CAPELLA_SLOT,
          SLOTS_PER_HISTORICAL_ROOT,
          SLOTS_PER_EPOCH,
          SECONDS_PER_SLOT,
          GENESIS_TIME,
          SHARD_COMMITTEE_PERIOD_IN_SECONDS,
        ]),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "InvalidGloasSlot");
    });

    it("reverts with 'ZeroLidoLocatorAddress' if lidoLocator is zero address", async () => {
      await expect(
        ethers.deployContract("ValidatorExitDelayVerifier", [
          ethers.ZeroAddress, // Zero address for locator
          FIRST_SUPPORTED_SLOT,
          GLOAS_SLOT,
          CAPELLA_SLOT,
          SLOTS_PER_HISTORICAL_ROOT,
          SLOTS_PER_EPOCH,
          SECONDS_PER_SLOT,
          GENESIS_TIME,
          SHARD_COMMITTEE_PERIOD_IN_SECONDS,
        ]),
      ).to.be.revertedWithCustomError(
        await ethers.getContractFactory("ValidatorExitDelayVerifier"),
        "ZeroLidoLocatorAddress",
      );
    });

    it("reverts with 'InvalidCapellaSlot' if capellaSlot > firstSupportedSlot", async () => {
      await expect(
        ethers.deployContract("ValidatorExitDelayVerifier", [
          LIDO_LOCATOR,
          FIRST_SUPPORTED_SLOT,
          GLOAS_SLOT,
          FIRST_SUPPORTED_SLOT + 1, // Invalid Capella slot
          SLOTS_PER_HISTORICAL_ROOT,
          SLOTS_PER_EPOCH,
          SECONDS_PER_SLOT,
          GENESIS_TIME,
          SHARD_COMMITTEE_PERIOD_IN_SECONDS,
        ]),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "InvalidCapellaSlot");
    });

    it("reverts with 'InvalidPerHistoricalRootSlot' if slotsPerHistoricalRoot is zero", async () => {
      await expect(
        ethers.deployContract("ValidatorExitDelayVerifier", [
          LIDO_LOCATOR,
          FIRST_SUPPORTED_SLOT,
          GLOAS_SLOT,
          CAPELLA_SLOT,
          0, // Invalid slotsPerHistoricalRoot
          SLOTS_PER_EPOCH,
          SECONDS_PER_SLOT,
          GENESIS_TIME,
          SHARD_COMMITTEE_PERIOD_IN_SECONDS,
        ]),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "InvalidPerHistoricalRootSlot");
    });

    it("reverts with 'InvalidPerHistoricalRootSlot' if slotsPerHistoricalRoot is not a power of two", async () => {
      await expect(
        ethers.deployContract("ValidatorExitDelayVerifier", [
          LIDO_LOCATOR,
          FIRST_SUPPORTED_SLOT,
          GLOAS_SLOT,
          CAPELLA_SLOT,
          SLOTS_PER_HISTORICAL_ROOT + 1, // Not a power of two
          SLOTS_PER_EPOCH,
          SECONDS_PER_SLOT,
          GENESIS_TIME,
          SHARD_COMMITTEE_PERIOD_IN_SECONDS,
        ]),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "InvalidPerHistoricalRootSlot");
    });

    it("reverts with 'InvalidCapellaSlot' if capellaSlot is not a multiple of slotsPerHistoricalRoot", async () => {
      // An unaligned Capella slot shifts every historical summary index by one.
      await expect(
        ethers.deployContract("ValidatorExitDelayVerifier", [
          LIDO_LOCATOR,
          FIRST_SUPPORTED_SLOT,
          GLOAS_SLOT,
          CAPELLA_SLOT + 32, // Epoch-aligned but not accumulator-aligned
          SLOTS_PER_HISTORICAL_ROOT,
          SLOTS_PER_EPOCH,
          SECONDS_PER_SLOT,
          GENESIS_TIME,
          SHARD_COMMITTEE_PERIOD_IN_SECONDS,
        ]),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "InvalidCapellaSlot");
    });
  });

  describe("verifyValidatorExitDelay method", () => {
    let validatorExitDelayVerifier: ValidatorExitDelayVerifier;

    let locator: LidoLocator;
    let locatorAddr: string;

    let vebo: ValidatorsExitBusOracle_Mock;
    let veboAddr: string;

    let stakingRouter: StakingRouter_Mock;
    let stakingRouterAddr: string;

    before(async () => {
      vebo = await ethers.deployContract("ValidatorsExitBusOracle_Mock");
      veboAddr = await vebo.getAddress();

      stakingRouter = await ethers.deployContract("StakingRouter_Mock");
      stakingRouterAddr = await stakingRouter.getAddress();

      locator = await deployLidoLocator({ validatorsExitBusOracle: veboAddr, stakingRouter: stakingRouterAddr });
      locatorAddr = await locator.getAddress();

      validatorExitDelayVerifier = await ethers.deployContract("ValidatorExitDelayVerifier", [
        locatorAddr,
        FIRST_SUPPORTED_SLOT,
        GLOAS_SLOT,
        CAPELLA_SLOT,
        SLOTS_PER_HISTORICAL_ROOT,
        SLOTS_PER_EPOCH,
        SECONDS_PER_SLOT,
        GENESIS_TIME,
        SHARD_COMMITTEE_PERIOD_IN_SECONDS,
      ]);
    });

    it("accepts a valid proof and does not revert", async () => {
      const intervalInSlotsBetweenProvableBlockAndExitRequest = 1000;
      const veboExitRequestTimestamp =
        GENESIS_TIME +
        (ACTIVE_VALIDATOR_PROOF.beaconBlockHeader.slot - intervalInSlotsBetweenProvableBlockAndExitRequest) *
          SECONDS_PER_SLOT;
      const proofSlotTimestamp = GENESIS_TIME + ACTIVE_VALIDATOR_PROOF.beaconBlockHeader.slot * SECONDS_PER_SLOT;

      const exitRequests: ExitRequest[] = [
        {
          moduleId: 11,
          nodeOpId: 11,
          valIndex: ACTIVE_VALIDATOR_PROOF.validator.index,
          pubkey: ACTIVE_VALIDATOR_PROOF.validator.pubkey,
        },
        {
          moduleId: 22,
          nodeOpId: 22,
          valIndex: ACTIVE_VALIDATOR_PROOF.validator.index,
          pubkey: ACTIVE_VALIDATOR_PROOF.validator.pubkey,
        },
      ];
      const { encodedExitRequests, encodedExitRequestsHash } = encodeExitRequestsDataListWithFormat(exitRequests);

      await vebo.setExitRequests(encodedExitRequestsHash, veboExitRequestTimestamp, exitRequests);

      const verifyExitDelayEvents = async (tx: ContractTransactionResponse) => {
        const receipt = await tx.wait();
        const events = findStakingRouterMockEvents(receipt!, "UnexitedValidatorReported");
        expect(events.length).to.equal(2);

        const firstEvent = events[0];
        expect(firstEvent.args[0]).to.equal(11);
        expect(firstEvent.args[1]).to.equal(11);
        expect(firstEvent.args[2]).to.equal(proofSlotTimestamp);
        expect(firstEvent.args[3]).to.equal(ACTIVE_VALIDATOR_PROOF.validator.pubkey);
        expect(firstEvent.args[4]).to.equal(intervalInSlotsBetweenProvableBlockAndExitRequest * SECONDS_PER_SLOT);

        const secondEvent = events[1];
        expect(secondEvent.args[0]).to.equal(22);
        expect(secondEvent.args[1]).to.equal(22);
        expect(secondEvent.args[2]).to.equal(proofSlotTimestamp);
        expect(secondEvent.args[3]).to.equal(ACTIVE_VALIDATOR_PROOF.validator.pubkey);
        expect(secondEvent.args[4]).to.equal(intervalInSlotsBetweenProvableBlockAndExitRequest * SECONDS_PER_SLOT);
      };

      const blockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.beaconBlockHeaderRoot);
      const futureBlockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeaderRoot);

      await verifyExitDelayEvents(
        await validatorExitDelayVerifier.verifyValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.beaconBlockHeader, blockRootTimestamp),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0), toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 1)],
          encodedExitRequests,
        ),
      );

      await verifyExitDelayEvents(
        await validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeader, futureBlockRootTimestamp),
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0), toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 1)],
          encodedExitRequests,
        ),
      );
    });

    it("report exit delay with uses earliest possible voluntary exit time when it's greater than exit request timestamp", async () => {
      const activationEpochTimestamp =
        GENESIS_TIME + Number(ACTIVE_VALIDATOR_PROOF.validator.activationEpoch) * SLOTS_PER_EPOCH * SECONDS_PER_SLOT;
      const earliestPossibleVoluntaryExitTimestamp =
        activationEpochTimestamp + Number(await validatorExitDelayVerifier.SHARD_COMMITTEE_PERIOD_IN_SECONDS());
      const proofSlotTimestamp = GENESIS_TIME + ACTIVE_VALIDATOR_PROOF.beaconBlockHeader.slot * SECONDS_PER_SLOT;
      const expectedSecondsSinceEligibleExit = proofSlotTimestamp - earliestPossibleVoluntaryExitTimestamp;

      //The exit request happens before the earliest possible exit time!
      const veboExitRequestTimestamp = earliestPossibleVoluntaryExitTimestamp - 1000;

      const moduleId = 1;
      const nodeOpId = 2;
      const exitRequests: ExitRequest[] = [
        {
          moduleId,
          nodeOpId,
          valIndex: ACTIVE_VALIDATOR_PROOF.validator.index,
          pubkey: ACTIVE_VALIDATOR_PROOF.validator.pubkey,
        },
      ];
      const { encodedExitRequests, encodedExitRequestsHash } = encodeExitRequestsDataListWithFormat(exitRequests);

      await vebo.setExitRequests(encodedExitRequestsHash, veboExitRequestTimestamp, exitRequests);

      const blockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.beaconBlockHeaderRoot);
      const futureBlockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeaderRoot);

      const verifyExitDelayEvents = async (tx: ContractTransactionResponse) => {
        const receipt = await tx.wait();
        const events = findStakingRouterMockEvents(receipt!, "UnexitedValidatorReported");
        expect(events.length).to.equal(1);

        const event = events[0];
        expect(event.args[0]).to.equal(moduleId);
        expect(event.args[1]).to.equal(nodeOpId);
        expect(event.args[2]).to.equal(proofSlotTimestamp);
        expect(event.args[3]).to.equal(ACTIVE_VALIDATOR_PROOF.validator.pubkey);
        expect(event.args[4]).to.equal(expectedSecondsSinceEligibleExit);
      };

      await verifyExitDelayEvents(
        await validatorExitDelayVerifier.verifyValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.beaconBlockHeader, blockRootTimestamp),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          encodedExitRequests,
        ),
      );

      await verifyExitDelayEvents(
        await validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeader, futureBlockRootTimestamp),
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          encodedExitRequests,
        ),
      );
    });

    it("reverts with 'UnsupportedSlot' when slot < FIRST_SUPPORTED_SLOT", async () => {
      // Use a slot smaller than FIRST_SUPPORTED_SLOT
      const invalidHeader = {
        ...ACTIVE_VALIDATOR_PROOF.beaconBlockHeader,
        slot: 0,
      };

      await expect(
        validatorExitDelayVerifier.verifyValidatorExitDelay(
          {
            rootsTimestamp: 1n,
            header: invalidHeader,
          },
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          EMPTY_REPORT,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "UnsupportedSlot");

      await expect(
        validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          {
            rootsTimestamp: 1n,
            header: invalidHeader,
          },
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          EMPTY_REPORT,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "UnsupportedSlot");
    });

    it("reverts with 'UnsupportedSlot' if for historical proof the oldBlock slot < FIRST_SUPPORTED_SLOT", async () => {
      const invalidHeader = {
        ...ACTIVE_VALIDATOR_PROOF.beaconBlockHeader,
        slot: 0,
      };

      const blockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeaderRoot);

      await expect(
        validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeader, blockRootTimestamp),
          {
            header: invalidHeader,
            proof: ACTIVE_VALIDATOR_PROOF.historicalRootProof,
          },
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          EMPTY_REPORT,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "UnsupportedSlot");
    });

    it("reverts with 'RootNotFound' if the staticcall to the block roots contract fails/returns empty", async () => {
      const badTimestamp = 999_999_999;
      await expect(
        validatorExitDelayVerifier.verifyValidatorExitDelay(
          {
            rootsTimestamp: badTimestamp,
            header: ACTIVE_VALIDATOR_PROOF.beaconBlockHeader,
          },
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          EMPTY_REPORT,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "RootNotFound");

      await expect(
        validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          {
            rootsTimestamp: badTimestamp,
            header: ACTIVE_VALIDATOR_PROOF.beaconBlockHeader,
          },
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          EMPTY_REPORT,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "RootNotFound");
    });

    it("reverts with 'InvalidBlockHeader' if the block root from contract doesn't match the header root", async () => {
      const bogusBlockRoot = "0xbadbadbad0000000000000000000000000000000000000000000000000000000";
      const mismatchTimestamp = await updateBeaconBlockRoot(bogusBlockRoot);

      await expect(
        validatorExitDelayVerifier.verifyValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.beaconBlockHeader, mismatchTimestamp),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          EMPTY_REPORT,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "InvalidBlockHeader");

      await expect(
        validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.beaconBlockHeader, mismatchTimestamp),
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          EMPTY_REPORT,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "InvalidBlockHeader");
    });

    it("reverts with 'ExitIsNotEligibleOnProvableBeaconBlock' when the when proof slot is early then exit request time", async () => {
      const intervalInSecondsAfterProofSlot = 1;

      const proofSlotTimestamp = GENESIS_TIME + ACTIVE_VALIDATOR_PROOF.beaconBlockHeader.slot * SECONDS_PER_SLOT;
      const veboExitRequestTimestamp = proofSlotTimestamp + intervalInSecondsAfterProofSlot;

      const moduleId = 1;
      const nodeOpId = 2;
      const exitRequests: ExitRequest[] = [
        {
          moduleId,
          nodeOpId,
          valIndex: ACTIVE_VALIDATOR_PROOF.validator.index,
          pubkey: ACTIVE_VALIDATOR_PROOF.validator.pubkey,
        },
      ];
      const { encodedExitRequests, encodedExitRequestsHash } = encodeExitRequestsDataListWithFormat(exitRequests);

      await vebo.setExitRequests(encodedExitRequestsHash, veboExitRequestTimestamp, exitRequests);

      const blockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.beaconBlockHeaderRoot);

      await expect(
        validatorExitDelayVerifier.verifyValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.beaconBlockHeader, blockRootTimestamp),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          encodedExitRequests,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "ExitIsNotEligibleOnProvableBeaconBlock");

      const futureBlockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeaderRoot);

      await expect(
        validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeader, futureBlockRootTimestamp),
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          encodedExitRequests,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "ExitIsNotEligibleOnProvableBeaconBlock");
    });

    it("reverts with 'ExitIsNotEligibleOnProvableBeaconBlock' when proof slot timestamp equals eligible exit request timestamp", async () => {
      const proofSlotTimestamp = GENESIS_TIME + ACTIVE_VALIDATOR_PROOF.beaconBlockHeader.slot * SECONDS_PER_SLOT;

      const veboExitRequestTimestamp = proofSlotTimestamp;

      const moduleId = 1;
      const nodeOpId = 2;
      const exitRequests: ExitRequest[] = [
        {
          moduleId,
          nodeOpId,
          valIndex: ACTIVE_VALIDATOR_PROOF.validator.index,
          pubkey: ACTIVE_VALIDATOR_PROOF.validator.pubkey,
        },
      ];
      const { encodedExitRequests, encodedExitRequestsHash } = encodeExitRequestsDataListWithFormat(exitRequests);

      await vebo.setExitRequests(encodedExitRequestsHash, veboExitRequestTimestamp, exitRequests);

      const blockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.beaconBlockHeaderRoot);

      await expect(
        validatorExitDelayVerifier.verifyValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.beaconBlockHeader, blockRootTimestamp),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          encodedExitRequests,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "ExitIsNotEligibleOnProvableBeaconBlock");

      const futureBlockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeaderRoot);

      await expect(
        validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeader, futureBlockRootTimestamp),
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          encodedExitRequests,
        ),
      ).to.be.revertedWithCustomError(validatorExitDelayVerifier, "ExitIsNotEligibleOnProvableBeaconBlock");
    });

    it("accepts proof when proof slot timestamp is exactly 1 second after eligible exit request timestamp", async () => {
      const proofSlotTimestamp = GENESIS_TIME + ACTIVE_VALIDATOR_PROOF.beaconBlockHeader.slot * SECONDS_PER_SLOT;

      const veboExitRequestTimestamp = proofSlotTimestamp - 1;

      const moduleId = 1;
      const nodeOpId = 2;
      const exitRequests: ExitRequest[] = [
        {
          moduleId,
          nodeOpId,
          valIndex: ACTIVE_VALIDATOR_PROOF.validator.index,
          pubkey: ACTIVE_VALIDATOR_PROOF.validator.pubkey,
        },
      ];
      const { encodedExitRequests, encodedExitRequestsHash } = encodeExitRequestsDataListWithFormat(exitRequests);

      await vebo.setExitRequests(encodedExitRequestsHash, veboExitRequestTimestamp, exitRequests);

      const blockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.beaconBlockHeaderRoot);
      const futureBlockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeaderRoot);

      const verifyExitDelayEvents = async (tx: ContractTransactionResponse) => {
        const receipt = await tx.wait();
        const events = findStakingRouterMockEvents(receipt!, "UnexitedValidatorReported");
        expect(events.length).to.equal(1);

        const event = events[0];
        expect(event.args[0]).to.equal(moduleId);
        expect(event.args[1]).to.equal(nodeOpId);
        expect(event.args[2]).to.equal(proofSlotTimestamp);
        expect(event.args[3]).to.equal(ACTIVE_VALIDATOR_PROOF.validator.pubkey);
        expect(event.args[4]).to.equal(1); // Expected 1 second delay
      };

      await verifyExitDelayEvents(
        await validatorExitDelayVerifier.verifyValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.beaconBlockHeader, blockRootTimestamp),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          encodedExitRequests,
        ),
      );

      await verifyExitDelayEvents(
        await validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeader, futureBlockRootTimestamp),
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 0)],
          encodedExitRequests,
        ),
      );
    });

    it("reverts if the validator proof is incorrect", async () => {
      const intervalInSecondsBetweenProvableBlockAndExitRequest = 1000;
      const blockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.beaconBlockHeaderRoot);
      const veboExitRequestTimestamp = blockRootTimestamp - intervalInSecondsBetweenProvableBlockAndExitRequest;

      const moduleId = 1;
      const nodeOpId = 2;
      const exitRequests: ExitRequest[] = [
        {
          moduleId,
          nodeOpId,
          valIndex: ACTIVE_VALIDATOR_PROOF.validator.index,
          pubkey: ACTIVE_VALIDATOR_PROOF.validator.pubkey,
        },
      ];
      const { encodedExitRequests, encodedExitRequestsHash } = encodeExitRequestsDataListWithFormat(exitRequests);

      await vebo.setExitRequests(encodedExitRequestsHash, veboExitRequestTimestamp, exitRequests);

      const timestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.beaconBlockHeaderRoot);

      // Mutate one proof entry to break it
      const badWitness = {
        exitRequestIndex: 0n,
        ...ACTIVE_VALIDATOR_PROOF.validator,
        validatorProof: [
          ...ACTIVE_VALIDATOR_PROOF.validatorProof.slice(0, -1),
          "0xbadbadbad0000000000000000000000000000000000000000000000000000000", // corrupt last entry
        ],
      };

      await expect(
        validatorExitDelayVerifier.verifyValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.beaconBlockHeader, timestamp),
          [badWitness],
          encodedExitRequests,
        ),
      ).to.be.reverted;

      await expect(
        validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.beaconBlockHeader, timestamp),
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [badWitness],
          encodedExitRequests,
        ),
      ).to.be.reverted;
    });

    it("reverts with 'RequestsNotDelivered' if exit request index is not in delivery history", async () => {
      const exitRequests: ExitRequest[] = [
        {
          moduleId: 1,
          nodeOpId: 1,
          valIndex: ACTIVE_VALIDATOR_PROOF.validator.index,
          pubkey: ACTIVE_VALIDATOR_PROOF.validator.pubkey,
        },
      ];
      const { encodedExitRequests, encodedExitRequestsHash } = encodeExitRequestsDataListWithFormat(exitRequests);

      const blockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.beaconBlockHeaderRoot);
      const futureBlockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeaderRoot);

      const unpackedExitRequestIndex = 0;

      // Report not unpacked, deliveryTimestamp == 0
      await vebo.setExitRequests(encodedExitRequestsHash, 0, exitRequests);

      await expect(
        validatorExitDelayVerifier.verifyValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.beaconBlockHeader, blockRootTimestamp),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, unpackedExitRequestIndex)],
          encodedExitRequests,
        ),
      ).to.be.revertedWithCustomError(vebo, "RequestsNotDelivered");

      await expect(
        validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeader, futureBlockRootTimestamp),
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, unpackedExitRequestIndex)],
          encodedExitRequests,
        ),
      ).to.be.revertedWithCustomError(vebo, "RequestsNotDelivered");
    });

    it("reverts if the oldBlock proof is corrupted", async () => {
      const timestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeaderRoot);

      await expect(
        validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeader, timestamp),
          {
            header: ACTIVE_VALIDATOR_PROOF.beaconBlockHeader,
            // Mutate one proof entry to break the historical block proof
            proof: [
              ...ACTIVE_VALIDATOR_PROOF.historicalRootProof.slice(0, -1),
              "0xbadbadbad0000000000000000000000000000000000000000000000000000000",
            ],
          },
          [toValidatorWitness(ACTIVE_VALIDATOR_PROOF, 1)],
          EMPTY_REPORT,
        ),
      ).to.be.reverted;
    });

    it("reverts if the validatorProof in the witness is corrupted", async () => {
      const intervalInSecondsBetweenProvableBlockAndExitRequest = 1000;
      const blockRootTimestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.beaconBlockHeaderRoot);
      const veboExitRequestTimestamp = blockRootTimestamp - intervalInSecondsBetweenProvableBlockAndExitRequest;

      const moduleId = 1;
      const nodeOpId = 2;
      const exitRequests: ExitRequest[] = [
        {
          moduleId,
          nodeOpId,
          valIndex: ACTIVE_VALIDATOR_PROOF.validator.index,
          pubkey: ACTIVE_VALIDATOR_PROOF.validator.pubkey,
        },
      ];
      const { encodedExitRequests, encodedExitRequestsHash } = encodeExitRequestsDataListWithFormat(exitRequests);

      await vebo.setExitRequests(encodedExitRequestsHash, veboExitRequestTimestamp, exitRequests);

      const timestamp = await updateBeaconBlockRoot(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeaderRoot);

      // Mutate one proof entry to break it
      const badWitness = {
        exitRequestIndex: 0n,
        ...ACTIVE_VALIDATOR_PROOF.validator,
        validatorProof: [
          ...ACTIVE_VALIDATOR_PROOF.validatorProof.slice(0, -1),
          "0xbadbadbad0000000000000000000000000000000000000000000000000000000", // corrupt last entry
        ],
      };

      await expect(
        validatorExitDelayVerifier.verifyHistoricalValidatorExitDelay(
          toProvableBeaconBlockHeader(ACTIVE_VALIDATOR_PROOF.futureBeaconBlockHeader, timestamp),
          toHistoricalHeaderWitness(ACTIVE_VALIDATOR_PROOF),
          [badWitness],
          encodedExitRequests,
        ),
      ).to.be.reverted;
    });
  });
});

// End-to-end coverage of the post-Gloas (progressive-list) validator layout.
// Unlike the fixtures above, these proofs are built dynamically so the verifier
// must select the Gloas validator GIndex instead of the pre-Gloas fixed-list one.
describe("verifyValidatorExitDelay (Gloas path)", () => {
  const FIRST_SUPPORTED_SLOT = 11649024;
  const CAPELLA_SLOT = 194048 * 32;
  const SLOTS_PER_HISTORICAL_ROOT = 8192;
  // Keep a supported pre-Gloas window [FIRST_SUPPORTED_SLOT, GLOAS_SLOT) so the
  // negative test can present a post-Gloas proof on a pre-Gloas slot.
  const GLOAS_SLOT = FIRST_SUPPORTED_SLOT + SLOTS_PER_HISTORICAL_ROOT;
  const SLOTS_PER_EPOCH = 32;
  const SECONDS_PER_SLOT = 12;
  const GENESIS_TIME = 1606824000;
  const SHARD_COMMITTEE_PERIOD_IN_SECONDS = 8192;
  const FAR_FUTURE_EPOCH = MAX_UINT64;

  let harness: ValidatorExitDelayVerifier__Harness;
  let vebo: ValidatorsExitBusOracle_Mock;
  let stakingRouter: StakingRouter_Mock;

  before(async () => {
    vebo = await ethers.deployContract("ValidatorsExitBusOracle_Mock");
    stakingRouter = await ethers.deployContract("StakingRouter_Mock");
    const locator = await deployLidoLocator({
      validatorsExitBusOracle: await vebo.getAddress(),
      stakingRouter: await stakingRouter.getAddress(),
    });

    harness = await ethers.deployContract("ValidatorExitDelayVerifier__Harness", [
      await locator.getAddress(),
      FIRST_SUPPORTED_SLOT,
      GLOAS_SLOT,
      CAPELLA_SLOT,
      SLOTS_PER_HISTORICAL_ROOT,
      SLOTS_PER_EPOCH,
      SECONDS_PER_SLOT,
      GENESIS_TIME,
      SHARD_COMMITTEE_PERIOD_IN_SECONDS,
    ]);
  });

  // Builds a single-validator state tree whose leaf sits at the verifier's
  // post-Gloas validator GIndex, and a beacon header committing that state root.
  const buildGloasValidatorProof = async (validatorIndex: bigint, stateSlot: number) => {
    const { container } = generateValidator();
    // The verifier always reconstructs the leaf with exitEpoch == FAR_FUTURE_EPOCH,
    // so the committed leaf must use the same value for the roots to match.
    const provenContainer = {
      ...container,
      activationEligibilityEpoch: 10n,
      activationEpoch: 16n,
      exitEpoch: FAR_FUTURE_EPOCH,
      withdrawableEpoch: FAR_FUTURE_EPOCH,
    };

    const validatorGI = await harness.getValidatorGI(validatorIndex, stateSlot);

    const stateTree: SSZMerkleTree = await ethers.deployContract("SSZMerkleTree", [validatorGI]);
    const leafIndex = await stateTree.leafCount();
    await stateTree.addValidatorLeaf(provenContainer);

    const validatorProof = await stateTree.getMerkleProof(leafIndex);
    const stateRoot = await stateTree.getMerkleRoot();

    const witness = {
      exitRequestIndex: 0,
      withdrawalCredentials: provenContainer.withdrawalCredentials,
      effectiveBalance: provenContainer.effectiveBalance,
      activationEligibilityEpoch: provenContainer.activationEligibilityEpoch,
      activationEpoch: provenContainer.activationEpoch,
      withdrawableEpoch: provenContainer.withdrawableEpoch,
      slashed: provenContainer.slashed,
      validatorProof: [...validatorProof],
    };

    const buildHeader = async (slot: number) => {
      const base = generateBeaconHeader(stateRoot, slot);
      const header = { ...base, slot, proposerIndex: String(base.proposerIndex) };
      const headerRoot = await stateTree.beaconBlockHeaderHashTreeRoot(header);
      return { header, headerRoot };
    };

    return { pubkey: hexlify(provenContainer.pubkey), witness, buildHeader };
  };

  const submitExitRequest = async (pubkey: string, valIndex: number, deliveryTimestamp: number) => {
    const exitRequests: ExitRequest[] = [{ moduleId: 3, nodeOpId: 7, valIndex, pubkey }];
    const { encodedExitRequests, encodedExitRequestsHash } = encodeExitRequestsDataListWithFormat(exitRequests);
    await vebo.setExitRequests(encodedExitRequestsHash, deliveryTimestamp, exitRequests);
    return encodedExitRequests;
  };

  it("accepts a post-Gloas proof and reports the exit delay", async () => {
    const validatorIndex = 1n;
    const stateSlot = GLOAS_SLOT + 100; // strictly after the fork -> progressive-list GIndex

    const { pubkey, witness, buildHeader } = await buildGloasValidatorProof(validatorIndex, stateSlot);
    const { header, headerRoot } = await buildHeader(stateSlot);

    const intervalInSlots = 1000;
    const proofSlotTimestamp = GENESIS_TIME + stateSlot * SECONDS_PER_SLOT;
    const veboExitRequestTimestamp = proofSlotTimestamp - intervalInSlots * SECONDS_PER_SLOT;

    const encodedExitRequests = await submitExitRequest(pubkey, Number(validatorIndex), veboExitRequestTimestamp);
    const rootsTimestamp = await updateBeaconBlockRoot(headerRoot);

    const tx = await harness.verifyValidatorExitDelay(
      toProvableBeaconBlockHeader(header, rootsTimestamp),
      [witness],
      encodedExitRequests,
    );

    const receipt = await tx.wait();
    const events = findStakingRouterMockEvents(receipt!, "UnexitedValidatorReported");
    expect(events.length).to.equal(1);
    expect(events[0].args[0]).to.equal(3); // moduleId
    expect(events[0].args[1]).to.equal(7); // nodeOpId
    expect(events[0].args[2]).to.equal(proofSlotTimestamp);
    expect(events[0].args[3]).to.equal(pubkey);
    expect(events[0].args[4]).to.equal(intervalInSlots * SECONDS_PER_SLOT);
  });

  it("computes a different validator GIndex before and after the fork", async () => {
    const validatorIndex = 1n;
    const preGloasGI = await harness.getValidatorGI(validatorIndex, GLOAS_SLOT - 1);
    const postGloasGI = await harness.getValidatorGI(validatorIndex, GLOAS_SLOT);
    expect(preGloasGI).to.not.equal(postGloasGI);
  });

  it("rejects a post-Gloas proof presented on a pre-Gloas slot", async () => {
    const validatorIndex = 1n;
    const stateSlot = GLOAS_SLOT + 1;

    const { pubkey, witness, buildHeader } = await buildGloasValidatorProof(validatorIndex, stateSlot);

    // Same committed state, but a header on a supported pre-Gloas slot. The verifier
    // selects the pre-Gloas validator GIndex, so the proof no longer matches.
    const preGloasSlot = GLOAS_SLOT - 1;
    const { header, headerRoot } = await buildHeader(preGloasSlot);

    const intervalInSlots = 1000;
    const proofSlotTimestamp = GENESIS_TIME + preGloasSlot * SECONDS_PER_SLOT;
    const veboExitRequestTimestamp = proofSlotTimestamp - intervalInSlots * SECONDS_PER_SLOT;

    const encodedExitRequests = await submitExitRequest(pubkey, Number(validatorIndex), veboExitRequestTimestamp);
    const rootsTimestamp = await updateBeaconBlockRoot(headerRoot);

    await expect(
      harness.verifyValidatorExitDelay(
        toProvableBeaconBlockHeader(header, rootsTimestamp),
        [witness],
        encodedExitRequests,
      ),
    ).to.be.reverted;
  });

  // The historical path picks the summaries-list layout off the *recent* block, so a post-Gloas
  // recent block exercises `GI_HISTORICAL_SUMMARIES` — the Gloas constant nothing else covers.
  it("accepts a historical proof anchored on a post-Gloas recent block", async () => {
    const validatorIndex = 1n;
    // Target block is itself post-Gloas, so the validator proof uses the progressive-list layout
    // while the summaries proof uses the Gloas summaries constant.
    const targetSlot = GLOAS_SLOT + 100;
    const recentSlot = targetSlot + SLOTS_PER_HISTORICAL_ROOT;

    const { pubkey, witness, buildHeader } = await buildGloasValidatorProof(validatorIndex, targetSlot);
    const { header: oldHeader, headerRoot: oldHeaderRoot } = await buildHeader(targetSlot);

    // Compose the generalized index independently instead of asking the verifier for it: reading
    // it back would make the proof agree with whatever the contract says, including a wrong
    // GI_HISTORICAL_SUMMARIES.
    const summaryIndex = BigInt(Math.floor((targetSlot - CAPELLA_SLOT) / SLOTS_PER_HISTORICAL_ROOT));
    const rootIndex = BigInt(targetSlot % SLOTS_PER_HISTORICAL_ROOT);
    const historicalGI = giHistoricalBlockRoot(
      giHistoricalSummaries(),
      summaryIndex,
      rootIndex,
      BigInt(SLOTS_PER_HISTORICAL_ROOT),
    );
    expect(await harness.getHistoricalBlockRootGI.staticCall(recentSlot, targetSlot)).to.equal(historicalGI);

    const recentStateTree: SSZMerkleTree = await ethers.deployContract("SSZMerkleTree", [historicalGI]);
    const oldBlockLeafIndex = await recentStateTree.leafCount();
    await recentStateTree.addLeaf(oldHeaderRoot);

    const historicalProof = await recentStateTree.getMerkleProof(oldBlockLeafIndex);
    const recentStateRoot = await recentStateTree.getMerkleRoot();
    const recentBase = generateBeaconHeader(recentStateRoot, recentSlot);
    const recentHeader = { ...recentBase, slot: recentSlot, proposerIndex: String(recentBase.proposerIndex) };
    const recentHeaderRoot = await recentStateTree.beaconBlockHeaderHashTreeRoot(recentHeader);

    const intervalInSlots = 1000;
    const proofSlotTimestamp = GENESIS_TIME + targetSlot * SECONDS_PER_SLOT;
    const veboExitRequestTimestamp = proofSlotTimestamp - intervalInSlots * SECONDS_PER_SLOT;

    const encodedExitRequests = await submitExitRequest(pubkey, Number(validatorIndex), veboExitRequestTimestamp);
    const rootsTimestamp = await updateBeaconBlockRoot(recentHeaderRoot);

    const receipt = await (
      await harness.verifyHistoricalValidatorExitDelay(
        toProvableBeaconBlockHeader(recentHeader, rootsTimestamp),
        { header: oldHeader, proof: [...historicalProof] },
        [witness],
        encodedExitRequests,
      )
    ).wait();

    const events = findStakingRouterMockEvents(receipt!, "UnexitedValidatorReported");
    expect(events.length).to.equal(1);
    expect(events[0].args[3]).to.equal(pubkey);
    expect(events[0].args[4]).to.equal(intervalInSlots * SECONDS_PER_SLOT);
  });
});

describe("GIndex helpers", () => {
  const FIRST_SUPPORTED_SLOT = 8192n;
  const GLOAS_SLOT = 8192n * 13n;
  const CAPELLA_SLOT = 8192n;
  const SLOTS_PER_HISTORICAL_ROOT = 8192n;
  const SLOTS_PER_EPOCH = 32n;
  const SECONDS_PER_SLOT = 12n;
  const GENESIS_TIME = 1606824000n;
  const SHARD_COMMITTEE_PERIOD_IN_SECONDS = 8192n;
  const LIDO_LOCATOR = "0x0000000000000000000000000000000000000001";

  let harness: ValidatorExitDelayVerifier__Harness;

  before(async () => {
    harness = await ethers.deployContract("ValidatorExitDelayVerifier__Harness", [
      LIDO_LOCATOR,
      FIRST_SUPPORTED_SLOT,
      GLOAS_SLOT,
      CAPELLA_SLOT,
      SLOTS_PER_HISTORICAL_ROOT,
      SLOTS_PER_EPOCH,
      SECONDS_PER_SLOT,
      GENESIS_TIME,
      SHARD_COMMITTEE_PERIOD_IN_SECONDS,
    ]);
  });

  it("computes validator GI across the Gloas fork", async () => {
    expect(await harness.getValidatorGI(1n, GLOAS_SLOT - 1n)).to.equal(0x960000000001n);
    expect(await harness.getValidatorGI(1n, GLOAS_SLOT - 1n)).to.equal(giValidatorPreGloas(1n));
    expect(await harness.getValidatorGI(0n, GLOAS_SLOT)).to.equal(0x598n);
    expect(await harness.getValidatorGI(0n, GLOAS_SLOT)).to.equal(giValidator(0n));
    expect(await harness.getValidatorGI(1n, GLOAS_SLOT + 1n)).to.equal(0x2cc8n);
    expect(await harness.getValidatorGI(1n, GLOAS_SLOT + 1n)).to.equal(giValidator(1n));
  });

  it("computes historical block root GI before Gloas", async () => {
    const recentSlot = GLOAS_SLOT - 1n;

    // historicalSummaries[0].blockRoots[0]
    let gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, 8192n);
    expect(gI).to.equal(0x2d8000000000n);

    // historicalSummaries[0].blockRoots[1]
    gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, 8193n);
    expect(gI).to.equal(0x2d8000000001n);

    // historicalSummaries[4].blockRoots[8082]
    gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, 49042n);
    expect(gI).to.equal(0x2d8000011f92n);
  });

  it("computes historical block root GI after Gloas", async () => {
    const recentSlot = GLOAS_SLOT + SLOTS_PER_HISTORICAL_ROOT;

    // historicalSummaries[0].blockRoots[0]
    let gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, 8192n);
    expect(gI).to.equal(0x5c30000000000n);

    // historicalSummaries[0].blockRoots[1]
    gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, 8193n);
    expect(gI).to.equal(0x5c30000000001n);

    // historicalSummaries[4].blockRoots[8082]
    gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, 49042n);
    expect(gI).to.equal(0x5c30000011f92n);

    // The historical summary is built at the Gloas fork, but its container layout remains unchanged.
    // historicalSummaries[11].blockRoots[2195]
    gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, 100499n);
    expect(gI).to.equal(0x5c3000002c893n);

    // historicalSummaries[11].blockRoots[8191]
    gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, GLOAS_SLOT - 1n);
    expect(gI).to.equal(0x5c3000002dfffn);

    // historicalSummaries[12].blockRoots[0]
    gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, GLOAS_SLOT);
    expect(gI).to.equal(0x5c30000030000n);

    // historicalSummaries[12].blockRoots[1]
    gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, GLOAS_SLOT + 1n);
    expect(gI).to.equal(0x5c30000030001n);

    // historicalSummaries[12].blockRoots[42]
    gI = await harness.getHistoricalBlockRootGI.staticCall(recentSlot, GLOAS_SLOT + 42n);
    expect(gI).to.equal(0x5c3000003002an);
  });

  it("reverts when the summary cannot exist", async () => {
    const targetSlot = 8192n;

    await expect(harness.getHistoricalBlockRootGI(8192n, targetSlot)).to.be.revertedWithCustomError(
      harness,
      "HistoricalSummaryDoesNotExist",
    );

    await expect(harness.getHistoricalBlockRootGI(8193n, targetSlot)).to.be.revertedWithCustomError(
      harness,
      "HistoricalSummaryDoesNotExist",
    );

    await expect(harness.getHistoricalBlockRootGI(8192n + 8191n, targetSlot)).to.be.revertedWithCustomError(
      harness,
      "HistoricalSummaryDoesNotExist",
    );

    await expect(harness.getHistoricalBlockRootGI(8191n, targetSlot)).to.be.revertedWithCustomError(
      harness,
      "HistoricalSummaryDoesNotExist",
    );
  });
});

describe("generateValidatorStateProof", () => {
  // Exercises the shared proof generator against a real verifier — not the harness — so it is
  // driven exactly as the integration tests drive it: the generalized index is recomputed
  // independently instead of being read back from the contract under test.
  const FIRST_SUPPORTED_SLOT = 8192;
  const CAPELLA_SLOT = 8192;
  const SLOTS_PER_HISTORICAL_ROOT = 8192;
  const SLOTS_PER_EPOCH = 32;
  const SECONDS_PER_SLOT = 12;
  const GENESIS_TIME = 1606824000;
  const SHARD_COMMITTEE_PERIOD_IN_SECONDS = 8192;
  const VALIDATOR_INDEX = 3;

  let vebo: ValidatorsExitBusOracle_Mock;
  let stakingRouter: StakingRouter_Mock;

  const deployVerifier = async (gloasSlot: bigint): Promise<ValidatorExitDelayVerifier> => {
    vebo = await ethers.deployContract("ValidatorsExitBusOracle_Mock");
    stakingRouter = await ethers.deployContract("StakingRouter_Mock");
    const locator = await deployLidoLocator({
      validatorsExitBusOracle: await vebo.getAddress(),
      stakingRouter: await stakingRouter.getAddress(),
    });

    return ethers.deployContract("ValidatorExitDelayVerifier", [
      await locator.getAddress(),
      FIRST_SUPPORTED_SLOT,
      gloasSlot,
      CAPELLA_SLOT,
      SLOTS_PER_HISTORICAL_ROOT,
      SLOTS_PER_EPOCH,
      SECONDS_PER_SLOT,
      GENESIS_TIME,
      SHARD_COMMITTEE_PERIOD_IN_SECONDS,
    ]);
  };

  const INTERVAL_IN_SLOTS = 1000;

  const deliverExitRequest = async (proof: GeneratedValidatorProof, stateSlot: number) => {
    const proofSlotTimestamp = GENESIS_TIME + stateSlot * SECONDS_PER_SLOT;
    const deliveryTimestamp = proofSlotTimestamp - INTERVAL_IN_SLOTS * SECONDS_PER_SLOT;

    const exitRequests: ExitRequest[] = [
      { moduleId: 3, nodeOpId: 7, valIndex: proof.validatorIndex, pubkey: proof.pubkey },
    ];
    const { encodedExitRequests, encodedExitRequestsHash } = encodeExitRequestsDataListWithFormat(exitRequests);
    await vebo.setExitRequests(encodedExitRequestsHash, deliveryTimestamp, exitRequests);

    return encodedExitRequests;
  };

  const expectReported = async (tx: ContractTransactionResponse, pubkey: string) => {
    const events = findStakingRouterMockEvents((await tx.wait())!, "UnexitedValidatorReported");
    expect(events.length).to.equal(1);
    expect(events[0].args[3]).to.equal(pubkey);
    expect(events[0].args[4]).to.equal(INTERVAL_IN_SLOTS * SECONDS_PER_SLOT);
  };

  const verifyGeneratedProof = async (gloasSlot: bigint, stateSlot: number) => {
    const verifier = await deployVerifier(gloasSlot);
    const proof = await generateValidatorStateProof(verifier, stateSlot, VALIDATOR_INDEX);
    const encodedExitRequests = await deliverExitRequest(proof, stateSlot);

    const rootsTimestamp = await updateBeaconBlockRoot(proof.headerRoot);

    await expectReported(
      await verifier.verifyValidatorExitDelay(
        toProvableBeaconBlockHeader(proof.header, rootsTimestamp),
        [proof.witness],
        encodedExitRequests,
      ),
      proof.pubkey,
    );
  };

  const verifyGeneratedHistoricalProof = async (gloasSlot: bigint, stateSlot: number) => {
    const verifier = await deployVerifier(gloasSlot);
    const proof = await generateHistoricalValidatorStateProof(verifier, stateSlot, VALIDATOR_INDEX);
    const encodedExitRequests = await deliverExitRequest(proof, stateSlot);

    expect(proof.recentHeader.slot).to.equal(stateSlot + SLOTS_PER_HISTORICAL_ROOT);
    const rootsTimestamp = await updateBeaconBlockRoot(proof.recentHeaderRoot);

    await expectReported(
      await verifier.verifyHistoricalValidatorExitDelay(
        toProvableBeaconBlockHeader(proof.recentHeader, rootsTimestamp),
        proof.oldBlock,
        [proof.witness],
        encodedExitRequests,
      ),
      proof.pubkey,
    );
  };

  it("builds a proof the verifier accepts on the pre-Gloas layout", async () => {
    // Sentinel fork slot: every slot stays on the fixed-depth validator list.
    await verifyGeneratedProof(MAX_UINT64, FIRST_SUPPORTED_SLOT + 4096);
  });

  it("builds a proof the verifier accepts on the post-Gloas layout", async () => {
    const gloasSlot = BigInt(FIRST_SUPPORTED_SLOT + 1024);
    await verifyGeneratedProof(gloasSlot, Number(gloasSlot) + 100);
  });

  it("builds a historical proof the verifier accepts on the pre-Gloas layout", async () => {
    await verifyGeneratedHistoricalProof(MAX_UINT64, FIRST_SUPPORTED_SLOT + 4096);
  });

  it("builds a historical proof the verifier accepts on the post-Gloas layout", async () => {
    const gloasSlot = BigInt(FIRST_SUPPORTED_SLOT + 1024);
    await verifyGeneratedHistoricalProof(gloasSlot, Number(gloasSlot) + 100);
  });

  it("builds a historical proof the verifier accepts across the fork", async () => {
    // The old block is pre-Gloas and the recent block is post-Gloas: the validator proof and the
    // summaries proof use different layouts.
    const gloasSlot = BigInt(FIRST_SUPPORTED_SLOT + 1024);
    await verifyGeneratedHistoricalProof(gloasSlot, Number(gloasSlot) - 100);
  });
});
