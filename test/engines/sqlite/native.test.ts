// The tests of SQLite again, compiled to native executables. They need no server, so they run with the
// unit tests, on every system. A file is found by its name, and left out by a line
// `// Not run natively: <reason>`.
import { passNatively } from "../../helpers/native-tests.ts"

passNatively("src/engines/sqlite/**/*.test.ts")
