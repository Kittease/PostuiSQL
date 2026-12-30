import { createHash } from "node:crypto"

/** The answer to a request for an MD5 password: `md5(md5(password + user) + salt)`. */
export function md5Password(user: string, password: string, salt: Buffer): string {
  const stored = md5(Buffer.from(password + user, "utf8"))
  return `md5${md5(Buffer.concat([Buffer.from(stored, "latin1"), salt]))}`
}

function md5(bytes: Buffer): string {
  return createHash("md5").update(bytes).digest("hex")
}
