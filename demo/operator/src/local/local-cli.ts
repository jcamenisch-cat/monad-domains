import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, defineChain, encodeFunctionData, http, numberToHex, parseEther, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { DOMAIN_SPOKE, generateViewingKeyFiles, loadArtifact } from "@domain-bridging/prover";
import { deploymentPath, type BaseDeployment } from "../config.js";
import { FakeNode, startL1, type FakeDomain } from "./fake-node.js";

/**
 * Runs the whole demo backend on this machine, for testing the page before deploying:
 *
 *   1. a fake node (anvil chains standing in for Monad and the two domains, see fake-node.ts);
 *   2. the protocol: a hub (implementation behind an ERC1967 proxy) with both domains
 *      registered, each with a fresh viewing key; the spoke in each domain's genesis state;
 *   3. the demo contracts (`npm run deploy`), written to deployments/local.json;
 *   4. the operator service (`npm run operator`) on port 8787.
 *
 * Everything starts from scratch on every run and stops on Ctrl-C. Then, in demo/frontend:
 *
 *   npm run dev:local
 *
 * Needs `anvil` and the Foundry artifacts (`forge build` at the repository root).
 *
 *   [NODE_PORT=8545] [OPERATOR_PORT=8787] [BLOCK_TIME=1] [ADMIN_KEY=random|0x..] npm run local
 *
 * ADMIN_KEY=random (what the hosted, simulated demo uses) takes a fresh admin key on every
 * start instead of anvil's well-known first dev key, so nobody else can sign as the hub owner,
 * the validator or the bank operator. The faucet limits (FAUCET_COOLDOWN_MS,
 * FAUCET_PER_IP_LIMIT) default to none and can be set in the environment.
 */
const L1_CHAIN_ID = 20143;
const DOMAIN_A = (3 << 16) | L1_CHAIN_ID;
const DOMAIN_B = (4 << 16) | L1_CHAIN_ID;
/** Hub owner, validator, fee recipient, bank operator and faucet: anvil's first dev account by default. */
const ADMIN_KEY: Hex =
  process.env.ADMIN_KEY === "random"
    ? generatePrivateKey()
    : ((process.env.ADMIN_KEY as Hex | undefined) ?? "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const CHECKPOINT_INTERVAL = 5n;
const MAX_UNATTESTED_PERIODS = 50;

const OPERATOR_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEPLOYMENT = deploymentPath("local");

const log = (line: string) => console.log(`[local] ${line}`);
const children: ChildProcess[] = [];
let node: FakeNode | undefined;
let l1Process: ChildProcess | undefined;

async function main() {
  const nodePort = Number(process.env.NODE_PORT ?? 8545);
  const operatorPort = process.env.OPERATOR_PORT ?? "8787";
  const admin = privateKeyToAccount(ADMIN_KEY);

  const l1Chain = await startL1(L1_CHAIN_ID, nodePort, Number(process.env.BLOCK_TIME ?? 1));
  l1Process = l1Chain.process;
  // A key of our own needs MON for deploying, relaying and the faucet (straight on the anvil, not public).
  await fetch(l1Chain.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_setBalance", params: [admin.address, numberToHex(parseEther("1000000"))] }),
  });
  const chain = defineChain({
    id: L1_CHAIN_ID,
    name: "local",
    nativeCurrency: { name: "MON", symbol: "MON", decimals: 18 },
    rpcUrls: { default: { http: [l1Chain.url] } },
  });
  const l1 = createPublicClient({ chain, transport: http(l1Chain.url) });
  const wallet = createWalletClient({ account: admin, chain, transport: http(l1Chain.url) });
  const deploy = async (abi: readonly unknown[], bytecode: Hex, args: readonly unknown[] = []): Promise<Address> => {
    const hash = await wallet.deployContract({ abi: abi as never, bytecode, args: args as never });
    return (await l1.waitForTransactionReceipt({ hash })).contractAddress!;
  };

  // --- Protocol: the hub behind its proxy, both domains registered.
  const hubArt = loadArtifact("DomainHub.sol", "DomainHub");
  const proxyArt = loadArtifact("ERC1967Proxy.sol", "ERC1967Proxy");
  const implementation = await deploy(hubArt.abi, hubArt.bytecode);
  const hub = await deploy(proxyArt.abi, proxyArt.bytecode, [
    implementation,
    encodeFunctionData({ abi: hubArt.abi, functionName: "initialize", args: [admin.address] }),
  ]);
  log(`hub ${hub}`);

  const spokeArt = loadArtifact("DomainSpoke.sol", "DomainSpoke");
  const encryptionArt = loadArtifact("LocalDomainEncryption.sol", "LocalDomainEncryption");
  const encryption = await deploy(encryptionArt.abi, encryptionArt.bytecode);
  const encryptionCode = (await l1.getCode({ address: encryption }))!;

  const domains: { label: "A" | "B"; fake: FakeDomain }[] = [];
  for (const [label, chainId] of [["A", DOMAIN_A], ["B", DOMAIN_B]] as const) {
    const key = generateViewingKeyFiles();
    const hash = await wallet.writeContract({
      address: hub,
      abi: hubArt.abi,
      functionName: "registerDomain",
      args: [BigInt(chainId), [admin.address], 1n, admin.address, key.publicKey, CHECKPOINT_INTERVAL, MAX_UNATTESTED_PERIODS],
    });
    const receipt = await l1.waitForTransactionReceipt({ hash });
    const block = await l1.getBlock({ blockNumber: receipt.blockNumber });
    // The spoke's immutables are set by its constructor; the fake node puts its runtime code at
    // DOMAIN_SPOKE in the domain's genesis state, as the execution client does.
    const spoke = await deploy(spokeArt.abi, spokeArt.bytecode, [BigInt(chainId), BigInt(L1_CHAIN_ID), hub]);
    domains.push({
      label,
      fake: {
        chainId,
        viewingSecretKey: key.secretKey,
        viewingPublicKey: key.publicKey,
        spokeCode: (await l1.getCode({ address: spoke }))!,
        encryptionCode,
        genesisTimestamp: block.timestamp,
        registeredAt: receipt.blockNumber,
      },
    });
    log(`domain ${label} (${chainId}) registered at L1 block ${receipt.blockNumber}`);
  }

  node = new FakeNode(l1Chain, { l1ChainId: L1_CHAIN_ID, hub, port: nodePort, log });
  await node.start();
  for (const { fake } of domains) await node.addDomain(fake);

  const entry = (fake: FakeDomain) => ({
    chainId: fake.chainId,
    spoke: DOMAIN_SPOKE,
    viewingKey: fake.viewingPublicKey,
    startBlock: 0,
    l1StartBlock: Number(fake.registeredAt),
  });
  const base: BaseDeployment = {
    name: "local",
    l1ChainId: L1_CHAIN_ID,
    hub,
    domains: { A: entry(domains[0]!.fake), B: entry(domains[1]!.fake) },
  };
  writeFileSync(DEPLOYMENT, JSON.stringify(base, null, 2) + "\n");

  // --- Demo contracts, with the real deploy script (it also sends each domain the other's viewing key).
  const env = {
    ...process.env,
    L1_RPC_URL: node.url,
    DOMAIN_A_RPC_URL: `${node.url}/domain/${DOMAIN_A}`,
    DOMAIN_B_RPC_URL: `${node.url}/domain/${DOMAIN_B}`,
    DEPLOYMENT,
    ADMIN_KEY,
    OPERATOR_KEY: ADMIN_KEY,
    VALIDATOR_KEYS: ADMIN_KEY,
  };
  log("deploying the demo contracts (npm run deploy)");
  await run(["tsx", "src/deploy-cli.ts"], env, true);

  // --- The operator service, with the real operator.
  log(`starting the operator on port ${operatorPort}`);
  void run(
    ["tsx", "src/operator-cli.ts"],
    {
      ...env,
      PORT: operatorPort,
      FAUCET_COOLDOWN_MS: process.env.FAUCET_COOLDOWN_MS ?? "0",
      FAUCET_PER_IP_LIMIT: process.env.FAUCET_PER_IP_LIMIT ?? "1000",
    },
    false,
  ).then(() => shutdown(1));
  log("");
  log(`ready: node ${node.url}, operator http://127.0.0.1:${operatorPort}, deployment ${DEPLOYMENT}`);
  log("now start the page:  cd demo/frontend && npm run dev:local");
}

function run(command: string[], env: NodeJS.ProcessEnv, mustSucceed: boolean): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("npx", command, { cwd: OPERATOR_DIR, env, stdio: "inherit" });
    children.push(child);
    child.on("exit", (code) => {
      if (code === 0 || !mustSucceed) resolvePromise();
      else reject(new Error(`${command.join(" ")} exited with ${code}`));
    });
  });
}

async function shutdown(code = 0) {
  for (const child of children) child.kill();
  if (node) await node.stop();
  else l1Process?.kill();
  process.exit(code);
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  void shutdown(1);
});
