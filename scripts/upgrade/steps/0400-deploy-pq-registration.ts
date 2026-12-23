import { readUpgradeParameters } from "scripts/utils/upgrade";

import {
  ConsolidationGateway,
  LidoLocator,
  PQConsolidationAdapter,
  PQConsolidationAdapter__factory,
  PQRegistrationAdapter,
  PQRegistrationAdapter__factory,
  PQRequestGateway,
  PQRequestGateway__factory,
  StakingRouter,
  WithdrawalVault__factory,
} from "typechain-types";

import {
  ConstructorArgs,
  DEFAULT_ADMIN_ROLE,
  deployImplementation,
  deployWithoutProxy,
  getAddress,
  getDeployerSigner,
  loadContract,
  LoadedContract,
  logArgs,
  logConfirmReview,
  logScriptHeader,
  logStartReview,
  makeTx,
  readNetworkState,
  Sk,
} from "lib";

const PQ_REGISTRATION_ADAPTERS = [
  { adapterKey: Sk.pqRegistrationAdapterCSM, moduleKey: Sk.sm_CSM, sweepThreshold: 32 },
  { adapterKey: Sk.pqRegistrationAdapterCSM0x02, moduleKey: Sk.sm_CSM0x02, sweepThreshold: 2048 },
  { adapterKey: Sk.pqRegistrationAdapterCM, moduleKey: Sk.sm_CM, sweepThreshold: 8192 },
];

export async function main() {
  const state = readNetworkState();
  const parameters = readUpgradeParameters();
  const deployer = (await getDeployerSigner()).address;

  await logScriptHeader("LIP-46 — Deploy PQ registration", deployer);

  const agentAddress = getAddress(Sk.appAgent, state);
  const committee = parameters.consolidationMigrator.consolidationCommittee;
  if (!committee) throw new Error("consolidationMigrator.consolidationCommittee is not set in the upgrade parameters");

  const locator = await loadContract<LidoLocator>("LidoLocator", getAddress(Sk.lidoLocator, state));

  // The new WithdrawalVault takes this gateway as an immutable, so it must be the Gloas one
  const consolidationGateway = await loadContract<ConsolidationGateway>(
    "ConsolidationGateway",
    await locator.consolidationGateway(),
  );
  const gatewayGloasSlot = await consolidationGateway.GLOAS_SLOT().catch((error) => {
    throw new Error(`Gloas is not enacted: GLOAS_SLOT() of ConsolidationGateway failed (${error})`);
  });
  const { gloasSlot } = parameters.consolidationGateway;
  if (gatewayGloasSlot !== BigInt(gloasSlot)) {
    throw new Error(
      `ConsolidationGateway has GLOAS_SLOT ${gatewayGloasSlot}, the upgrade parameters have ${gloasSlot}`,
    );
  }

  const stakingRouter = await loadContract<StakingRouter>("StakingRouter", await locator.stakingRouter());
  const modules = await stakingRouter.getStakingModules();
  const getModuleId = (moduleAddress: string) => {
    const stakingModule = modules.find((m) => m.stakingModuleAddress.toLowerCase() === moduleAddress.toLowerCase());
    if (!stakingModule) throw new Error(`Staking module ${moduleAddress} is not registered in StakingRouter`);
    return stakingModule.id;
  };

  const registrationAdapters = PQ_REGISTRATION_ADAPTERS.map(({ adapterKey, moduleKey, sweepThreshold }) => ({
    adapterKey,
    moduleAddress: getAddress(moduleKey, state),
    sweepThreshold,
  }));
  const targetModuleId = getModuleId(getAddress(Sk.sm_CM, state));
  const secondSourceModuleId = getModuleId(getAddress(Sk.appSimpleDvt, state));

  const gatewayConstructorArgs: ConstructorArgs<PQRequestGateway__factory> = [deployer, locator.address];

  logStartReview();
  await logArgs("PQRequestGateway", gatewayConstructorArgs);
  await logConfirmReview();

  const { address: gatewayAddress } = await deployWithoutProxy(
    Sk.pqRequestGateway,
    "PQRequestGateway",
    deployer,
    gatewayConstructorArgs,
  );
  const gateway = await loadContract<PQRequestGateway>("PQRequestGateway", gatewayAddress);

  const adapters = registrationAdapters.map(({ adapterKey, moduleAddress, sweepThreshold }) => {
    const constructorArgs: ConstructorArgs<PQRegistrationAdapter__factory> = [
      deployer,
      gatewayAddress,
      moduleAddress,
      sweepThreshold,
    ];
    return { adapterKey, constructorArgs };
  });

  const pqConsolidationAdapterConstructorArgs: ConstructorArgs<PQConsolidationAdapter__factory> = [
    deployer,
    stakingRouter.address,
    gatewayAddress,
    targetModuleId,
    secondSourceModuleId,
  ];

  logStartReview();
  for (const { constructorArgs } of adapters) await logArgs("PQRegistrationAdapter", constructorArgs);
  await logArgs("PQConsolidationAdapter", pqConsolidationAdapterConstructorArgs);
  await logConfirmReview();

  const grantRolesAndHandOver = async (
    contract: LoadedContract<PQRequestGateway | PQRegistrationAdapter | PQConsolidationAdapter>,
  ) => {
    await makeTx(contract, "grantRole", [await contract.PAUSE_ROLE(), committee], { from: deployer });
    await makeTx(contract, "grantRole", [await contract.RESUME_ROLE(), agentAddress], { from: deployer });
    await makeTx(contract, "grantRole", [DEFAULT_ADMIN_ROLE, agentAddress], { from: deployer });
    await makeTx(contract, "renounceRole", [DEFAULT_ADMIN_ROLE, deployer], { from: deployer });
  };

  for (const { adapterKey, constructorArgs } of adapters) {
    const { address } = await deployWithoutProxy(adapterKey, "PQRegistrationAdapter", deployer, constructorArgs);
    const adapter = await loadContract<PQRegistrationAdapter>("PQRegistrationAdapter", address);

    await makeTx(gateway, "grantRole", [await gateway.ADD_PQ_REGISTRATION_REQUEST_ROLE(), address], { from: deployer });
    await grantRolesAndHandOver(adapter);
  }

  const { address } = await deployWithoutProxy(
    Sk.pqConsolidationAdapter,
    "PQConsolidationAdapter",
    deployer,
    pqConsolidationAdapterConstructorArgs,
  );
  const adapter = await loadContract<PQConsolidationAdapter>("PQConsolidationAdapter", address);

  await makeTx(gateway, "grantRole", [await gateway.ADD_PQ_CONSOLIDATION_REQUEST_ROLE(), address], {
    from: deployer,
  });
  await makeTx(adapter, "grantRole", [await adapter.REGISTER_PQ_CONSOLIDATION_ROLE(), committee], {
    from: deployer,
  });
  await grantRolesAndHandOver(adapter);

  // After the adapters: granting their roles on the gateway needs the deployer to be its admin
  await grantRolesAndHandOver(gateway);

  const withdrawalVaultConstructorArgs: ConstructorArgs<WithdrawalVault__factory> = [
    await locator.lido(),
    await locator.treasury(),
    await locator.triggerableWithdrawalsGateway(),
    await locator.consolidationGateway(),
    parameters.withdrawalVault.withdrawalRequestContract,
    parameters.withdrawalVault.consolidationRequestContract,
    gatewayAddress,
    parameters.withdrawalVault.pqRegistrationRequestContract,
  ];

  logStartReview();
  await logArgs("WithdrawalVault", withdrawalVaultConstructorArgs);
  await logConfirmReview();

  await deployImplementation(Sk.withdrawalVault, "WithdrawalVault", deployer, withdrawalVaultConstructorArgs);
}
