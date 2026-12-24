import { expect } from "chai";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { PQRegistrationAdapter } from "typechain-types";

import { ensureEIP8483PQRegistrationRequestContractPresent, ether, impersonate, readPQRegistrationRequests } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import { LoadedContract } from "lib/protocol/types";

import { Snapshot } from "test/suite";

import { getStakingModule, PQ_REGISTRATION_ADAPTERS, signRegistration } from "./setup";

describe("Integration: PQ registration adapter", () => {
  let ctx: ProtocolContext;

  before(async () => (ctx = await getProtocolContext()));

  for (const { contract, moduleName, sweepThreshold, ensureDepositedKey } of PQ_REGISTRATION_ADAPTERS) {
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
        await ensureEIP8483PQRegistrationRequestContractPresent();

        module = getStakingModule(ctx, moduleName);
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

      it("reverts with NodeOperatorDoesNotExist for a node operator that does not exist", async () => {
        const nonexistent: bigint = await module.getNodeOperatorsCount();

        await expect(
          adapter.connect(owner).registerPQMaterial(nonexistent, [registration]),
        ).to.be.revertedWithCustomError(adapter, "NodeOperatorDoesNotExist");
      });
    });
  }
});
