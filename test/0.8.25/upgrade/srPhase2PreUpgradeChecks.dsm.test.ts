import { expect } from "chai";
import { encodeBytes32String, Wallet, ZeroAddress } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { mine } from "@nomicfoundation/hardhat-network-helpers";

import {
  AccessControlEnumerable__Harness,
  DepositContract__MockForDepositSecurityModule,
  DepositSecurityModule,
  SRPhase2PreUpgradeChecks__Harness,
  SRPhase2UpgradeConfig__MockForPreUpgradeChecks,
  StakingRouter__MockForDepositSecurityModule,
} from "typechain-types";

import { DSMAttestMessage, streccak } from "lib";

import { Snapshot } from "test/suite";

const STAKING_MODULE_ID = 1;
const MIN_DEPOSIT_BLOCK_DISTANCE = 25;
const PAUSE_INTENT_VALIDITY_PERIOD_BLOCKS = 10;
const MAX_OPERATORS_PER_UNVETTING = 20;
const DEPOSIT_ROOT = "0xd151867719c94ad8458feaf491809f9bc8096c702a72747403ecaac30c179137";

// The DSM switch of the SR phase 2 vote: the new DepositSecurityModule starts its deposit clock at its deployment,
// so the pre-upgrade checks keep the vote from executing while the deposit interval of the old one runs.
describe("SRPhase2PreUpgradeChecks.sol: DepositSecurityModule switch", () => {
  let checks: SRPhase2PreUpgradeChecks__Harness;
  let config: SRPhase2UpgradeConfig__MockForPreUpgradeChecks;
  let oldDsm: DepositSecurityModule;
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

  // A seed deposit through the old DSM, signed by every guardian
  const depositThroughOldDsm = async () => {
    const block = (await ethers.provider.getBlock("latest"))!;
    const nonce = await stakingRouter.getStakingModuleNonce(STAKING_MODULE_ID);
    DSMAttestMessage.setMessagePrefix(await oldDsm.ATTEST_MESSAGE_PREFIX());
    const signatures = guardians.map((guardian) =>
      new DSMAttestMessage(guardian.address, block.number, block.hash!, DEPOSIT_ROOT, STAKING_MODULE_ID, nonce).sign(
        guardian.privateKey,
      ),
    );
    return oldDsm.depositBufferedEther(block.number, block.hash!, DEPOSIT_ROOT, STAKING_MODULE_ID, nonce, signatures);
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
    await stakingRouter.setStakingModuleMinDepositBlockDistance(MIN_DEPOSIT_BLOCK_DISTANCE);
    depositContract = await ethers.deployContract("DepositContract__MockForDepositSecurityModule");
    await depositContract.set_deposit_root(DEPOSIT_ROOT);

    oldDsm = await deployDsm(ZeroAddress);
    // The new DSM is a copy of the old one with the top-up depositor and the Agent as its owner
    const newDsm = await deployDsm(topUpDepositor.address);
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

    // Both DSMs set their deposit clock at deployment
    await mine(MIN_DEPOSIT_BLOCK_DISTANCE);
  });

  beforeEach(async () => (originalState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(originalState));

  it("passes when no deposit interval of the old DSM runs", async () => {
    await expect(checks.harness__assertDepositSecurityModules(config)).not.to.be.reverted;
  });

  it("reverts while the deposit interval of the old DSM runs and passes once it has run", async () => {
    await expect(depositThroughOldDsm()).not.to.be.reverted;

    // The old DSM tells when its interval ends; the check must revert in every block before that
    let blocksWaited = 0;
    while (!(await oldDsm.isMinDepositDistancePassed(STAKING_MODULE_ID))) {
      await expect(checks.harness__assertDepositSecurityModules(config))
        .to.be.revertedWithCustomError(checks, "InvalidFlag")
        .withArgs(encodeBytes32String("old-dsm-deposit-distance"), await oldDsm.getAddress());
      await mine(1);
      blocksWaited++;
    }
    expect(blocksWaited).to.be.greaterThan(0).and.to.be.at.most(MIN_DEPOSIT_BLOCK_DISTANCE);

    await expect(checks.harness__assertDepositSecurityModules(config)).not.to.be.reverted;
  });
});
