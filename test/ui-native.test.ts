// Proves that the interface compiles without Node islands and draws the same screens once native.
import { compareNatively } from "./helpers/native-programs.ts"

compareNatively("ui", { warnings: true })
