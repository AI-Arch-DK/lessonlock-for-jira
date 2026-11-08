// Reference vectors of the attestation (format v2, Ed25519), checked against
// the Jira side's own verification (the same values are in its unit tests).
// The private key is made from the seed 0x00…0x1f, the nonce is the 16 bytes
// 0x10…0x1f; the gateway ID is not registered anywhere.
import { createPrivateKey, createPublicKey } from 'node:crypto';

const SEED = Buffer.from([...Array(32).keys()]);
// PKCS8 DER of an Ed25519 key: a fixed prefix and the seed.
export const PRIVATE_KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), SEED]), format: 'der', type: 'pkcs8' });
export const PUBLIC_KEY = createPublicKey(PRIVATE_KEY);
export const PUBLIC_X = 'A6EHv_POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg';
export const NONCE_BYTES = Buffer.from([...Array(16).keys()].map((byte) => byte + 16));
export const NONCE = 'EBESExQVFhcYGRobHB0eHw';
export const GATEWAY = 'gw-test-1';
export const TS = 1762600000;

export const VECTORS = [
  {
    tool: 'propose-lessons',
    issueKey: 'PAY-4',
    route: 'host-local',
    model: 'qwen2.5:7b-instruct',
    sig: 'TTDgROTrXjn4mwanYBPST066fLFmu5xDsu6GdV1YalsWOKx7ejdkmmocPZV8VircYOEXWjhpabSrd0qq64MZCg',
  },
  {
    tool: 'get-lessonlock-status',
    issueKey: '',
    route: 'org-internal',
    model: '',
    sig: 'HAJZh6qBsekC4y2-O0qG2wvmCVmlJop51YLs5fEFNAvThWfYFK6xl3b5nQXejM5tRE_8TU_BkuEOdx46Z8jWAg',
  },
];

export const tokenOf = (sig) => ['v2', GATEWAY, TS, NONCE, sig].join('.');
// For attestation(): the reference moment and nonce.
export const FIXED = { now: TS * 1000 + 999, random: () => NONCE_BYTES };
// The private key as `keygen` writes it, built at run time.
export const PRIVATE_PEM = PRIVATE_KEY.export({ type: 'pkcs8', format: 'pem' });
