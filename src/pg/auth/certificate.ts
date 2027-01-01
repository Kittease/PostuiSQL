// The hash of a server certificate that `tls-server-end-point` binds a login to (RFC 5929, section 4).
// It is made with the hash of the signature of the certificate, which is read here from its bytes:
// the keys and the certificates of `node:crypto` would make the executable much larger.
import { createHash } from "node:crypto"

/** The hashes that a certificate can be signed with and that a login can be bound with. */
type HashName = "sha224" | "sha256" | "sha384" | "sha512"

/** The tags of the parts of a certificate that are read (X.690). */
const sequence = 0x30
const objectIdentifier = 0x06
/** The hash in the parameters of RSASSA-PSS, whose tag is `[0]`. */
const pssHash = 0xa0

const rsaPss = "2a864886f70d01010a"

/** The hash of each way to sign, by its object identifier. Ed25519 and Ed448 have none to give. */
const hashesOfSignatures = new Map<string, HashName>([
  // RSA with MD5 and with SHA-1: both are too weak, and SHA-256 takes their place.
  ["2a864886f70d010104", "sha256"],
  ["2a864886f70d010105", "sha256"],
  ["2a864886f70d01010e", "sha224"],
  ["2a864886f70d01010b", "sha256"],
  ["2a864886f70d01010c", "sha384"],
  ["2a864886f70d01010d", "sha512"],
  // ECDSA, with SHA-1 first.
  ["2a8648ce3d0401", "sha256"],
  ["2a8648ce3d040301", "sha224"],
  ["2a8648ce3d040302", "sha256"],
  ["2a8648ce3d040303", "sha384"],
  ["2a8648ce3d040304", "sha512"],
])

/** The hashes that RSASSA-PSS names apart from the signature. The first one is SHA-1. */
const hashesOfPss = new Map<string, HashName>([
  ["2b0e03021a", "sha256"],
  ["608648016503040204", "sha224"],
  ["608648016503040201", "sha256"],
  ["608648016503040202", "sha384"],
  ["608648016503040203", "sha512"],
])

/**
 * The hash of a certificate for `tls-server-end-point`, or null when the way it is signed gives none,
 * as Ed25519, or is not known here.
 *
 * @param certificate its bytes, in DER.
 */
export function certificateHash(certificate: Buffer): Buffer | null {
  switch (signatureHash(certificate)) {
    case "sha224":
      return createHash("sha224").update(certificate).digest()
    case "sha256":
      return createHash("sha256").update(certificate).digest()
    case "sha384":
      return createHash("sha384").update(certificate).digest()
    case "sha512":
      return createHash("sha512").update(certificate).digest()
    default:
      return null
  }
}

/** Finds `signatureAlgorithm`, which follows what is signed: `{ { signed }, { id, parameters }, … }`. */
function signatureHash(certificate: Buffer): HashName | null {
  const signed = readPart(readPart(certificate, sequence)?.content, sequence)
  const algorithm = readPart(signed?.rest, sequence)
  const id = readPart(algorithm?.content, objectIdentifier)
  if (id === null) {
    return null
  }
  const name = id.content.toString("hex")
  return name === rsaPss ? hashOfPss(id.rest) : (hashesOfSignatures.get(name) ?? null)
}

/** Reads `{ [0] { id, … }, … }`. The hash is SHA-1 when it is left out. */
function hashOfPss(parameters: Buffer): HashName | null {
  const fields = readPart(parameters, sequence)
  if (fields === null) {
    return null
  }
  const hash = readPart(fields.content, pssHash)
  if (hash === null) {
    return "sha256"
  }
  const id = readPart(readPart(hash.content, sequence)?.content, objectIdentifier)
  return id === null ? null : (hashesOfPss.get(id.content.toString("hex")) ?? null)
}

/** A value of DER, and the bytes after it. */
interface Part {
  readonly content: Buffer
  readonly rest: Buffer
}

/** Reads the value at the start of some bytes, or returns null when it is not whole or not a `tag`. */
function readPart(bytes: Buffer | undefined, tag: number): Part | null {
  if (bytes === undefined || bytes.length < 2 || bytes[0] !== tag) {
    return null
  }
  let length = bytes[1] ?? 0
  let start = 2
  if (length >= 0x80) {
    // The length is in the next bytes, whose number is in the low bits. None has more than 3.
    const count = length - 0x80
    start += count
    if (count === 0 || count > 3 || bytes.length < start) {
      return null
    }
    length = bytes.readUIntBE(2, count)
  }
  const end = start + length
  return end > bytes.length
    ? null
    : { content: bytes.subarray(start, end), rest: bytes.subarray(end) }
}
