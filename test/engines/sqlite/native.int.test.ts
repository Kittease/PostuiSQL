// Runs the common checks of SQLite and those of its seed again, compiled to native executables. The
// tests that need no seed are in `native.test.ts`, which runs with the unit tests.
// Not run natively: it is what compiles the others.
import { passNatively } from "../../helpers/native-tests.ts"

passNatively("test/engines/sqlite/**/*.int.test.ts")
