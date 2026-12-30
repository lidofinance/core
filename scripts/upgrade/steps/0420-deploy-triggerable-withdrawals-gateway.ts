import { readUpgradeParameters } from "scripts/utils/upgrade";

import {
  TriggerableWithdrawalsGateway,
  TriggerableWithdrawalsGateway__factory,
  WithdrawalVault,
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
  logArgs,
  logConfirmReview,
  logScriptHeader,
  logStartReview,
  makeTx,
  readNetworkState,
  Sk,
} from "lib";

/**
 * Deploys the TriggerableWithdrawalsGateway that gives withdrawal requests to the Curated Module Committee,
 * and the WithdrawalVault implementation that accepts it instead of the previous gateway.
 *
 * @dev Runs after the LIP-46 deployment: all other vault immutables are copied from the LIP-46 implementation
 *      in the state file, which may be not enacted yet. The live vault cannot answer for them until then.
 */
export async function main() {
  const state = readNetworkState();
  const parameters = readUpgradeParameters();
  const deployer = (await getDeployerSigner()).address;

  await logScriptHeader("Deploy TriggerableWithdrawalsGateway and WithdrawalVault v5", deployer);

  const agentAddress = getAddress(Sk.appAgent, state);
  const circuitBreakerAddress = getAddress(Sk.circuitBreaker, state);
  const resealManagerAddress = getAddress(Sk.resealManager, state);
  const committee = parameters.consolidationMigrator.consolidationCommittee;
  if (!committee) throw new Error("consolidationMigrator.consolidationCommittee is not set in the upgrade parameters");

  const lip46Vault = await loadContract<WithdrawalVault>(
    "WithdrawalVault",
    state[Sk.withdrawalVault].implementation.address,
  );
  const [lido, treasury, consolidationGateway, pqRequestGateway, pqRegistrationRequestSetter] = await Promise.all([
    lip46Vault.LIDO(),
    lip46Vault.TREASURY(),
    lip46Vault.CONSOLIDATION_GATEWAY(),
    lip46Vault.PQ_REQUEST_GATEWAY(),
    lip46Vault.PQ_REGISTRATION_REQUEST_SETTER(),
  ]);
  const [withdrawalRequest, consolidationRequest] = await Promise.all([
    lip46Vault.WITHDRAWAL_REQUEST(),
    lip46Vault.CONSOLIDATION_REQUEST(),
  ]);

  const gatewayConstructorArgs: ConstructorArgs<TriggerableWithdrawalsGateway__factory> = [
    deployer,
    getAddress(Sk.lidoLocator, state),
  ];

  logStartReview();
  await logArgs("TriggerableWithdrawalsGateway", gatewayConstructorArgs);
  await logConfirmReview();

  const { address: gatewayAddress } = await deployWithoutProxy(
    Sk.triggerableWithdrawalsGateway,
    "TriggerableWithdrawalsGateway",
    deployer,
    gatewayConstructorArgs,
  );
  const gateway = await loadContract<TriggerableWithdrawalsGateway>("TriggerableWithdrawalsGateway", gatewayAddress);

  // A consumer without limits cannot submit requests, so this also makes the committee the only caller
  const limitManagerRole = await gateway.TW_EXIT_LIMIT_MANAGER_ROLE();
  const { pwr, fwr } = parameters.triggerableWithdrawalsGateway.committeeLimits;
  await makeTx(gateway, "grantRole", [limitManagerRole, deployer], { from: deployer });
  await makeTx(gateway, "setConsumerLimits", [committee, pwr, fwr], { from: deployer });

  await makeTx(gateway, "grantRole", [await gateway.PAUSE_ROLE(), circuitBreakerAddress], { from: deployer });
  await makeTx(gateway, "grantRole", [await gateway.PAUSE_ROLE(), resealManagerAddress], { from: deployer });
  await makeTx(gateway, "grantRole", [await gateway.RESUME_ROLE(), resealManagerAddress], { from: deployer });
  await makeTx(gateway, "grantRole", [limitManagerRole, agentAddress], { from: deployer });
  await makeTx(gateway, "renounceRole", [limitManagerRole, deployer], { from: deployer });
  await makeTx(gateway, "grantRole", [DEFAULT_ADMIN_ROLE, agentAddress], { from: deployer });
  await makeTx(gateway, "renounceRole", [DEFAULT_ADMIN_ROLE, deployer], { from: deployer });

  const withdrawalVaultConstructorArgs: ConstructorArgs<WithdrawalVault__factory> = [
    lido,
    treasury,
    gatewayAddress,
    consolidationGateway,
    pqRequestGateway,
    pqRegistrationRequestSetter,
    withdrawalRequest,
    consolidationRequest,
  ];

  logStartReview();
  await logArgs("WithdrawalVault", withdrawalVaultConstructorArgs);
  await logConfirmReview();

  await deployImplementation(Sk.withdrawalVault, "WithdrawalVault", deployer, withdrawalVaultConstructorArgs);
}
