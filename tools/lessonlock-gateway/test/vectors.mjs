// Reference vectors of the attestation, checked against the Jira side's own
// verification (the same two values are in its unit tests). The key is the 32
// bytes 0x00…0x1f and the nonce the 16 bytes 0x10…0x1f; the gateway ID is not
// registered anywhere.
export const KEY = Buffer.from([...Array(32).keys()]);
export const KEY_TEXT = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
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
    sig: 'GQqYSrYVdXGAScnE7W29hPKasYYOZ_qxhLr_2b1_Smc',
  },
  { tool: 'get-lessonlock-status', issueKey: '', route: 'org-internal', model: '', sig: 'YS7Le4nyKR2sT-XdDkUeQT4405Pd85jVJLLFMy8jcCU' },
];

export const tokenOf = (sig) => ['v1', GATEWAY, TS, NONCE, sig].join('.');
// For attestation(): the reference moment and nonce.
export const FIXED = { now: TS * 1000 + 999, random: () => NONCE_BYTES };
