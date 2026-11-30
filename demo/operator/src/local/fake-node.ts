import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import {
  bytesToHex,
  createPublicClient,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  hexToBytes,
  http,
  keccak256,
  numberToHex,
  parseAbi,
  parseEventLogs,
  parseTransaction,
  recoverTransactionAddress,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionSerialized,
} from "viem";
import { decryptTransaction, DOMAIN_SPOKE } from "@domain-bridging/prover";

/**
 * A stand-in for the Monad node with private domains, for local testing only.
 *
 * It runs one anvil chain for the L1 and one per domain, and serves them the way the node
 * does: `/` is the L1 route and `/domain/<id>` a domain's route (the access token a client
 * presents is ignored). Each domain's genesis state holds the spoke at `DOMAIN_SPOKE` and a
 * stand-in for the encryption precompile (`LocalDomainEncryption`, which masks rather than
 * encrypts). For every L1 block that carries inputs for a domain - the hub's
 * `latestDomainBlock` says so - it builds that domain's next block, with the L1 block's
 * timestamp, from the hub's events in that L1 block:
 *
 *   - `DomainTransactionSequenced`: decrypts the transaction with the domain's viewing secret
 *     key (the domain id as associated data) and executes it, if the fee bought its gas;
 *   - `L1MessageRecorded`: delivers it with `spoke.relayL1Message` from the system relayer,
 *     with the gas its fee bought;
 *   - `EncryptedMessageRecorded`: opens the masked ciphertext another domain's spoke sealed
 *     and delivers the sender, target and payload the same way.
 *
 * Unlike the real node it does not enforce the spoke's access control, and domain senders
 * get the gas money for their signed fee cap from thin air (the L1 fee already paid for it).
 */
export interface FakeDomain {
  chainId: number;
  /** 32-byte X25519 viewing secret key: opens the transactions sequenced to the domain. */
  viewingSecretKey: Hex;
  /** 32-byte X25519 viewing public key: what other domains' spokes "seal" to (see LocalDomainEncryption). */
  viewingPublicKey: Hex;
  /** Runtime code of the domain's spoke (deployed with its immutables elsewhere), put at `DOMAIN_SPOKE`. */
  spokeCode: Hex;
  /** Runtime code of LocalDomainEncryption, put at the precompile's address. */
  encryptionCode: Hex;
  /** Timestamp of the L1 block that registered the domain: its genesis block (domain block 0). */
  genesisTimestamp: bigint;
  /** The L1 block that registered the domain: the first one the domain follows. */
  registeredAt: bigint;
}

export interface FakeNodeConfig {
  l1ChainId: number;
  /** The hub the domains are registered on. */
  hub: Address;
  /** Port of the node's RPC (default 8545). The anvils use the next ports up. */
  port?: number;
  log?: (line: string) => void;
}

export interface Chain {
  chainId: number;
  url: string;
  client: PublicClient;
  process: ChildProcess;
}

const DOMAIN_ENCRYPTION_PRECOMPILE: Address = "0x0000000000000000000000000000000000001a7e";
const HUB_ABI = parseAbi([
  "event DomainTransactionSequenced(uint64 indexed domainChainId, bytes rlpTx, uint256 fee)",
  "event L1MessageRecorded(uint64 indexed domainChainId, uint64 sourceChainId, address indexed from, address indexed to, bytes data, uint256 nonce, uint256 fee, bytes32 messageHash)",
  "event EncryptedMessageRecorded(uint64 indexed domainChainId, uint64 indexed sourceChainId, uint256 sourceNonce, bytes ciphertext, uint256 nonce, uint256 fee)",
  "function latestDomainBlock(uint64 domainChainId) view returns (uint64 l1BlockNumber, uint64 domainBlockNumber)",
  "function DOMAIN_GAS_PRICE() view returns (uint256)",
]);
const SPOKE_ABI = parseAbi([
  "function relayL1Message(uint64 sourceChainId, address from, address to, bytes data, uint256 nonce)",
  "function SYSTEM_RELAYER() view returns (address)",
]);
const RICH = numberToHex(10n ** 30n);

/**
 * What the node's routes refuse: anvil's chain controls and the calls anvil would sign with
 * its unlocked dev accounts. A real node offers neither, and on a public demo they would let
 * anyone rewrite the chains. The fake node itself talks to the anvils directly.
 */
export function isPrivileged(method: string): boolean {
  return /^(anvil_|evm_|hardhat_|debug_|personal_|admin_|miner_|txpool_)/.test(method) ||
    ["eth_sendTransaction", "eth_sign", "eth_signTransaction", "eth_signTypedData", "eth_signTypedData_v4"].includes(method);
}

interface Rpc {
  jsonrpc: "2.0";
  id: unknown;
  method: string;
  params?: unknown[];
}

interface Followed {
  chain: Chain;
  domain: FakeDomain;
  systemRelayer: Address;
  /** The domain's latest block. */
  head: bigint;
  /** The next L1 block to look at. */
  following: bigint;
}

/** Starts the L1 anvil (interval mining, like a real chain) on `port + 1`. */
export function startL1(l1ChainId: number, port = 8545, blockTime = 1, pruneHistory?: number): Promise<Chain> {
  // pruneHistory: keep only that many historical states (for testing the keep-alive quickly)
  return startAnvil(l1ChainId, port + 1, ["--block-time", String(blockTime), ...(pruneHistory ? ["--prune-history", String(pruneHistory)] : [])]);
}

export class FakeNode {
  private readonly config: Required<Omit<FakeNodeConfig, "log">> & { log: (line: string) => void };
  private readonly domains = new Map<number, Followed>();
  private server?: Server;
  private stopped = false;
  private gasPrice?: bigint;

  constructor(
    private readonly l1: Chain,
    config: FakeNodeConfig,
  ) {
    this.config = { port: 8545, log: console.log, ...config };
  }

  get url(): string {
    return `http://127.0.0.1:${this.config.port}`;
  }

  /** Serves the L1 and the domains added later, and starts following the L1 for them. */
  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req).then(
        (body) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body)),
        (failure: unknown) => res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ error: String(failure) })),
      );
    });
    await new Promise<void>((resolve) => this.server!.listen(this.config.port, "127.0.0.1", resolve));
    this.config.log(`fake node: L1 (chain ${this.config.l1ChainId}) at ${this.url}`);
    void this.followLoop();
  }

  /** Starts a registered domain's chain: its genesis block carries the registering L1 block's timestamp. */
  async addDomain(domain: FakeDomain): Promise<void> {
    const port = this.config.port + 2 + this.domains.size;
    const chain = await startAnvil(domain.chainId, port, [
      "--no-mining",
      "--order",
      "fifo",
      "--block-base-fee-per-gas",
      "0",
      "--timestamp",
      String(domain.genesisTimestamp),
    ]);
    // The genesis state: the spoke, and the encryption precompile's stand-in.
    await call(chain.url, "anvil_setCode", [DOMAIN_SPOKE, domain.spokeCode]);
    await call(chain.url, "anvil_setCode", [DOMAIN_ENCRYPTION_PRECOMPILE, domain.encryptionCode]);
    const systemRelayer = (await chain.client.readContract({ address: DOMAIN_SPOKE, abi: SPOKE_ABI, functionName: "SYSTEM_RELAYER" })) as Address;
    this.domains.set(domain.chainId, { chain, domain, systemRelayer, head: 0n, following: domain.registeredAt + 1n });
    this.config.log(`fake node: domain ${domain.chainId} at ${this.url}/domain/${domain.chainId}`);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.server?.close();
    for (const chain of [this.l1, ...[...this.domains.values()].map((d) => d.chain)]) chain.process.kill();
  }

  // -------------------------------------------------------------------------
  // RPC routes
  // -------------------------------------------------------------------------

  private async handle(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") as Rpc | Rpc[];
    const match = /^\/domain\/(\d+)\/?$/.exec(req.url ?? "/");
    let target = this.l1;
    if (match) {
      const domain = this.domains.get(Number(match[1]));
      if (!domain) return error(body, `unknown domain ${match[1]}`);
      target = domain.chain;
    }
    const one = (rpc: Rpc) =>
      rpc && typeof rpc.method === "string" && isPrivileged(rpc.method)
        ? error(rpc, `method ${rpc.method} is not available`)
        : forward(target.url, rpc);
    return Array.isArray(body) ? Promise.all(body.map(one)) : one(body);
  }

  // -------------------------------------------------------------------------
  // Domain blocks, derived from the L1
  // -------------------------------------------------------------------------

  private async followLoop(): Promise<void> {
    while (!this.stopped) {
      try {
        const head = await this.l1.client.getBlockNumber({ cacheTime: 0 });
        for (const entry of this.domains.values()) {
          while (entry.following <= head && !this.stopped) {
            await this.follow(entry, entry.following);
            entry.following += 1n;
          }
        }
      } catch (failure) {
        this.config.log(`fake node: ${failure instanceof Error ? failure.message : String(failure)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }

  /** Builds the domain's next block if L1 block `number` carries inputs for it. */
  private async follow(entry: Followed, number: bigint): Promise<void> {
    const { chain, domain } = entry;
    const [l1BlockNumber, domainBlockNumber] = (await this.l1.client.readContract({
      address: this.config.hub,
      abi: HUB_ABI,
      functionName: "latestDomainBlock",
      args: [BigInt(domain.chainId)],
      blockNumber: number,
    })) as readonly [bigint, bigint];
    if (l1BlockNumber !== number || domainBlockNumber <= entry.head) return;
    if (domainBlockNumber !== entry.head + 1n) {
      this.config.log(`fake node: domain ${domain.chainId} jumps from block ${entry.head} to ${domainBlockNumber}`);
    }

    this.gasPrice ??= (await this.l1.client.readContract({ address: this.config.hub, abi: HUB_ABI, functionName: "DOMAIN_GAS_PRICE" })) as bigint;
    const price = this.gasPrice;
    const [block, logs] = await Promise.all([
      this.l1.client.getBlock({ blockNumber: number }),
      this.l1.client.getLogs({ address: this.config.hub, fromBlock: number, toBlock: number }),
    ]);
    const events = parseEventLogs({ abi: HUB_ABI, logs }).filter(
      (e) => "domainChainId" in e.args && BigInt(e.args.domainChainId) === BigInt(domain.chainId),
    );
    for (const event of events) {
      try {
        if (event.eventName === "DomainTransactionSequenced") {
          await this.execute(chain, domain, event.args.rlpTx, event.args.fee / price);
        } else if (event.eventName === "L1MessageRecorded") {
          const { sourceChainId, from, to, data, nonce, fee } = event.args;
          await this.deliver(entry, sourceChainId, from, to, data, nonce, fee / price);
        } else if (event.eventName === "EncryptedMessageRecorded") {
          const { sourceChainId, sourceNonce, ciphertext, nonce, fee } = event.args;
          // A message that does not open is never delivered; its nonce stays a gap, as on the node.
          const opened = openSealed(domain, sourceChainId, sourceNonce, ciphertext);
          if (opened) await this.deliver(entry, sourceChainId, opened.sender, opened.target, opened.payload, nonce, fee / price);
          else this.config.log(`fake node: domain ${domain.chainId} drops undecryptable message ${nonce}`);
        }
      } catch (failure) {
        this.config.log(`fake node: domain ${domain.chainId} block ${domainBlockNumber}: ${failure instanceof Error ? failure.message : String(failure)}`);
      }
    }
    await call(chain.url, "evm_setNextBlockTimestamp", [numberToHex(block.timestamp)]);
    await call(chain.url, "evm_mine");
    entry.head = domainBlockNumber;
  }

  private async execute(chain: Chain, domain: FakeDomain, payload: Hex, boughtGas: bigint): Promise<void> {
    const raw = (await decryptTransaction(domain.viewingSecretKey, BigInt(domain.chainId), payload)) as TransactionSerialized;
    const tx = parseTransaction(raw);
    if (tx.chainId !== domain.chainId) throw new Error(`sequenced transaction for chain ${tx.chainId} dropped`);
    if ((tx.gas ?? 0n) > boughtGas) throw new Error(`sequenced transaction wants ${tx.gas} gas, its fee bought ${boughtGas}: dropped`);
    const sender = await recoverTransactionAddress({ serializedTransaction: raw as never });
    // The L1 fee paid for the domain gas; anvil still wants the sender to afford the signed fee cap.
    await call(chain.url, "anvil_setBalance", [sender, RICH]);
    await call(chain.url, "eth_sendRawTransaction", [raw]);
  }

  private async deliver(entry: Followed, sourceChainId: bigint, from: Address, to: Address, data: Hex, nonce: bigint, gas: bigint): Promise<void> {
    const { chain, systemRelayer } = entry;
    await call(chain.url, "anvil_impersonateAccount", [systemRelayer]);
    await call(chain.url, "anvil_setBalance", [systemRelayer, RICH]);
    await call(chain.url, "eth_sendTransaction", [
      {
        from: systemRelayer,
        to: DOMAIN_SPOKE,
        data: encodeFunctionData({ abi: SPOKE_ABI, functionName: "relayL1Message", args: [sourceChainId, from, to, data, nonce] }),
        gas: numberToHex(gas),
      },
    ]);
  }
}

/**
 * Opens what `LocalDomainEncryption` sealed for `domain`: 0x01 || plaintext XOR the keystream
 * keyed by the destination's public viewing key, the source domain, the destination and the
 * source nonce. The plaintext is `abi.encode(sender, target, payload)`. Null if it does not open.
 */
export function openSealed(
  domain: Pick<FakeDomain, "chainId" | "viewingPublicKey">,
  sourceChainId: bigint,
  sourceNonce: bigint,
  ciphertext: Hex,
): { sender: Address; target: Address; payload: Hex } | null {
  const bytes = hexToBytes(ciphertext);
  if (bytes.length < 2 || bytes[0] !== 0x01) return null;
  const masked = bytes.slice(1);
  const plain = new Uint8Array(masked.length);
  for (let block = 0; block * 32 < masked.length; block++) {
    const pad = hexToBytes(
      keccak256(
        encodeAbiParameters(
          [{ type: "bytes32" }, { type: "uint64" }, { type: "uint64" }, { type: "uint256" }, { type: "uint256" }],
          [domain.viewingPublicKey, sourceChainId, BigInt(domain.chainId), sourceNonce, BigInt(block)],
        ),
      ),
    );
    for (let i = block * 32; i < Math.min(masked.length, block * 32 + 32); i++) plain[i] = masked[i]! ^ pad[i - block * 32]!;
  }
  try {
    const [sender, target, payload] = decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "bytes" }], bytesToHex(plain));
    return { sender, target, payload };
  } catch {
    return null;
  }
}

async function startAnvil(chainId: number, port: number, extra: string[]): Promise<Chain> {
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(
    "anvil",
    ["--port", String(port), "--chain-id", String(chainId), "--slots-in-an-epoch", "1", "--silent", ...extra],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const client = createPublicClient({ transport: http(url) });
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      await client.getChainId();
      break;
    } catch {
      if (child.exitCode !== null) throw new Error(`anvil on port ${port} exited (is the port in use?)`);
      if (Date.now() > deadline) throw new Error(`anvil on port ${port} did not start`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  return { chainId, url, client, process: child };
}

async function forward(url: string, body: Rpc): Promise<unknown> {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return response.json();
}

async function call(url: string, method: string, params: unknown[] = []): Promise<unknown> {
  const body = (await forward(url, { jsonrpc: "2.0", id: 1, method, params })) as { result?: unknown; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

function error(body: Rpc | Rpc[], message: string) {
  const one = (rpc: Rpc) => ({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message } });
  return Array.isArray(body) ? body.map(one) : one(body);
}
