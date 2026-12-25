import { ContractTransactionReceipt, ContractTransactionResponse } from "ethers";
import fs from "fs";
import { ethers } from "hardhat";
import { getMode } from "hardhat.helpers";

import * as toml from "@iarna/toml";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { IDualGovernance, ITimelock, TokenManager, UpgradeTemplate, UpgradeVoteScript, Voting } from "typechain-types";

import {
  advanceChainTime,
  bl,
  ConvertibleToString,
  ether,
  findEventsWithInterfaces,
  getCurrentBlockTimestamp,
  getGasUsage,
  getSignerOrImpersonate,
  impersonate,
  isContractDeployed,
  loadContract,
  LoadedContract,
  log,
  or,
  yl,
} from "lib";
import { UpgradeParameters, validateUpgradeParameters } from "lib/config-schemas";
import { getTxLink } from "lib/explorer";
import {
  DeploymentState,
  getAddress,
  getAddressValidated,
  readNetworkState,
  Sk,
  updateObjectInState,
} from "lib/state-file";

import { FUSAKA_TX_GAS_LIMIT, MAX_EXECUTION_GAS, ONE_HOUR } from "test/suite";

import { encodeCallScript, VoteItem } from "./omnibus";

const UPGRADE_PARAMETERS_FILE = process.env.UPGRADE_PARAMETERS_FILE;
const PROPOSAL_ID = BigInt(process.env.PROPOSAL_ID || "0");
const PROPOSAL_METADATA = process.env.PROPOSAL_METADATA || "proposal-metadata";
const VOTE_ID = BigInt(process.env.VOTE_ID || "0");
const VOTE_DESCRIPTION = process.env.VOTE_DESCRIPTION || "vote-description";
const VOTE_MODE = process.env.VOTE_MODE || "dg"; // DG mode by default

export { UpgradeParameters };

///
/// ---- Upgrade helpers ----
///
export function readUpgradeParameters(skipValidation: boolean = false): UpgradeParameters {
  const filePath = getUpgradeParametersFilePath();
  const rawData = fs.readFileSync(filePath, "utf8");
  const parsedData = toml.parse(rawData);

  if (skipValidation) {
    return parsedData as UpgradeParameters;
  }

  try {
    return validateUpgradeParameters(parsedData);
  } catch (error) {
    throw new Error(`Invalid upgrade parameters (${UPGRADE_PARAMETERS_FILE}): ${error}`);
  }
}

function getUpgradeParametersFilePath(): string {
  if (!UPGRADE_PARAMETERS_FILE) {
    throw new Error("UPGRADE_PARAMETERS_FILE is not set");
  }

  if (!fs.existsSync(UPGRADE_PARAMETERS_FILE)) {
    throw new Error(`Upgrade parameters file not found: ${UPGRADE_PARAMETERS_FILE}`);
  }

  return UPGRADE_PARAMETERS_FILE;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getLineEnding(content: string): string {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

// Locate the [section] body within the TOML file and split the file around it.
function _sliceTomlSection(content: string, sectionName: string, filePath: string) {
  const sectionHeaderRegex = new RegExp(`^\\s*\\[${escapeRegExp(sectionName)}\\]\\s*$`, "m");
  const sectionHeaderMatch = sectionHeaderRegex.exec(content);
  if (!sectionHeaderMatch) {
    throw new Error(`Section [${sectionName}] not found in ${filePath}`);
  }

  const sectionStart = sectionHeaderMatch.index + sectionHeaderMatch[0].length;
  const contentAfterSectionHeader = content.slice(sectionStart);
  const nextSectionMatch = /^\s*\[[^\]]+\]\s*$/m.exec(contentAfterSectionHeader);
  const sectionEnd = nextSectionMatch ? sectionStart + nextSectionMatch.index : content.length;

  return {
    beforeSection: content.slice(0, sectionStart),
    sectionContent: content.slice(sectionStart, sectionEnd),
    afterSection: content.slice(sectionEnd),
  };
}

// Replace (or append) a `paramKey = <rendered>` line within the given section content.
function _setTomlKeyLine(content: string, sectionContent: string, paramKey: string, rendered: string): string {
  const keyLineRegex = new RegExp(`^(\\s*${escapeRegExp(paramKey)}\\s*=\\s*).*$`, "m");

  if (keyLineRegex.test(sectionContent)) {
    return sectionContent.replace(keyLineRegex, `$1${rendered}`);
  }
  const lineEnding = getLineEnding(content);
  const separator = sectionContent.endsWith("\n") || sectionContent.endsWith("\r\n") ? "" : lineEnding;
  return `${sectionContent}${separator}${paramKey} = ${rendered}${lineEnding}`;
}

/**
 * Updates a single address key in a TOML section while preserving the rest of the file as-is.
 * If the key doesn't exist in the section, appends it at the end of the section.
 */
export function writeUpgradeParameterAddress(sectionName: string, paramKey: string, address: string): void {
  const filePath = getUpgradeParametersFilePath();
  const content = fs.readFileSync(filePath, "utf8");

  const { beforeSection, sectionContent, afterSection } = _sliceTomlSection(content, sectionName, filePath);
  const updatedSectionContent = _setTomlKeyLine(content, sectionContent, paramKey, `"${address}"`);

  const updatedContent = `${beforeSection}${updatedSectionContent}${afterSection}`;
  if (updatedContent !== content) {
    fs.writeFileSync(filePath, updatedContent, "utf8");
  }
}

/**
 * Updates an array-of-addresses key in a TOML section while preserving the rest of the file as-is.
 * Renders a multi-line TOML array. Appends the key if missing.
 */
export function writeUpgradeParameterAddresses(sectionName: string, paramKey: string, addresses: string[]): void {
  const filePath = getUpgradeParametersFilePath();
  const content = fs.readFileSync(filePath, "utf8");
  const lineEnding = getLineEnding(content);

  const rendered =
    addresses.length === 0
      ? "[]"
      : `[${lineEnding}${addresses.map((a) => `    "${a}",`).join(lineEnding)}${lineEnding}]`;

  const { beforeSection, sectionContent, afterSection } = _sliceTomlSection(content, sectionName, filePath);

  // Match the key and any existing multi-line array value so we replace the whole array.
  const arrayKeyRegex = new RegExp(`^(\\s*${escapeRegExp(paramKey)}\\s*=\\s*)\\[[^\\]]*\\]`, "m");
  let updatedSectionContent: string;
  if (arrayKeyRegex.test(sectionContent)) {
    updatedSectionContent = sectionContent.replace(arrayKeyRegex, `$1${rendered}`);
  } else {
    updatedSectionContent = _setTomlKeyLine(content, sectionContent, paramKey, rendered);
  }

  const updatedContent = `${beforeSection}${updatedSectionContent}${afterSection}`;
  if (updatedContent !== content) {
    fs.writeFileSync(filePath, updatedContent, "utf8");
  }
}

export const mockAragonVoting = async (state: DeploymentState) => {
  const defaultHolder = state[Sk.chainId] === 1 ? getAddress(Sk.appAgent, state) : process.env.DEPLOYER;
  const holderAddress = process.env.HOLDER || defaultHolder || "";
  const holder = await getSignerOrImpersonate(holderAddress, ether("100"));
  log("Starting mock Aragon voting...");

  let voteId = VOTE_ID;

  if (!voteId) {
    // try to get voteId from state
    voteId = state[Sk.upgradeVoteScript].voteState?.voteId;
  } else {
    log.warning("Using provided voteId:", voteId);
  }
  if (!voteId) {
    // create new vote
    const voteDescription = VOTE_DESCRIPTION;
    voteId = await newAragonVoting(state, holder, voteDescription);

    // save voteId in deployed state
    updateObjectInState(Sk.upgradeVoteScript, {
      voteState: {
        voteId,
        voteDescription,
      },
    });
  } else {
    log.warning("Using saved in state voteId:", voteId);
  }

  let receipt = await mockEnactAragonVoting(state, voteId, holder);

  if (VOTE_MODE === "dg") {
    const { dg } = await upgCtx(state);
    const proposalId = findEventsWithInterfaces(receipt, "ProposalSubmitted", [dg.interface])[0].args.proposalId;
    log.success("submitted proposalId:", proposalId);
    const agent = await impersonate(getAddress(Sk.appAgent, state), ether("100"));
    receipt = await mockEnactDGProposal(state, proposalId, agent);
  }
  const { template } = await aragonCtx(state);
  const event = findEventsWithInterfaces(receipt, "UpgradeFinished", [template.interface])[0];
  if (event) {
    log.success("Template UpgradeFinished event found in tx:", receipt.hash);
  }
};

async function newAragonVoting(
  state: DeploymentState,
  holder: HardhatEthersSigner,
  voteDescription: string,
): Promise<bigint> {
  const { tm, voting, voteScript } = await aragonCtx(state);
  let voteItems: VoteItem[] = [];
  let evmScriptNewVote;
  if (VOTE_MODE === "dg") {
    evmScriptNewVote = await voteScript.getNewVoteCallBytecode(VOTE_DESCRIPTION, PROPOSAL_METADATA);
  } else {
    log("Creating new vote (no DG):", voteDescription);
    if (VOTE_MODE !== "skipVotingItems") {
      const items = (await voteScript.getVotingVoteItems()) as VoteItem[];
      voteItems = voteItems.concat(items);
    }

    if (VOTE_MODE !== "skipDGItems") {
      const items = (await voteScript.getVoteItems()) as VoteItem[];
      voteItems = voteItems.concat(items);
    }
    log("items:");
    log(voteItems.map(({ description }) => description));
    const evmScript = encodeCallScript(voteItems.map(({ call }) => ({ to: call.to, data: call.data })));
    evmScriptNewVote = encodeCallScript([
      {
        to: voting.address,
        data: voting.interface.encodeFunctionData("newVote(bytes,string,bool,bool)", [
          evmScript,
          voteDescription,
          false,
          false,
        ]),
      },
    ]);
  }

  log("Forwarding evmScript via TokenManager to create a new vote...");
  const tx = await tm.connect(holder).forward(evmScriptNewVote);
  const receipt = await txWaitAndLog(tx);
  const voteId = findEventsWithInterfaces(receipt, "StartVote", [voting.interface])[0].args.voteId;
  log.success("New vote created. voteId:", voteId);
  return voteId;
}

async function mockEnactAragonVoting(state: DeploymentState, voteId: bigint, holder: HardhatEthersSigner) {
  const { voting } = await aragonCtx(state);

  const vote = await voting.getVote(voteId);

  if (!vote.startDate || vote.executed) {
    throw new Error(`VoteId ${voteId} does not exist or already executed`);
  }

  const voterState = await voting.getVoterState(voteId, holder);
  if (getMode() === "forking" && voterState !== 1n) {
    const [currentTime, voteTime, objectionPhaseTime] = await Promise.all([
      getCurrentBlockTimestamp(),
      voting.voteTime(),
      voting.objectionPhaseTime(),
    ]);
    const mainPhaseEnd = vote.startDate + voteTime - objectionPhaseTime;
    const nextBlockTime = currentTime + 1n;
    if (nextBlockTime >= mainPhaseEnd) {
      throw new Error(`VoteId ${voteId} is no longer in its main voting phase`);
    }
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(nextBlockTime)]);
  }

  if ((await voting.canVote(voteId, holder)) && voterState !== 1n) {
    log("Try to cast...");
    const voteTx = await voting.connect(holder).vote(voteId, true, true);
    await txWaitAndLog(voteTx);
    log.success("Cast “Yes” on voteId:", voteId);
  } else {
    log.warning("Can't cast voteId:", voteId);
  }

  if (getMode() === "forking") {
    const voteTime = await voting.voteTime();
    const endTime = vote.startDate + voteTime;
    const currentTime = await getCurrentBlockTimestamp();
    if (currentTime < endTime) {
      const timeToAdvance = endTime - currentTime + 60n;
      log.warning(`Advancing chain time by ${timeToAdvance} seconds to reach vote start time...`);
      await advanceChainTime(timeToAdvance);
    }
  }

  if (await voting.canExecute(voteId)) {
    log("Try to execute...");
    const execTx = await voting.connect(holder).executeVote(voteId);
    const receipt = await txWaitAndLog(execTx);
    log.success("executed voteId:", voteId);

    await checkExecutionGas(receipt);

    return receipt;
  } else {
    throw new Error(`VoteId ${voteId} is not ready for execution`);
  }
}

async function mockEnactDGProposal(state: DeploymentState, proposalId: bigint, executor: HardhatEthersSigner) {
  const [dg, timelock] = await Promise.all([
    loadContract<IDualGovernance>("IDualGovernance", getAddress(Sk.dgDualGovernance, state)),
    loadContract<ITimelock>("ITimelock", getAddress(Sk.dgEmergencyProtectedTimelock, state)),
  ]);

  const afterSubmitDelay = await timelock.getAfterSubmitDelay();
  const afterScheduleDelay = await timelock.getAfterScheduleDelay();

  let { status } = await timelock.getProposalDetails(proposalId);

  if (status < 1n || status > 2n) {
    throw new Error("Proposal not submitted or already executed");
  }

  if (status == 1n) {
    log("Proposal submitted, try for schedule...");
    let canSchedule = await timelock.canSchedule(proposalId);
    if (!canSchedule) {
      await advanceChainTime(afterSubmitDelay);
      canSchedule = await timelock.canSchedule(proposalId);
      if (!canSchedule) {
        throw new Error("Proposal can't be scheduled");
      }
    }

    const scheduleTx = await dg.connect(executor).scheduleProposal(proposalId);
    const scheduleReceipt = (await scheduleTx.wait())!;
    log.success("Proposal scheduled: gas used", scheduleReceipt.gasUsed);
    ({ status } = await timelock.getProposalDetails(proposalId));
  }

  if (status == 2n) {
    log("Proposal scheduled, try for execute...");
    let canExecute = await timelock.canExecute(proposalId);
    if (!canExecute) {
      await advanceChainTime(afterScheduleDelay);
      canExecute = await timelock.canExecute(proposalId);
      if (!canExecute) {
        throw new Error("Proposal can't be executed");
      }
    }

    let execTx: ContractTransactionResponse;
    let revertedDueToTimeConstraints: boolean = true;
    let attempts: number = 0;
    let lastError: unknown;

    while (revertedDueToTimeConstraints && attempts < 24) {
      try {
        execTx = await timelock.connect(executor).execute(proposalId);
        revertedDueToTimeConstraints = false;
      } catch (e: unknown) {
        if (!isContractRevert(e)) throw e;
        const reason = (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200);
        log(`Proposal ${proposalId} execution reverted, retrying one hour later: ${reason}`);
        await advanceChainTime(ONE_HOUR);
        attempts++;
        lastError = e;
      }
    }
    if (revertedDueToTimeConstraints) {
      log.error("Failed to execute proposal", proposalId);
      throw lastError;
    }
    // const execTx = await timelock.connect(executor).execute(proposalId);
    const receipt = await txWaitAndLog(execTx!);
    log.success("executed proposalId:", proposalId);

    await checkExecutionGas(receipt);
    return receipt;
  }

  throw new Error("Proposal not scheduled");
}

export async function mockDGAragonVoting(state: DeploymentState) {
  log("Starting mock DG Aragon voting...");

  let proposalId = PROPOSAL_ID;

  const agent = await impersonate(getAddress(Sk.appAgent, state), ether("100"));

  const { dg, voteScript } = await upgCtx(state);

  const proposers = await dg.getProposers();
  if (!proposers.length) {
    throw new Error("No proposer found in DualGovernance.");
  }
  const proposer = await impersonate(proposers[0].account, ether("100"));

  if (proposalId) {
    log.warning("Using provided proposal ID:", proposalId);
  } else {
    // const evmScript =   await script.getEVMScript(proposalMetadata);
    // console.log(evmScript);
    const dgItems = await voteScript.getVoteItems();
    const proposalMetadata = PROPOSAL_METADATA;
    const proposalCalls = dgItems.map(({ call: { to, data } }) => ({ target: to, value: 0n, payload: data }));
    log.info("Collect DG proposal", {
      callsCount: proposalCalls.length,
      metadata: proposalMetadata,
    });

    proposalId = (await dg
      .connect(proposer)
      .getFunction("submitProposal")
      .staticCall(proposalCalls, proposalMetadata)) as bigint;

    const submitTx = await dg.connect(proposer).submitProposal(proposalCalls, proposalMetadata);
    await log.txLink(submitTx.hash);
    const submitReceipt = (await submitTx.wait())!;
    log.success("Proposal submitted ID:", proposalId);
    log.success("Proposal submit gas used", submitReceipt.gasUsed);
    await checkExecutionGas(submitReceipt);
  }

  const receipt = await mockEnactDGProposal(state, proposalId, agent);
  const { template } = await aragonCtx(state);
  const event = findEventsWithInterfaces(receipt, "UpgradeFinished", [template.interface])[0];
  if (!event) {
    throw new Error("UpgradeFinished event not found");
  }
}

/// ----  helpers ----

type Ctx = {
  tm: LoadedContract<TokenManager>;
  dg: LoadedContract<IDualGovernance>;
  voting: LoadedContract<Voting>;
  template: LoadedContract<UpgradeTemplate>;
  voteScript: LoadedContract<UpgradeVoteScript>;
  timelock: LoadedContract<ITimelock>;
};

type AragonCtx = Pick<Ctx, "tm" | "voting" | "template" | "voteScript">;

let aragonCtxPromise: Promise<AragonCtx> | undefined;
let ctxPromise: Promise<Ctx> | undefined;

export const aragonCtx = (state: DeploymentState): Promise<AragonCtx> => {
  if (!aragonCtxPromise) {
    aragonCtxPromise = (async () => {
      try {
        const [tm, voting, template, voteScript] = await Promise.all([
          loadContract<TokenManager>("TokenManager", getAddress(Sk.appTokenManager, state)),
          loadContract<Voting>("Voting", getAddress(Sk.appVoting, state)),
          loadContract<UpgradeTemplate>("UpgradeTemplate", getAddress(Sk.upgradeTemplate, state)),
          loadContract<UpgradeVoteScript>("UpgradeVoteScript", getAddress(Sk.upgradeVoteScript, state)),
        ]);

        return { tm, voting, template, voteScript };
      } catch (error) {
        aragonCtxPromise = undefined;
        throw error;
      }
    })();
  }

  return aragonCtxPromise;
};

export const upgCtx = (state: DeploymentState): Promise<Ctx> => {
  if (!ctxPromise) {
    ctxPromise = (async () => {
      try {
        const [{ tm, voting, template, voteScript }, dg, timelock] = await Promise.all([
          aragonCtx(state),
          loadContract<IDualGovernance>("IDualGovernance", getAddress(Sk.dgDualGovernance, state)),
          loadContract<ITimelock>("ITimelock", getAddress(Sk.dgEmergencyProtectedTimelock, state)),
        ]);

        return {
          tm,
          dg,
          voting,
          template,
          voteScript,
          timelock,
        };
      } catch (error) {
        ctxPromise = undefined;
        throw error;
      }
    })();
  }

  return ctxPromise;
};

// The EIP-7825 cap bounds execution gas only; from Amsterdam the receipt also counts state gas (EIP-8037).
async function checkExecutionGas(receipt: ContractTransactionReceipt) {
  const { total, execution, state } = await getGasUsage(receipt);
  log.info("Gas usage", { Execution: execution, State: state ?? "not reported", Total: total });
  if (execution > MAX_EXECUTION_GAS) {
    throw new Error(
      `Execution gas ${execution} of ${receipt.hash} is above ${MAX_EXECUTION_GAS}, ` +
        `the margin below the EIP-7825 cap of ${FUSAKA_TX_GAS_LIMIT}`,
    );
  }
}

function errorText(error: unknown): string {
  const texts: string[] = [];
  const collect = (value: unknown, depth: number) => {
    if (depth > 4 || value === null || value === undefined) return;
    if (typeof value === "string") {
      texts.push(value);
    } else if (typeof value === "object") {
      for (const key of Object.getOwnPropertyNames(value)) {
        collect((value as Record<string, unknown>)[key], depth + 1);
      }
    }
  };
  collect(error, 0);
  return texts.join("\n");
}

// A contract revert can depend on the chain time: the Dual Governance TimeConstraints, or a post-upgrade check of an
// oracle frame. Running out of gas or a node error does not, so it is not worth a retry.
function isContractRevert(error: unknown): boolean {
  const text = errorText(error);
  if (/out of gas|gas required exceeds|gas cap|gas limit/i.test(text)) return false;
  return /revert/i.test(text);
}

export async function txWaitAndLog(tx: ContractTransactionResponse): Promise<ContractTransactionReceipt> {
  const receipt = await tx.wait();
  if (!receipt) {
    throw new Error(`Transaction ${tx.hash} did not return a receipt`);
  }

  const logData = Object.fromEntries(
    Object.entries({
      GasUsed: receipt.gasUsed,
      Link: await getTxLink(tx.hash),
    }).filter(([, v]) => v !== null),
  ) as Record<string, ConvertibleToString>;

  log.info("Transaction", logData);
  return receipt;
}

export async function checkArtifactDeployedAndLog(artifactName: Sk): Promise<boolean> {
  const state = readNetworkState();
  // check if contract object exists in deployed state but address set as empty string or zero address
  const address = getAddressValidated(artifactName, state);
  // check if contract not deployed yet
  const isDeployed = !!(address && (await isContractDeployed(address)));
  if (isDeployed) {
    log(yl(`Artifact <${or(artifactName)}> exists and deployed at [${bl(address)}], skipping...`));
  }
  return isDeployed;
}

// ITimelock.ProposalStatus.Executed (see contracts/upgrade/interfaces/ITimelock.sol)
const PROPOSAL_STATUS_EXECUTED = 3n;

type OmnibusVoteScript = {
  getVotingVoteItems(): Promise<unknown>;
  getVoteItems(): Promise<unknown>;
};

/**
 * Enacts an omnibus vote script on a fork: the Aragon items are executed directly from the Voting app,
 * and the Dual Governance items are submitted by the proposer as one proposal, then scheduled and executed
 * through the timelock in one transaction, as on-chain (an upgrade template checks that `startUpgrade` and
 * `finishUpgrade` run in the same transaction).
 * A non-zero `proposalId` enacts that DG proposal and skips the Aragon items; items of a vote or
 * proposal already enacted on-chain are skipped as well.
 */
export async function mockEnactOmnibus(
  state: DeploymentState,
  voteScript: OmnibusVoteScript,
  { voteId, proposalId }: { voteId: bigint; proposalId: bigint },
) {
  if (proposalId) {
    log.warning("Proposal id is set, skipping non-DG vote items:", proposalId);
  } else if (voteId && (await isVoteEnacted(state, voteId))) {
    log.warning("Vote already enacted, skipping non-DG vote items:", voteId);
  } else {
    const voteItems = (await voteScript.getVotingVoteItems()) as VoteItem[];
    const voting = await impersonate(getAddress(Sk.appVoting, state), ether("100"));
    await execVoteItems(voteItems, voting);
  }

  if (proposalId && (await isProposalEnacted(state, proposalId))) {
    log.warning("Proposal already enacted, skipping DG items:", proposalId);
    return;
  }

  const dg = await loadContract<IDualGovernance>("IDualGovernance", getAddress(Sk.dgDualGovernance, state));
  const proposers = await dg.getProposers();
  if (!proposers.length) throw new Error("No proposer found in DualGovernance.");
  const proposer = await impersonate(proposers[0].account, ether("100"));

  if (!proposalId) {
    const voteItemsDG = (await voteScript.getVoteItems()) as VoteItem[];
    const proposalCalls = voteItemsDG.map(({ call: { to, data } }) => ({ target: to, value: 0n, payload: data }));
    for (const item of voteItemsDG) log(`DG proposal item: ${or(item.description)}`);

    proposalId = (await dg
      .connect(proposer)
      .getFunction("submitProposal")
      .staticCall(proposalCalls, PROPOSAL_METADATA)) as bigint;
    const submitReceipt = await txWaitAndLog(
      await dg.connect(proposer).submitProposal(proposalCalls, PROPOSAL_METADATA),
    );
    log.success("Proposal submitted ID:", proposalId);
    // In the real vote this submit runs inside `executeVote`, which the mock does not send
    await checkExecutionGas(submitReceipt);
  }

  await mockEnactDGProposal(state, proposalId, proposer);
}

async function isVoteEnacted(state: DeploymentState, voteId: bigint): Promise<boolean> {
  const voting = await loadContract<Voting>("Voting", getAddress(Sk.appVoting, state));
  const { executed } = await voting.getVote(voteId);
  return executed;
}

async function isProposalEnacted(state: DeploymentState, proposalId: bigint): Promise<boolean> {
  const timelock = await loadContract<ITimelock>("ITimelock", getAddress(Sk.dgEmergencyProtectedTimelock, state));
  const { status } = await timelock.getProposalDetails(proposalId);
  return status === PROPOSAL_STATUS_EXECUTED;
}

async function execVoteItems(voteItems: VoteItem[], executor: HardhatEthersSigner) {
  for (const item of voteItems) {
    log(`Execute vote item: ${or(item.description)}`);
    // The node's gas estimate can fall short for the nested DG item
    const tx = await executor.sendTransaction({
      to: item.call.to,
      data: ethers.hexlify(item.call.data),
      value: 0n,
      gasLimit: FUSAKA_TX_GAS_LIMIT,
    });
    await tx.wait();
  }
}
