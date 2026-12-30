import { expect } from "chai";
import { concat, hexlify, id, randomBytes, ZeroAddress } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { ICircuitBreaker } from "typechain-types";

import {
  certainAddress,
  EIP8483_ADDRESS,
  ensureEIP8483PQRegistrationRequestContractPresent,
  ether,
  getAddress,
  impersonate,
  loadContract,
  readNetworkState,
  signPQRegistration,
  Sk,
} from "lib";
import { ProtocolContext } from "lib/protocol";
import {
  cmv2CreateOperatorWithKeys,
  cmv2EnsureDepositedOperatorKeys,
  csm0x02EnsureDepositedKeys,
  depositAndReportValidators,
} from "lib/protocol/helpers";
import { randomPubkeys, randomSignatures } from "lib/protocol/helpers/staking-module";

const STAKING_MODULE_ABI = [
  "function ACCOUNTING() view returns (address)",
  "function CREATE_NODE_OPERATOR_ROLE() view returns (bytes32)",
  "function getRoleMemberCount(bytes32 role) view returns (uint256)",
  "function getNodeOperatorsCount() view returns (uint256)",
  "function getNodeOperatorOwner(uint256 nodeOperatorId) view returns (address)",
  "function getSigningKeys(uint256 nodeOperatorId, uint256 startIndex, uint256 keysCount) view returns (bytes)",
  "function getNodeOperatorSummary(uint256 nodeOperatorId) view returns (uint256, uint256, uint256, uint256, uint256, uint256, uint256 totalDepositedValidators, uint256)",
  "function DEFAULT_ADMIN_ROLE() view returns (bytes32)",
  "function PAUSE_ROLE() view returns (bytes32)",
  "function RESUME_ROLE() view returns (bytes32)",
  "function getRoleMember(bytes32 role, uint256 index) view returns (address)",
  "function grantRole(bytes32 role, address account)",
  "function revokeRole(bytes32 role, address account)",
  "function pauseFor(uint256 duration)",
  "function resume()",
  "function isPaused() view returns (bool)",
];

const PERMISSIONLESS_GATE_ABI = [
  "function MODULE() view returns (address)",
  "function CURVE_ID() view returns (uint256)",
  "function addNodeOperatorETH(uint256 keysCount, bytes publicKeys, bytes signatures, (address managerAddress, address rewardAddress, bool extendedManagerPermissions) managementProperties, address referrer) payable returns (uint256)",
];

export type OperatorKey = { operatorId: bigint; keyIndex: bigint };

export const getStakingModule = (ctx: ProtocolContext, moduleName: string) => {
  const module = ctx.modules.all.find(({ name }) => name === moduleName);
  if (!module) throw new Error(`${moduleName} is not registered in StakingRouter`);
  return new ethers.Contract(module.stakingModuleAddress, STAKING_MODULE_ABI, ethers.provider);
};

// On mainnet both Community Staking modules are paused, and a paused module accepts neither new operators nor pauseFor
export const ensureStakingModuleResumed = async (ctx: ProtocolContext, moduleName: string) => {
  const module = getStakingModule(ctx, moduleName);
  if (!(await module.isPaused())) return;

  const admin = await impersonate(await module.getRoleMember(await module.DEFAULT_ADMIN_ROLE(), 0), ether("100"));
  const asAdmin = module.connect(admin) as typeof module;
  const resumeRole = await module.RESUME_ROLE();
  await asAdmin.grantRole(resumeRole, admin.address);
  await asAdmin.resume();
  await asAdmin.revokeRole(resumeRole, admin.address);
  expect(await module.isPaused()).to.be.false;
};

const findPermissionlessGate = async (ctx: ProtocolContext, moduleName: string) => {
  const module = getStakingModule(ctx, moduleName);
  const moduleAddress = await module.getAddress();
  const role = await module.CREATE_NODE_OPERATOR_ROLE();
  const holdersCount: bigint = await module.getRoleMemberCount(role);

  for (let i = 0n; i < holdersCount; i++) {
    const gate = new ethers.Contract(await module.getRoleMember(role, i), PERMISSIONLESS_GATE_ABI, ethers.provider);
    try {
      const [gateModule] = await Promise.all([gate.MODULE(), gate.CURVE_ID()]);
      if (gateModule.toLowerCase() === moduleAddress.toLowerCase()) return gate;
    } catch {
      // Other CREATE_NODE_OPERATOR_ROLE holders need not be permissionless gates
    }
  }

  throw new Error(`No PermissionlessGate found for ${moduleName}`);
};

// Creates a node operator of a CSM instance with one key, which stays undeposited
const csmAddUndepositedKey = async (ctx: ProtocolContext, moduleName: string): Promise<OperatorKey> => {
  const module = getStakingModule(ctx, moduleName);
  const gate = await findPermissionlessGate(ctx, moduleName);
  const accounting = new ethers.Contract(
    await module.ACCOUNTING(),
    ["function getBondAmountByKeysCount(uint256 keysCount, uint256 curveId) view returns (uint256)"],
    ethers.provider,
  );
  const bond = await accounting.getBondAmountByKeysCount(1n, await gate.CURVE_ID());
  const operatorId: bigint = await module.getNodeOperatorsCount();
  const member = await impersonate(certainAddress(`pq:${moduleName}:operator:${operatorId}`), bond + ether("10"));
  await (gate.connect(member) as typeof gate).addNodeOperatorETH(
    1n,
    randomPubkeys(1),
    randomSignatures(1),
    { managerAddress: ethers.ZeroAddress, rewardAddress: ethers.ZeroAddress, extendedManagerPermissions: false },
    ethers.ZeroAddress,
    { value: bond },
  );
  expect(await module.getNodeOperatorsCount()).to.equal(operatorId + 1n);

  return { operatorId, keyIndex: 0n };
};

const findDepositedKey = async (module: ReturnType<typeof getStakingModule>): Promise<OperatorKey | undefined> => {
  const operatorsCount: bigint = await module.getNodeOperatorsCount();
  for (let operatorId = 0n; operatorId < operatorsCount; operatorId++) {
    const { totalDepositedValidators } = await module.getNodeOperatorSummary(operatorId);
    if (totalDepositedValidators > 0n) return { operatorId, keyIndex: totalDepositedValidators - 1n };
  }
};

const csmEnsureDepositedKey = async (ctx: ProtocolContext): Promise<OperatorKey> => {
  const module = getStakingModule(ctx, "Community Staking");
  const depositedKey = await findDepositedKey(module);
  if (depositedKey) return depositedKey;

  await csmAddUndepositedKey(ctx, "Community Staking");
  await depositAndReportValidators(ctx, ctx.modules.csm!.id, 1n);

  // The deposit goes to the first key in the queue, which can belong to another operator
  const newDepositedKey = await findDepositedKey(module);
  if (!newDepositedKey) throw new Error("CSM has no deposited key after a deposit");
  return newDepositedKey;
};

export const PQ_REGISTRATION_ADAPTERS = [
  {
    contract: "pqRegistrationAdapterCSM",
    moduleName: "Community Staking",
    sweepThreshold: 32,
    ensureDepositedKey: csmEnsureDepositedKey,
    addUndepositedKey: (ctx: ProtocolContext) => csmAddUndepositedKey(ctx, "Community Staking"),
  },
  {
    contract: "pqRegistrationAdapterCSM0x02",
    moduleName: "Community Staking 0x02",
    sweepThreshold: 2048,
    ensureDepositedKey: async (ctx: ProtocolContext): Promise<OperatorKey> => {
      const { operatorIds, keyIndices } = await csm0x02EnsureDepositedKeys(ctx, 1n);
      return { operatorId: operatorIds[0], keyIndex: keyIndices[0] };
    },
    addUndepositedKey: (ctx: ProtocolContext) => csmAddUndepositedKey(ctx, "Community Staking 0x02"),
  },
  {
    contract: "pqRegistrationAdapterCM",
    moduleName: "curated-onchain-v2",
    sweepThreshold: 8192,
    ensureDepositedKey: async (ctx: ProtocolContext): Promise<OperatorKey> => {
      const { operatorId, keyIndices } = await cmv2EnsureDepositedOperatorKeys(ctx, 1n);
      return { operatorId, keyIndex: keyIndices[0] };
    },
    addUndepositedKey: async (ctx: ProtocolContext): Promise<OperatorKey> => {
      const { operatorId, keyIndices } = await cmv2CreateOperatorWithKeys(ctx, {
        name: "pq-undeposited-key",
        keysCount: 1n,
      });
      return { operatorId, keyIndex: keyIndices[0] };
    },
  },
] as const;

// About 2 s per signature
export const signRegistration = async (blsPubkey: string) => {
  const { chainId } = await ethers.provider.getNetwork();
  const { xmssPubkey, signature } = signPQRegistration(chainId, blsPubkey, id(blsPubkey));
  // Signing blocks the event loop: let the HTTP client notice the sockets that the node closed meanwhile
  await new Promise((resolve) => setTimeout(resolve, 100));
  return { pqData: concat([xmssPubkey, hexlify(randomBytes(40))]), signature };
};

// Scratch deployments have no Curated Module Committee, the Agent stands in for it
export const getCommittee = async (ctx: ProtocolContext): Promise<string> => {
  if (ctx.isScratch) return (await ctx.getSigner("agent")).address;

  const { consolidationMigrator } = ctx.contracts;
  const members = await consolidationMigrator.getRoleMembers(await consolidationMigrator.DISALLOW_PAIR_ROLE());
  expect(members, "DISALLOW_PAIR_ROLE holders of ConsolidationMigrator").to.have.lengthOf(1);
  return members[0];
};

// The CircuitBreaker committee of the gateway is the pauser that CircuitBreaker holds for it
export const getCircuitBreakerCommittee = async (ctx: ProtocolContext): Promise<string> => {
  const circuitBreaker = await loadContract<ICircuitBreaker>(
    "ICircuitBreaker",
    getAddress(Sk.circuitBreaker, readNetworkState()),
  );
  return circuitBreaker.getPauser(ctx.contracts.pqRequestGateway!.address);
};

// The setter sets the address of the registration contract after the upgrade vote, so a fork can have none yet
export const ensurePQRegistrationRequest = async (ctx: ProtocolContext) => {
  await ensureEIP8483PQRegistrationRequestContractPresent();

  const { withdrawalVault } = ctx.contracts;
  if ((await withdrawalVault.getPQRegistrationRequest()) !== ZeroAddress) return;

  const setter = await impersonate(await withdrawalVault.PQ_REGISTRATION_REQUEST_SETTER(), ether("100"));
  await withdrawalVault.connect(setter).setPQRegistrationRequest(EIP8483_ADDRESS);
};

export const getRoleSigner = async (
  contract: { getRoleMember: (role: string, index: number) => Promise<string> },
  role: string,
): Promise<HardhatEthersSigner> => impersonate(await contract.getRoleMember(role, 0), ether("100"));
