import { expect } from "chai";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { PQRegistrationAdapter } from "typechain-types";

import { ether, impersonate, readPQRegistrationRequests } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import { LoadedContract } from "lib/protocol/types";

import { Snapshot } from "test/suite";

import {
  ensurePQRegistrationRequest,
  ensureStakingModuleResumed,
  getStakingModule,
  PQ_REGISTRATION_ADAPTERS,
  signRegistration,
} from "./setup";

describe("Integration: PQ registration adapter", () => {
  let ctx: ProtocolContext;

  before(async () => (ctx = await getProtocolContext()));

  for (const {
    contract,
    moduleName,
    sweepThreshold,
    ensureDepositedKey,
    addUndepositedKey,
  } of PQ_REGISTRATION_ADAPTERS) {
    describe(moduleName, () => {
      let adapter: LoadedContract<PQRegistrationAdapter>;
      let module: ReturnType<typeof getStakingModule>;
      let owner: HardhatEthersSigner;

      let operatorId: bigint;
      let keyIndex: bigint;
      let blsPubkey: string;
      let registration: { keyIndex: bigint; pqData: string; signature: string };

      let suiteSnapshot: string;
      let testSnapshot: string;

      before(async function () {
        suiteSnapshot = await Snapshot.take();

        const deployed = ctx.contracts[contract];
        if (!deployed) return this.skip();
        adapter = deployed;
        // A fork has no EIP-8483 contract yet: provisioning places it on scratch deployments only
        await ensurePQRegistrationRequest(ctx);

        module = getStakingModule(ctx, moduleName);
        await ensureStakingModuleResumed(ctx, moduleName);
        ({ operatorId, keyIndex } = await ensureDepositedKey(ctx));
        blsPubkey = await module.getSigningKeys(operatorId, keyIndex, 1n);
        registration = { keyIndex, ...(await signRegistration(blsPubkey)) };

        owner = await impersonate(await module.getNodeOperatorOwner(operatorId), ether("100"));
      });

      after(async () => await Snapshot.restore(suiteSnapshot));

      beforeEach(async () => (testSnapshot = await Snapshot.take()));

      afterEach(async () => await Snapshot.restore(testSnapshot));

      it("queues the owner's registration of a deposited key, even while the staking module is paused", async () => {
        const admin = await impersonate(await module.getRoleMember(await module.DEFAULT_ADMIN_ROLE(), 0), ether("100"));
        const asAdmin = module.connect(admin) as typeof module;
        await asAdmin.grantRole(await module.PAUSE_ROLE(), admin.address);
        await asAdmin.pauseFor(1000n);
        expect(await module.isPaused()).to.be.true;

        await expect(adapter.connect(owner).registerPQMaterial(operatorId, [registration]))
          .to.emit(adapter, "PQRegistrationRequested")
          .withArgs(operatorId, keyIndex);

        expect(await readPQRegistrationRequests()).to.deep.equal([
          {
            address: ctx.contracts.withdrawalVault.address.toLowerCase(),
            blsPubkey,
            pqData: registration.pqData,
            sweepThreshold,
          },
        ]);
      });

      it("reverts with KeyNotDeposited for a key that is added but not deposited", async () => {
        const undeposited = await addUndepositedKey(ctx);
        const { totalDepositedValidators } = await module.getNodeOperatorSummary(undeposited.operatorId);
        expect(undeposited.keyIndex).to.equal(totalDepositedValidators);

        const undepositedPubkey = await module.getSigningKeys(undeposited.operatorId, undeposited.keyIndex, 1n);
        const undepositedRegistration = {
          keyIndex: undeposited.keyIndex,
          ...(await signRegistration(undepositedPubkey)),
        };
        const undepositedOwner = await impersonate(
          await module.getNodeOperatorOwner(undeposited.operatorId),
          ether("100"),
        );

        await expect(
          adapter.connect(undepositedOwner).registerPQMaterial(undeposited.operatorId, [undepositedRegistration]),
        )
          .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
          .withArgs(undeposited.operatorId, undeposited.keyIndex);
      });

      it("reverts with NodeOperatorDoesNotExist for a node operator that does not exist", async () => {
        const nonexistent: bigint = await module.getNodeOperatorsCount();

        await expect(
          adapter.connect(owner).registerPQMaterial(nonexistent, [registration]),
        ).to.be.revertedWithCustomError(adapter, "NodeOperatorDoesNotExist");
      });
    });
  }
});
