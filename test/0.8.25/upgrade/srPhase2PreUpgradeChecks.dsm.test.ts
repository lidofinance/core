import { expect } from "chai";
import { encodeBytes32String, Wallet, ZeroAddress } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  AccessControlEnumerable__Harness,
  DepositContract__MockForDepositSecurityModule,
  DepositSecurityModule,
  SRPhase2PreUpgradeChecks__Harness,
  SRPhase2UpgradeConfig__MockForPreUpgradeChecks,
  StakingRouter__MockForDepositSecurityModule,
} from "typechain-types";

import { DSMPauseMessage, streccak } from "lib";

import { Snapshot } from "test/suite";

const STAKING_MODULE_ID = 1;
const PAUSE_INTENT_VALIDITY_PERIOD_BLOCKS = 10;
const MAX_OPERATORS_PER_UNVETTING = 20;

// The DSM switch of the SR phase 2 vote: the new DepositSecurityModule is a copy of the old one, and the switch
// must not lift a pause.
describe("SRPhase2PreUpgradeChecks.sol: DepositSecurityModule switch", () => {
  let checks: SRPhase2PreUpgradeChecks__Harness;
  let config: SRPhase2UpgradeConfig__MockForPreUpgradeChecks;
  let oldDsm: DepositSecurityModule;
  let newDsm: DepositSecurityModule;
  let stakingRouter: StakingRouter__MockForDepositSecurityModule;
  let depositContract: DepositContract__MockForDepositSecurityModule;

  let agent: HardhatEthersSigner;
  let topUpDepositor: HardhatEthersSigner;
  // ERC-1271 guardians: the contract is the guardian, its delegate signs
  let guardians: { address: string; privateKey: string }[];

  let originalState: string;

  const deployDsm = async (topUpDepositorAddress: string) => {
    const dsm = await ethers.deployContract("DepositSecurityModule", [
      await depositContract.getAddress(),
      await stakingRouter.getAddress(),
      PAUSE_INTENT_VALIDITY_PERIOD_BLOCKS,
      MAX_OPERATORS_PER_UNVETTING,
      topUpDepositorAddress,
    ]);
    await dsm.addGuardians(
      guardians.map((guardian) => guardian.address),
      guardians.length,
    );
    return dsm;
  };

  // One guardian is enough to pause
  const pauseByGuardian = async (dsm: DepositSecurityModule) => {
    const [{ address, privateKey }] = guardians;
    const blockNumber = await ethers.provider.getBlockNumber();
    DSMPauseMessage.setMessagePrefix(await dsm.PAUSE_MESSAGE_PREFIX());
    await dsm.pauseDeposits(blockNumber, new DSMPauseMessage(address, blockNumber).sign(privateKey));
    expect(await dsm.isDepositsPaused()).to.equal(true);
  };

  before(async () => {
    [agent, topUpDepositor] = await ethers.getSigners();
    guardians = [];
    for (const name of ["guardian1", "guardian2"]) {
      const delegate = new Wallet(streccak(name));
      const contract = await ethers.deployContract("ERC1271Guardian__Mock", [delegate.address]);
      guardians.push({ address: await contract.getAddress(), privateKey: delegate.privateKey });
    }
    guardians.sort((a, b) => a.address.toLowerCase().localeCompare(b.address.toLowerCase()));

    stakingRouter = await ethers.deployContract("StakingRouter__MockForDepositSecurityModule", [STAKING_MODULE_ID]);
    depositContract = await ethers.deployContract("DepositContract__MockForDepositSecurityModule");

    oldDsm = await deployDsm(ZeroAddress);
    // The new DSM is a copy of the old one with the top-up depositor and the Agent as its owner
    newDsm = await deployDsm(topUpDepositor.address);
    await newDsm.setOwner(agent.address);

    const topUpGateway: AccessControlEnumerable__Harness = await ethers.deployContract(
      "AccessControlEnumerable__Harness",
    );
    await topUpGateway.grantRole(streccak("TOP_UP_ROLE"), topUpDepositor.address);

    config = await ethers.deployContract("SRPhase2UpgradeConfig__MockForPreUpgradeChecks", [
      agent.address,
      await stakingRouter.getAddress(),
      await oldDsm.getAddress(),
      await newDsm.getAddress(),
      topUpDepositor.address,
      await topUpGateway.getAddress(),
      // the old gateway: the DSM checks do not read it
      ZeroAddress,
    ]);
    checks = await ethers.deployContract("SRPhase2PreUpgradeChecks__Harness");
  });

  beforeEach(async () => (originalState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(originalState));

  it("passes when the new DSM is a copy of the old one", async () => {
    await expect(checks.harness__assertDepositSecurityModules(config)).not.to.be.reverted;
  });

  it("reverts while the old DSM is paused, so the switch does not lift the pause", async () => {
    await pauseByGuardian(oldDsm);

    await expect(checks.harness__assertDepositSecurityModules(config))
      .to.be.revertedWithCustomError(checks, "InvalidFlag")
      .withArgs(encodeBytes32String("old-dsm-paused"), await oldDsm.getAddress());

    await oldDsm.unpauseDeposits();
    await expect(checks.harness__assertDepositSecurityModules(config)).not.to.be.reverted;
  });

  it("passes while the new DSM is paused", async () => {
    await pauseByGuardian(newDsm);

    await expect(checks.harness__assertDepositSecurityModules(config)).not.to.be.reverted;
  });
});
