// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.24;

import {IDomainSpoke} from "../interfaces/IDomain.sol";
import {IDomainEncryption} from "../interfaces/IDomainEncryption.sol";

/// @notice Stand-in for the execution client's encryption precompile, for the demo's local
/// backend only (`demo/operator`, `npm run local`), which installs it at
/// `DOMAIN_ENCRYPTION_PRECOMPILE` on its anvil domains. NOT ENCRYPTION: it masks the plaintext
/// with a keystream derived from the destination's PUBLIC viewing key, so anyone can unmask it.
/// It only makes the local L1 show bytes that look like ciphertext, and lets the local node
/// open what it "sealed".
///
/// Like the precompile it reads the destination's key from the calling spoke and refuses an
/// unknown destination. Ciphertext: 0x01 || plaintext XOR keccak256(key, source domain,
/// destination, sequence number, block index) per 32-byte block - one byte longer than the
/// plaintext, as the spoke requires.
contract LocalDomainEncryption is IDomainEncryption {
    function sealMessage(uint64 destinationChainId, uint256 sequenceNumber, bytes calldata plaintext)
        external
        view
        returns (bytes memory ciphertext)
    {
        bytes32 key = IDomainSpoke(msg.sender).viewingKeys(destinationChainId);
        require(key != bytes32(0), "LocalDomainEncryption: unknown viewing key");
        uint64 sourceChainId = IDomainSpoke(msg.sender).DOMAIN_CHAIN_ID();
        ciphertext = new bytes(plaintext.length + 1);
        ciphertext[0] = 0x01;
        for (uint256 i = 0; i < plaintext.length; i++) {
            bytes32 pad = keccak256(abi.encode(key, sourceChainId, destinationChainId, sequenceNumber, i / 32));
            ciphertext[i + 1] = plaintext[i] ^ pad[i % 32];
        }
    }
}
