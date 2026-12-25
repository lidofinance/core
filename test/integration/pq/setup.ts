import { expect } from "chai";
import { concat, hexlify, id, randomBytes } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { certainAddress, ether, impersonate, signPQRegistration } from "lib";
import { ProtocolContext } from "lib/protocol";
import {
  cmv2EnsureDepositedOperatorKeys,
  csm0x02EnsureDepositedKeys,
  depositAndReportValidators,
} from "lib/protocol/helpers";
import { randomPubkeys, randomSignatures } from "lib/protocol/helpers/staking-module";
import { getSubAddress, readNetworkState, Sk } from "lib/state-file";

const STAKING_MODULE_ABI = [
  "function ACCOUNTING() view returns (address)",
  "function getNodeOperatorsCount() view returns (uint256)",
  "function getNodeOperatorOwner(uint256 nodeOperatorId) view returns (address)",
  "function getSigningKeys(uint256 nodeOperatorId, uint256 startIndex, uint256 keysCount) view returns (bytes)",
  "function getNodeOperatorSummary(uint256 nodeOperatorId) view returns (uint256, uint256, uint256, uint256, uint256, uint256, uint256 totalDepositedValidators, uint256)",
  "function DEFAULT_ADMIN_ROLE() view returns (bytes32)",
  "function PAUSE_ROLE() view returns (bytes32)",
  "function getRoleMember(bytes32 role, uint256 index) view returns (address)",
  "function grantRole(bytes32 role, address account)",
  "function pauseFor(uint256 duration)",
  "function isPaused() view returns (bool)",
];

const PERMISSIONLESS_GATE_ABI = [
  "function CURVE_ID() view returns (uint256)",
  "function addNodeOperatorETH(uint256 keysCount, bytes publicKeys, bytes signatures, (address managerAddress, address rewardAddress, bool extendedManagerPermissions) managementProperties, address referrer) payable returns (uint256)",
];

export type DepositedKey = { operatorId: bigint; keyIndex: bigint };

export const getStakingModule = (ctx: ProtocolContext, moduleName: string) => {
  const module = ctx.modules.all.find(({ name }) => name === moduleName);
  if (!module) throw new Error(`${moduleName} is not registered in StakingRouter`);
  return new ethers.Contract(module.stakingModuleAddress, STAKING_MODULE_ABI, ethers.provider);
};

const csmEnsureDepositedKey = async (ctx: ProtocolContext): Promise<DepositedKey> => {
  const module = getStakingModule(ctx, "Community Staking");
  const operatorsCount: bigint = await module.getNodeOperatorsCount();
  for (let operatorId = 0n; operatorId < operatorsCount; operatorId++) {
    const { totalDepositedValidators } = await module.getNodeOperatorSummary(operatorId);
    if (totalDepositedValidators > 0n) return { operatorId, keyIndex: totalDepositedValidators - 1n };
  }

  const gate = new ethers.Contract(
    getSubAddress(Sk.sm_CSM, "permissionlessGate", readNetworkState()),
    PERMISSIONLESS_GATE_ABI,
    ethers.provider,
  );
  const accounting = new ethers.Contract(
    await module.ACCOUNTING(),
    ["function getBondAmountByKeysCount(uint256 keysCount, uint256 curveId) view returns (uint256)"],
    ethers.provider,
  );
  const bond = await accounting.getBondAmountByKeysCount(1n, await gate.CURVE_ID());
  const member = await impersonate(certainAddress("pq:csm:operator"), bond + ether("10"));
  await (gate.connect(member) as typeof gate).addNodeOperatorETH(
    1n,
    randomPubkeys(1),
    randomSignatures(1),
    { managerAddress: ethers.ZeroAddress, rewardAddress: ethers.ZeroAddress, extendedManagerPermissions: false },
    ethers.ZeroAddress,
    { value: bond },
  );
  await depositAndReportValidators(ctx, ctx.modules.csm!.id, 1n);

  return { operatorId: operatorsCount, keyIndex: 0n };
};

export const PQ_REGISTRATION_ADAPTERS = [
  {
    contract: "pqRegistrationAdapterCSM",
    moduleName: "Community Staking",
    sweepThreshold: 32,
    ensureDepositedKey: csmEnsureDepositedKey,
  },
  {
    contract: "pqRegistrationAdapterCSM0x02",
    moduleName: "Community Staking 0x02",
    sweepThreshold: 2048,
    ensureDepositedKey: async (ctx: ProtocolContext): Promise<DepositedKey> => {
      const { operatorIds, keyIndices } = await csm0x02EnsureDepositedKeys(ctx, 1n);
      return { operatorId: operatorIds[0], keyIndex: keyIndices[0] };
    },
  },
  {
    contract: "pqRegistrationAdapterCM",
    moduleName: "curated-onchain-v2",
    sweepThreshold: 8192,
    ensureDepositedKey: async (ctx: ProtocolContext): Promise<DepositedKey> => {
      const { operatorId, keyIndices } = await cmv2EnsureDepositedOperatorKeys(ctx, 1n);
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

export const getRoleSigner = async (
  contract: { getRoleMember: (role: string, index: number) => Promise<string> },
  role: string,
): Promise<HardhatEthersSigner> => impersonate(await contract.getRoleMember(role, 0), ether("100"));
