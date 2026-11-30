import { stringToHex, type Hex } from "viem";

/**
 * What the local backend's keep-alive messages carry (demo/operator/src/local/local-cli.ts):
 * a domain idle for a long time gets one so its checkpoints stay recent. State settlement,
 * not demo traffic.
 */
export const KEEP_ALIVE_DATA: Hex = stringToHex("keep-alive");

/** Where they go: a burn address, so delivering one does nothing. */
export const KEEP_ALIVE_TO = "0x000000000000000000000000000000000000dEaD";

export const isKeepAlive = (data: Hex | undefined) => data?.toLowerCase() === KEEP_ALIVE_DATA;
