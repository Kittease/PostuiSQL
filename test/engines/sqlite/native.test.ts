// The tests that use a real SQLite file again, compiled to native executables. They need no server, so
// they run with the unit tests, on every system.
import { passNatively } from "../../helpers/native-tests.ts"

passNatively("src/engines/sqlite/{catalog,connection,database-file,explain,read-only}.test.ts")
