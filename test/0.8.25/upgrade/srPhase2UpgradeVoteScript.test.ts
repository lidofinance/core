import { expect } from "chai";
import { AbiCoder, dataSlice, getAddress, id, Interface, ParamType, ZeroAddress } from "ethers";
import { ethers } from "hardhat";
import { encodeCallScript } from "scripts/utils/omnibus";

import {
  SRPhase2StakingModulesUpgrade,
  SRPhase2StakingModulesUpgrade__factory,
  SRPhase2UpgradeConfig__factory,
  SRPhase2UpgradeTemplate,
  SRPhase2UpgradeVoteScript,
} from "typechain-types";

import { certainAddress } from "lib";

const FAR_FUTURE = 4_000_000_000n;
const FORWARD = new Interface(["function forward(bytes script)"]);

// Every address of the vote is unique and named after its field, so a swapped argument changes the calldata
const fill = (inputs: readonly ParamType[], prefix: string, values: Record<string, unknown>) =>
  Object.fromEntries(
    inputs.map(({ name, type }) => [name, values[name] ?? (type === "address" ? certainAddress(prefix + name) : 1n)]),
  );

describe("SRPhase2UpgradeVoteScript.sol", () => {
  let modules: SRPhase2StakingModulesUpgrade;
  let template: SRPhase2UpgradeTemplate;
  let voteScript: SRPhase2UpgradeVoteScript;

  const agent = certainAddress("core:agent");
  const names = ["csm", "csm0x02", "cmv2"];
  const limit = { maxLimit: 0n, limitPerFrame: 0n, frameDurationInSec: 0n };

  const moduleParams = (values: Record<string, unknown> = {}) => {
    const [, upgrades, metaRegistry] = SRPhase2StakingModulesUpgrade__factory.createInterface().deploy.inputs;
    return [
      names.map((name) => fill(upgrades.arrayChildren!.components!, `${name}:`, values)),
      fill(metaRegistry.components!, "registry:", {}),
    ];
  };

  const deployModules = async (values: Record<string, unknown> = {}) =>
    ethers.deployContract("SRPhase2StakingModulesUpgrade", [agent, ...moduleParams(values)] as never);

  before(async () => {
    const { chainId } = await ethers.provider.getNetwork();
    const [params] = SRPhase2UpgradeConfig__factory.createInterface().deploy.inputs;
    const bus = certainAddress("core:triggerableWithdrawalsBus");
    const pwrLimit = { maxLimit: 6400n * 10n ** 9n, limitPerFrame: 1n, frameDurationInSec: 1n };
    const config = fill(params.components!, "core:", {
      chainId,
      maxBalanceWithdrawalRequestedPerReportInEth: 6400n,
      exitIterationChunk: "0x20",
      gatewayConsumers: [
        { consumer: bus, pwrLimit, fwrLimit: limit },
        ...names.map((name) => ({ consumer: certainAddress(`${name}:newEjector`), pwrLimit: limit, fwrLimit: limit })),
      ],
    });

    modules = await deployModules();
    const checks = await ethers.deployContract("SRPhase2StakingModulesChecks", [modules]);
    const unused = certainAddress("checks");
    template = await ethers.deployContract("SRPhase2UpgradeTemplate", [
      config as never,
      unused,
      unused,
      checks,
      FAR_FUTURE,
    ]);
    voteScript = await ethers.deployContract("SRPhase2UpgradeVoteScript", [
      {
        upgradeTemplate: template,
        timeConstraints: certainAddress("core:timeConstraints"),
        enabledDaySpanStart: 50400,
        enabledDaySpanEnd: 59400,
      },
    ]);
  });

  it("packs exactly the listed Agent actions into the forward calls, numbered by call and position", async () => {
    const raw = await voteScript.getVoteItemsRaw();
    const calls = await voteScript.getVoteItems();
    const actionsByCall = [22, 16, 21, 21, 23];
    expect(calls.length).to.equal(actionsByCall.length + 4);

    let offset = 0;
    for (const [i, count] of actionsByCall.entries()) {
      const actions = raw.slice(offset, (offset += count));
      actions.forEach(({ description }, j) => expect(description).to.match(new RegExp(`^1\\.${i + 1}\\.${j + 1}\\. `)));

      const script = encodeCallScript(actions.map(({ call }) => ({ to: call.to, data: call.data })));
      expect(calls[i].call.to).to.equal(agent);
      expect(calls[i].call.data).to.equal(FORWARD.encodeFunctionData("forward", [script]));
    }
    expect(offset).to.equal(raw.length);
    calls.forEach(({ description }, i) => expect(description).to.match(new RegExp(`^1\\.${i + 1}\\. `)));
  });

  it("starts the upgrade first and finishes it after the tiebreaker blockers", async () => {
    const [first] = await voteScript.getVoteItemsRaw();
    expect(first.call.to).to.equal(await template.getAddress());
    expect(first.call.data).to.equal(template.interface.encodeFunctionData("startUpgrade"));

    const calls = await voteScript.getVoteItems();
    const dualGovernance = certainAddress("core:dualGovernance");
    expect(calls.slice(5, 7).map(({ call }) => call.to)).to.deep.equal([dualGovernance, dualGovernance]);
    const finish = { to: await template.getAddress(), data: template.interface.encodeFunctionData("finishUpgrade") };
    expect(calls[7].call.data).to.equal(FORWARD.encodeFunctionData("forward", [encodeCallScript([finish])]));
    expect(calls[8].call.to).to.equal(certainAddress("core:timeConstraints"));
  });

  it("numbers the Aragon Voting items from 2, after the proposal submission", async () => {
    const items = await voteScript.getVotingVoteItems();
    expect(items.map(({ description }) => description)).to.deep.equal([
      "2. Remove the CuratedSubmitExitRequestHashes factory from Easy Track",
      "3. Remove the SDVTSubmitExitRequestHashes factory from Easy Track",
    ]);
  });

  context("staking modules", () => {
    const REPORTER_ROLE = id("REPORT_SLASHED_WITHDRAWN_VALIDATORS_ROLE");
    const targetsOf = (items: { call: { to: string } }[]) => items.map(({ call }) => call.to);

    it("upgrades the MetaRegistry before CMv2, and only there", async () => {
      const registry = certainAddress("registry:metaRegistry");
      for (const index of [0n, 1n]) expect(targetsOf(await modules.getVoteItems(index))).not.to.include(registry);

      const targets = targetsOf(await modules.getVoteItems(2n));
      const module = certainAddress("cmv2:module");
      expect(targets.indexOf(registry)).to.be.greaterThan(-1).and.lessThan(targets.indexOf(module));
      // the provider comes after the module upgrade
      expect(targets.lastIndexOf(registry)).to.equal(targets.length - 1);
    });

    it("moves the roles and the pauser from the old Verifier to the new one", async () => {
      const items = await modules.getVoteItems(0n);
      const text = items.map(({ description }) => description);
      const [oldOne, newOne] = ["the old CSM Verifier", "the new CSM Verifier"];
      for (const role of ["VERIFIER_ROLE", "REPORT_REGULAR_WITHDRAWN_VALIDATORS_ROLE"]) {
        const revoke = items[text.indexOf(`Revoke ${role} on the CSM module from ${oldOne}`)];
        const grant = items[text.indexOf(`Grant ${role} on the CSM module to ${newOne}`)];
        for (const [{ call }, holder] of [
          [revoke, "csm:oldVerifier"],
          [grant, "csm:newVerifier"],
        ] as const) {
          expect(call.to).to.equal(certainAddress("csm:module"));
          const [roleId, account] = AbiCoder.defaultAbiCoder().decode(["bytes32", "address"], dataSlice(call.data, 4));
          expect([roleId, getAddress(account)]).to.deep.equal([id(role), certainAddress(holder)]);
        }
      }
      expect(text).to.include(`Register the CircuitBreaker pauser for ${newOne}`);
      expect(text).to.include(`Unregister the CircuitBreaker pauser for ${oldOne}`);
    });

    it("revokes the slashed withdrawals role only if somebody holds it", async () => {
      const hasRevoke = (items: { call: { data: string } }[]) =>
        items.some(({ call }) => call.data.includes(REPORTER_ROLE.slice(2)));

      const withReporter = await modules.getVoteItems(1n);
      expect(hasRevoke(withReporter)).to.equal(true);

      const withoutReporter = await (await deployModules({ slashedWithdrawnReporter: ZeroAddress })).getVoteItems(1n);
      expect(hasRevoke(withoutReporter)).to.equal(false);
      expect(withoutReporter.length).to.equal(withReporter.length - 1);
    });
  });
});
