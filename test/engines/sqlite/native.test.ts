// The tests of the connection to SQLite again, compiled to native executables. They need no server, so
// they run with the unit tests, on every system.
import { passNatively } from "../../helpers/native-tests.ts"

passNatively("src/engines/sqlite/{connection,database-file}.test.ts")
