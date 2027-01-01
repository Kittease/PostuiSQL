// Proves, without a server, what the client of PostgreSQL does that needs a process of its own: Node
// itself could crash there. The native executable has to do the same.
import { compareNatively } from "./helpers/native-programs.ts"

compareNatively("pg-client")
