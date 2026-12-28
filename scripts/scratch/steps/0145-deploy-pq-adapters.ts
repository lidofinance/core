import { ethers } from "hardhat";

import { ICircuitBreaker, PQConsolidationAdapter, PQRegistrationAdapter, PQRequestGateway } from "typechain-types";

import { impersonate } from "lib/account";
import { loadContract, LoadedContract } from "lib/contract";
import { deployWithoutProxy, makeTx } from "lib/deploy";
import { log } from "lib/log";
import { isDevelopmentNode } from "lib/network";
import { readNetworkState, Sk } from "lib/state-file";
import { ether } from "lib/units";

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

  const circuitBreakerAddress = state[Sk.circuitBreaker]?.address;
  // Only the Agent registers pausers, and only a development node can impersonate it
  const circuitBreaker =
    circuitBreakerAddress && (await isDevelopmentNode())
      ? await loadContract<ICircuitBreaker>(
          "ICircuitBreaker",
          circuitBreakerAddress,
          await impersonate(agent, ether("1")),
        )
      : undefined;

  const grantPauseRoles = async (
    contract: LoadedContract<PQRequestGateway | PQRegistrationAdapter | PQConsolidationAdapter>,
  ) => {
    await makeTx(contract, "grantRole", [await contract.PAUSE_ROLE(), agent], { from: deployer });
    await makeTx(contract, "grantRole", [await contract.RESUME_ROLE(), agent], { from: deployer });
    if (!circuitBreakerAddress) return;
    await makeTx(contract, "grantRole", [await contract.PAUSE_ROLE(), circuitBreakerAddress], { from: deployer });
    if (circuitBreaker) {
      await makeTx(circuitBreaker, "registerPauser", [contract.address, agent], { from: agent });
    } else {
      log.warning(`The Agent has to register a CircuitBreaker pauser for ${contract.name} at ${contract.address}`);
    }
  };

  await grantPauseRoles(gateway);
  // Stands in for the CircuitBreaker committee, which scratch deployments do not have
  await makeTx(gateway, "grantRole", [await gateway.SHUTDOWN_ROLE(), agent], { from: deployer });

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

  const { address } = await deployWithoutProxy(Sk.pqConsolidationAdapter, "PQConsolidationAdapter", deployer, [
    deployer,
    gateway.address,
    curatedModule,
  ]);
  const adapter = await loadContract<PQConsolidationAdapter>("PQConsolidationAdapter", address);

  await makeTx(gateway, "grantRole", [await gateway.ADD_PQ_CONSOLIDATION_REQUEST_ROLE(), address], { from: deployer });
  await grantPauseRoles(adapter);
  // Stands in for the Curated Module Committee, which scratch deployments do not have
  await makeTx(adapter, "grantRole", [await adapter.REGISTER_PQ_CONSOLIDATION_ROLE(), agent], { from: deployer });
}
