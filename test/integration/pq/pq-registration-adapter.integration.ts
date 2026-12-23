import { expect } from "chai";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { PQRegistrationAdapter } from "typechain-types";

import { ensureEIP8483PQRegistrationRequestContractPresent, ether, impersonate, readPQRegistrationRequests } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import { LoadedContract } from "lib/protocol/types";

import { Snapshot } from "test/suite";

import { getRoleSigner, getStakingModule, PQ_ADAPTERS, signRegistration } from "./setup";

describe("Integration: PQ registration adapter", () => {
  let ctx: ProtocolContext;
  let globalSnapshot: string;

  before(async () => {
    ctx = await getProtocolContext();
    globalSnapshot = await Snapshot.take();
    // A fork has no EIP-8483 contract yet: provisioning places it on scratch deployments only
    await ensureEIP8483PQRegistrationRequestContractPresent();
  });

  after(async () => await Snapshot.restore(globalSnapshot));

  for (const { contract, moduleName, sweepThreshold, ensureDepositedKey } of PQ_ADAPTERS) {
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
        const deployed = ctx.contracts[contract];
        if (!deployed) return this.skip();
        adapter = deployed;
        suiteSnapshot = await Snapshot.take();

        module = getStakingModule(ctx, moduleName);
        ({ operatorId, keyIndex } = await ensureDepositedKey(ctx));
        blsPubkey = await module.getSigningKeys(operatorId, keyIndex, 1n);
        registration = { keyIndex, ...(await signRegistration(blsPubkey)) };

        owner = await impersonate(await module.getNodeOperatorOwner(operatorId), ether("100"));
      });

      after(async () => {
        if (suiteSnapshot) await Snapshot.restore(suiteSnapshot);
      });

      beforeEach(async () => (testSnapshot = await Snapshot.take()));

      afterEach(async () => await Snapshot.restore(testSnapshot));

      const register = () => adapter.connect(owner).registerPQMaterial(operatorId, [registration]);

      const queuedRecord = () => ({
        address: ctx.contracts.withdrawalVault.address.toLowerCase(),
        blsPubkey,
        pqData: registration.pqData,
        sweepThreshold,
      });

      it("queues the owner's registration of a deposited key with the vault as the source", async () => {
        await expect(register()).to.emit(adapter, "PQRegistrationRequested").withArgs(operatorId, keyIndex);

        expect(await readPQRegistrationRequests()).to.deep.equal([queuedRecord()]);
      });

      it("queues a registration while the staking module is paused", async () => {
        const admin = await getRoleSigner(
          module as unknown as Parameters<typeof getRoleSigner>[0],
          await module.DEFAULT_ADMIN_ROLE(),
        );
        const asAdmin = module.connect(admin) as typeof module;
        await asAdmin.grantRole(await module.PAUSE_ROLE(), admin.address);
        await asAdmin.pauseFor(1000n);
        expect(await module.isPaused()).to.be.true;

        await register();

        expect(await readPQRegistrationRequests()).to.deep.equal([queuedRecord()]);
      });

      it("reverts on a key index that is not deposited", async () => {
        const { totalDepositedValidators } = await module.getNodeOperatorSummary(operatorId);

        await expect(
          adapter
            .connect(owner)
            .registerPQMaterial(operatorId, [{ ...registration, keyIndex: totalDepositedValidators }]),
        )
          .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
          .withArgs(operatorId, totalDepositedValidators);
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
