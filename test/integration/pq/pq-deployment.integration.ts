import { expect } from "chai";
import { ZeroHash } from "ethers";

import { EIP7002_ADDRESS, EIP7251_ADDRESS, EIP8483_ADDRESS, getDeployerSigner, toBool } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";

import { Snapshot } from "test/suite";

import { PQ_ADAPTERS } from "./setup";

describe("Integration: PQ registration deployment", () => {
  let ctx: ProtocolContext;
  let snapshot: string;

  before(async function () {
    ctx = await getProtocolContext();
    snapshot = await Snapshot.take();
    // Scratch runs, upgrade runs and a vault at version 4 come with the gateway, so its absence is a failure, not a skip
    const isGatewayExpected =
      ctx.isScratch || toBool(process.env.UPGRADE) || (await ctx.contracts.withdrawalVault.getContractVersion()) >= 4n;
    if (!isGatewayExpected && !ctx.contracts.pqRequestGateway) return this.skip();
    expect(ctx.contracts.pqRequestGateway, "PQRequestGateway is missing").to.not.be.undefined;
  });

  after(async () => await Snapshot.restore(snapshot));

  const getAdapters = () =>
    PQ_ADAPTERS.flatMap(({ contract, moduleName, sweepThreshold }) => {
      const adapter = ctx.contracts[contract];
      return adapter ? [{ adapter, moduleName, sweepThreshold }] : [];
    });

  it("sets all immutables of WithdrawalVault", async () => {
    const { locator, lido, withdrawalVault, pqRequestGateway } = ctx.contracts;

    expect(await withdrawalVault.LIDO()).to.equal(lido.address);
    expect(await withdrawalVault.TREASURY()).to.equal(await locator.treasury());
    expect(await withdrawalVault.TRIGGERABLE_WITHDRAWALS_GATEWAY()).to.equal(
      await locator.triggerableWithdrawalsGateway(),
    );
    expect(await withdrawalVault.CONSOLIDATION_GATEWAY()).to.equal(await locator.consolidationGateway());
    expect(await withdrawalVault.WITHDRAWAL_REQUEST()).to.equal(EIP7002_ADDRESS);
    expect(await withdrawalVault.CONSOLIDATION_REQUEST()).to.equal(EIP7251_ADDRESS);
    expect(await withdrawalVault.PQ_REQUEST_GATEWAY()).to.equal(pqRequestGateway!.address);
    expect(await withdrawalVault.PQ_REGISTRATION_REQUEST()).to.equal(EIP8483_ADDRESS);
  });

  it("binds the PQRequestGateway to the LidoLocator", async () => {
    expect(await ctx.contracts.pqRequestGateway!.LOCATOR()).to.equal(ctx.contracts.locator.address);
  });

  it("has WithdrawalVault at version 4, which cannot be finalized again", async () => {
    const { withdrawalVault } = ctx.contracts;

    expect(await withdrawalVault.getContractVersion()).to.equal(4n);
    await expect(withdrawalVault.finalizeUpgrade_v4())
      .to.be.revertedWithCustomError(withdrawalVault, "UnexpectedContractVersion")
      .withArgs(4n, 3n);
  });

  it("deploys one PQRegistrationAdapter per plugged module with its sweep threshold", async () => {
    for (const { contract, moduleName, sweepThreshold } of PQ_ADAPTERS) {
      const module = ctx.modules.all.find(({ name }) => name === moduleName);
      const adapter = ctx.contracts[contract];

      expect(!!adapter, moduleName).to.equal(!!module);
      if (!adapter) continue;

      expect(await adapter.PQ_REQUEST_GATEWAY()).to.equal(ctx.contracts.pqRequestGateway!.address);
      expect(await adapter.STAKING_MODULE()).to.equal(module!.stakingModuleAddress);
      expect(await adapter.SWEEP_THRESHOLD()).to.equal(sweepThreshold);
    }
  });

  it("deploys the PQConsolidationAdapter only with CMv2, bound to CMv2 and Simple DVT", async () => {
    const { pqConsolidationAdapter } = ctx.contracts;
    expect(!!pqConsolidationAdapter).to.equal(!!ctx.modules.cmv2);
    if (!pqConsolidationAdapter) return;

    expect(await pqConsolidationAdapter.PQ_REQUEST_GATEWAY()).to.equal(ctx.contracts.pqRequestGateway!.address);
    expect(await pqConsolidationAdapter.TARGET_MODULE_ID()).to.equal(ctx.modules.cmv2!.id);
    expect(await pqConsolidationAdapter.SECOND_SOURCE_MODULE_ID()).to.equal(ctx.modules.sdvt.id);
    expect(await pqConsolidationAdapter.TARGET_MODULE()).to.equal(ctx.modules.cmv2!.stakingModuleAddress);
    expect(await pqConsolidationAdapter.SECOND_SOURCE_MODULE()).to.equal(ctx.modules.sdvt.stakingModuleAddress);
  });

  it("gives every role to exactly its holders and none to the deployer", async () => {
    const gateway = ctx.contracts.pqRequestGateway!;
    const { consolidationMigrator, pqConsolidationAdapter } = ctx.contracts;
    const agent = (await ctx.getSigner("agent")).address;
    // Scratch deployments have no Curated Module Committee, the Agent stands in for it
    let committee = agent;
    if (!ctx.isScratch) {
      const members = await consolidationMigrator.getRoleMembers(await consolidationMigrator.DISALLOW_PAIR_ROLE());
      expect(members, "DISALLOW_PAIR_ROLE holders of ConsolidationMigrator").to.have.lengthOf(1);
      committee = members[0];
    }
    const deployer = (await getDeployerSigner()).address;
    const adapters = getAdapters().map(({ adapter }) => adapter);

    const roles = {
      admin: ZeroHash,
      pause: await gateway.PAUSE_ROLE(),
      resume: await gateway.RESUME_ROLE(),
      addRegistration: await gateway.ADD_PQ_REGISTRATION_REQUEST_ROLE(),
      addConsolidation: await gateway.ADD_PQ_CONSOLIDATION_REQUEST_ROLE(),
      registerPQConsolidation: await pqConsolidationAdapter?.REGISTER_PQ_CONSOLIDATION_ROLE(),
    };
    const pausableRoles = { admin: [agent], pause: [committee], resume: [agent] };

    const expected = [
      {
        contract: gateway,
        holders: {
          ...pausableRoles,
          addRegistration: adapters.map((adapter) => adapter.address),
          addConsolidation: pqConsolidationAdapter ? [pqConsolidationAdapter.address] : [],
        },
      },
      ...adapters.map((adapter) => ({ contract: adapter, holders: pausableRoles })),
      ...(pqConsolidationAdapter
        ? [{ contract: pqConsolidationAdapter, holders: { ...pausableRoles, registerPQConsolidation: [committee] } }]
        : []),
    ];

    for (const { contract, holders } of expected) {
      for (const [name, members] of Object.entries(holders)) {
        const role = roles[name as keyof typeof roles]!;
        expect([...(await contract.getRoleMembers(role))], `${name} of ${contract.address}`).to.have.members(members);
      }
      for (const role of Object.values(roles)) {
        if (role) expect(await contract.hasRole(role, deployer), `deployer on ${contract.address}`).to.be.false;
      }
    }
  });
});
