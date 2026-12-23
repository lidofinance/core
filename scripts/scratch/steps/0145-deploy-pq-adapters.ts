import { ethers } from "hardhat";

import { PQConsolidationAdapter, PQRegistrationAdapter, PQRequestGateway, StakingRouter } from "typechain-types";

import { loadContract, LoadedContract } from "lib/contract";
import { deployWithoutProxy, makeTx } from "lib/deploy";
import { readNetworkState, Sk } from "lib/state-file";

const PQ_REGISTRATION_ADAPTERS = [
  { adapterKey: Sk.pqRegistrationAdapterCSM, moduleKey: Sk.sm_CSM, sweepThreshold: 32 },
  { adapterKey: Sk.pqRegistrationAdapterCSM0x02, moduleKey: Sk.sm_CSM0x02, sweepThreshold: 2048 },
  { adapterKey: Sk.pqRegistrationAdapterCM, moduleKey: Sk.sm_CM, sweepThreshold: 8192 },
];

export async function main() {
  const deployer = (await ethers.provider.getSigner()).address;
  const state = readNetworkState({ deployer });

  const agent = state[Sk.appAgent].proxy.address;
  const gateway = await loadContract<PQRequestGateway>("PQRequestGateway", state[Sk.pqRequestGateway].address);

  const grantPauseRoles = async (
    contract: LoadedContract<PQRequestGateway | PQRegistrationAdapter | PQConsolidationAdapter>,
  ) => {
    await makeTx(contract, "grantRole", [await contract.PAUSE_ROLE(), agent], { from: deployer });
    await makeTx(contract, "grantRole", [await contract.RESUME_ROLE(), agent], { from: deployer });
  };

  await grantPauseRoles(gateway);

  for (const { adapterKey, moduleKey, sweepThreshold } of PQ_REGISTRATION_ADAPTERS) {
    const stakingModule = state[moduleKey]?.proxy?.address;
    if (!stakingModule) continue;

    const { address } = await deployWithoutProxy(adapterKey, "PQRegistrationAdapter", deployer, [
      deployer,
      gateway.address,
      stakingModule,
      sweepThreshold,
    ]);
    const adapter = await loadContract<PQRegistrationAdapter>("PQRegistrationAdapter", address);

    await makeTx(gateway, "grantRole", [await gateway.ADD_PQ_REGISTRATION_REQUEST_ROLE(), address], { from: deployer });
    await grantPauseRoles(adapter);
  }

  const curatedModule = state[Sk.sm_CM]?.proxy?.address;
  if (!curatedModule) return;

  const stakingRouter = await loadContract<StakingRouter>("StakingRouter", state[Sk.stakingRouter].proxy.address);
  const modules = await stakingRouter.getStakingModules();
  const getModuleId = (moduleAddress: string) => {
    const stakingModule = modules.find((m) => m.stakingModuleAddress === ethers.getAddress(moduleAddress));
    if (!stakingModule) throw new Error(`Staking module ${moduleAddress} is not registered in StakingRouter`);
    return stakingModule.id;
  };

  const { address } = await deployWithoutProxy(Sk.pqConsolidationAdapter, "PQConsolidationAdapter", deployer, [
    deployer,
    stakingRouter.address,
    gateway.address,
    getModuleId(curatedModule),
    getModuleId(state[Sk.appSimpleDvt].proxy.address),
  ]);
  const adapter = await loadContract<PQConsolidationAdapter>("PQConsolidationAdapter", address);

  await makeTx(gateway, "grantRole", [await gateway.ADD_PQ_CONSOLIDATION_REQUEST_ROLE(), address], { from: deployer });
  await grantPauseRoles(adapter);
  // Stands in for the Curated Module Committee, which scratch deployments do not have
  await makeTx(adapter, "grantRole", [await adapter.REGISTER_PQ_CONSOLIDATION_ROLE(), agent], { from: deployer });
}
