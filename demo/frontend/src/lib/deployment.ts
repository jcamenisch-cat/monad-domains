import type { Address, Hex } from "viem";
import testnet from "../../../../deployments/testnet.json";

/** Mirrors `demo/operator/src/config.ts`: the addresses one demo deployment consists of. */
export interface DemoDomain {
  chainId: number;
  spoke: Address;
  viewingKey: Hex;
  startBlock: number;
  l1StartBlock?: number;
  l1Bridge: Address;
  domainBridge: Address;
  bank: Address;
  token: Address;
}

export interface DemoDeployment {
  name: string;
  l1ChainId: number;
  hub: Address;
  rate: { num: string; den: string };
  tokens: { eur: Address; usd: Address };
  /** The € -> $ pool (Bank A's). */
  pool: Address;
  /** The $ -> € pool (Bank B's); deployments from before it have none. */
  reversePool?: Address;
  bankOperator: Address;
  domains: { A: DemoDomain; B: DemoDomain };
}

/** The deployment the page is built for. `VITE_DEPLOYMENT_JSON` can override it at build time. */
export const deployment: DemoDeployment = (() => {
  // Node-side scripts take the same variable from the process environment.
  const override =
    (import.meta.env?.VITE_DEPLOYMENT_JSON as string | undefined) ??
    (typeof process !== "undefined" ? process.env?.VITE_DEPLOYMENT_JSON : undefined);
  return (override ? JSON.parse(override) : testnet) as DemoDeployment;
})();

export const CHAIN_A = BigInt(deployment.domains.A.chainId);
export const CHAIN_B = BigInt(deployment.domains.B.chainId);
export const L1_CHAIN_ID = deployment.l1ChainId;
/** The L1 the page runs on: Monad testnet, or the simulated chains of the local backend. */
export const NETWORK_NAME = L1_CHAIN_ID === 10143 ? "Monad testnet" : "Monad (simulated)";
export const RATE_NUM = BigInt(deployment.rate.num);
export const RATE_DEN = BigInt(deployment.rate.den);

/** The pool's TOKEN_IN quote for `amountOut`, rounded up - mirrors `quoteIn`. */
export function quoteEurIn(amountOut: bigint): bigint {
  return (amountOut * RATE_DEN + RATE_NUM - 1n) / RATE_NUM;
}

/** The reverse pool's $ quote for `amountOut` €, rounded up (its rate is the inverse). */
export function quoteUsdIn(amountOut: bigint): bigint {
  return (amountOut * RATE_NUM + RATE_DEN - 1n) / RATE_DEN;
}

/** Whether this deployment has the $ -> € pool. */
export const HAS_REVERSE_POOL = deployment.reversePool != null;

/** Either of the two pools. */
export const isPool = (address: string | null | undefined) =>
  address != null && [deployment.pool, deployment.reversePool].some((p) => p != null && p.toLowerCase() === address.toLowerCase());

/** Block explorer for the L1 (Monad testnet). Domains have none. */
export const EXPLORER = L1_CHAIN_ID === 10143 ? "https://testnet.monadexplorer.com" : null;
